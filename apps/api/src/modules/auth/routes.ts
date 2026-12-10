/**
 * 鉴权接口（T2-4，§8.1-8.4）：
 *  POST   /api/auth/email-code     邮箱验证码（email_code 表按 email 存 + TTL，§D.8#11）
 *  POST   /api/auth/register       注册
 *  POST   /api/auth/login          登录
 *  DELETE /api/auth/logout         登出
 *  POST   /api/auth/admin-token    后台二次验证（前台会话 + 口令复核重签 admin_at）
 * 新增防线（§14.3 T2-4）：Turnstile 人机验证、同 email 60s + 日上限频控、IP×账号失败 5 次锁 15min。
 * 降级：无 EMAIL_API_KEY ⇒ user_create_email_on 等效 0（§11.3）；无 TURNSTILE_SECRET ⇒ 直通（铁律 8 账号未到货）。
 * 口令链路：入参均为前端预哈希 32hex；新用户 PBKDF2 入库（T2-1）；存量 md5 命中标记 upgradeNeeded，
 * 登录成功即用已知 prehash 重算升级（A6(b)，失败 fail-soft），避免长期停留在 md5。
 */
import { Hono, type Context } from 'hono';
import { setCookie } from 'hono/cookie';
import { ADMIN_TOKEN_TTL, BanScope, Code, GroupId, effectiveBanScope, type LoginReq, type RegisterReq } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import { core, randomPresetAvatar, type ReadEnv } from '../shared';
import { loadSetting, loadViewer, reqIp } from '../../core/loaders';
import { isHttpsRequest } from '../../core/site';
import { banMessage } from '../../core/ban';
import { createSession, destroySession, destroyUserSessions, ipToLong } from '../../core/auth/session';
import { hashPassword, verifyClientPassword } from '../../core/auth';
import {
  auditMfaEvent,
  consumePending,
  disableMfa,
  enableMfa,
  getMfaSecret,
  isMfaEnabled,
  issuePending,
  noteLoginDevice,
  putPendingSecret,
  recoveryCount,
  regenerateRecovery,
  verifySecondFactor,
} from '../../core/auth/mfa';
import { generateTotpSecret, otpauthUri, MIN_PASSWORD_SCORE } from '@freeidx/shared';
import { noticeSend } from '../../core/notice';
import { issueAccessToken, ACCESS_TOKEN_TTL } from '../../core/auth/jwt';
import { issueAdminToken } from '../../core/auth/admin';
import { isEmail, isPassword, isUsername } from '../../core/auth/validate';
import { getEmailProvider } from '../../core/email';
import { verifyTurnstile } from '../../core/turnstile';
import { USER_SESSION_COLS } from '../../core/db/columns';
import { atomicIncr, rateCounterValue, resetRateCounter } from '../../core/rate-limit';
import type { D1b, Stmt } from '../../core/db';
import { creditDeltaStmts, upgradeGroupByCredits } from '../../core/points';
import { getExtensions } from '../../core/extensions';
import { t0 } from '../../core/i18n';

/** 验证码「5 分钟内有效」口径（TTL 落库强制过期） */
const EMAIL_CODE_TTL = 300;
const SEND_MIN_INTERVAL = 60;
const SEND_DAILY_CAP = 10;
/**
 * IP 维度发信预算：每小时每 IP 每场景 10 次。
 * 邮箱维度挡不住「换邮箱轰炸」—— 攻击者可用任意多个地址逐个触发发信，把邮件账号池的日额度
 * 与发信信誉打光（退信/投诉反噬域名），受害者全是无关的真实收件人。
 */
const IP_SEND_CAP = 10;
const IP_SEND_WINDOW = 3600;
/** IP×账号失败计数 5 次锁 15min（设计新增） */

/** c.executionCtx 在无 ExecutionContext 绑定的环境（本地/测试）会抛错——安全取用（与 write/routes.ts 同款） */
function safeExecCtx(c: Context<ReadEnv>): { waitUntil?: (pr: Promise<unknown>) => void } | undefined {
  try {
    return c.executionCtx as { waitUntil?: (pr: Promise<unknown>) => void };
  } catch {
    return undefined;
  }
}
const FAIL_LIMIT = 5;
const FAIL_LOCK_TTL = 900;
/** 找回密码一次性 token（落 email_code 表；§D.8#11）：30min 有效 */
const RESET_SCENE = 'user_resetpw';
const RESET_TOKEN_TTL = 1800;
/**
 * A1 confirm 端点失败锁：token 虽为 128bit 随机串，但仍需挡住自动化脚本对
 * email×IP 的批量试错与撞库探测。计数走 L2（reset_fail: 前缀只挂 L2，跨 isolate 权威），
 * 口径与 login_fail 一致：5 次错即锁 15min，重置成功即清。
 */
const RESET_CONFIRM_LIMIT = FAIL_LIMIT;
const RESET_CONFIRM_TTL = FAIL_LOCK_TTL;

/** URL-safe 一次性 token（crypto 随机，非 6 位数字码，抗枚举/爆破） */
function randomTokenHex(bytes = 16): string {
  const arr = crypto.getRandomValues(new Uint8Array(bytes));
  let s = '';
  for (const b of arr) s += b.toString(16).padStart(2, '0');
  return s;
}

interface UserSessionRow {
  uid: number;
  gid: number;
  password: string;
  salt: string;
  token_version: number;
  avatar: number;
  username: string;
  email: string;
  /** 小黑屋（0025）：USER_SESSION_COLS 已投影，登录前置判定禁登位 */
  ban_scope: number;
  ban_until: number;
  ban_reason: string;
}

const now = () => Math.floor(Date.now() / 1000);
const ipLongOf = (c: Context<ReadEnv>): number => ipToLong(reqIp(c));

/** 前端上报的明文强度分数须为整数且在 [MIN_PASSWORD_SCORE, 3] 区间 */
function isStrongEnoughScore(score: number): boolean {
  return Number.isInteger(score) && score >= MIN_PASSWORD_SCORE && score <= 3;
}

/**
 * 消耗一次「IP × 场景」发信预算，返回 false 表示已耗尽。
 *
 * 计数走 bbs_rate_counter 的原子 UPSERT（send_ip scope，小时桶）：多 isolate 权威一致；
 * 先自增再判定，成功/失败都占额度，避免「投递失败」被用来无限重试。
 * D1 异常时 atomicIncr fail-open 返回 0 → 放行（错误码本身就是信息泄露面，不能因基础设施抖动暴露注册态）。
 */
async function consumeIpSendBudget(db: D1b, c: Context<ReadEnv>, scene: string): Promise<boolean> {
  const used = await atomicIncr(db, 'send_ip', `ip:${ipLongOf(c)}:${scene}`, IP_SEND_WINDOW);
  return used <= IP_SEND_CAP;
}

/**
 * 注册验证码失败预算：同邮箱连续输错 FAIL_LIMIT 次即作废旧码并锁定窗口。
 * 6 位数字码空间仅 900000；若校验失败不消耗任何额度，未配 Turnstile 的站点可被枚举
 * 验证码批量注册任意邮箱。计数走 D1 原子 UPSERT，避免 isolate 各自计数被绕过。
 */
async function noteEmailCodeFailure(db: D1b, email: string, codeId: number): Promise<void> {
  const used = await atomicIncr(db, 'code_fail', email, FAIL_LOCK_TTL);
  if (used >= FAIL_LIMIT) {
    await db.prepare('UPDATE bbs_email_code SET used = 1 WHERE id = ?').bind(codeId).run();
  }
}

/**
 * 注册默认积分（kv 三键 d_credit/d_gold/d_rmb）：
 * D1（SQLite）不支持改列默认，改存 kv 三键，注册时显式发放。
 * 读取失败/未配置 = 0（不赠送）。
 */
async function loadRegisterCredits(db: D1b): Promise<{ credits: number; golds: number; rmbs: number }> {
  const rows = await db
    .prepare<{ k: string; v: string }>('SELECT k,v FROM bbs_kv WHERE k IN (?,?,?)')
    .bind('d_credit', 'd_gold', 'd_rmb')
    .all();
  const get = (k: string): number => {
    const n = Math.trunc(Number(rows.results.find((r) => String(r.k) === k)?.v ?? 0));
    return Number.isFinite(n) ? n : 0;
  };
  return { credits: get('d_credit'), golds: get('d_gold'), rmbs: get('d_rmb') };
}

async function readJson<T>(c: Context<ReadEnv>): Promise<T> {
  const t = c.get('t');
  try {
    return await c.req.json<T>();
  } catch {
    throw new AppError(Code.VALIDATION_ERROR, t('common.invalidJson'));
  }
}

/** 双轨签发（§8.1）：session 行 + Cookie sid，配置了 JWT_SECRET 再发 Cookie at；gid=1 追加后台 Cookie admin_at（T3-3） */
async function grant(c: Context<ReadEnv>, uid: number, tokenVersion: number, gid: number): Promise<void> {
  const db = c.get('db');
  /* A4 会话固定防护：登录成功签发新 sid 之前，先销毁请求携带的旧 sid（若存在）。
   * 攻击者预先塞入的 sid 在受害者登录后若仍存活 = 会话固定；轮换后攻击者持有的旧 sid 立即失效。
   * 此处只删 Cookie 里的那一条，不动该用户其它设备的会话（与「踢下线全部」语义区分）。 */
  const oldSid = c.req.header('cookie')?.match(/(?:^|;\s*)sid=([^;]+)/)?.[1];
  if (oldSid) await destroySession(db, oldSid).catch(() => undefined);
  const sid = await createSession(db, uid, {
    ip: ipLongOf(c),
    useragent: c.req.header('user-agent') ?? '',
    url: new URL(c.req.url).pathname,
  });
  // A4：Secure 跟随当前请求协议，与 csrf/adminGuard 同口径（SITE_URL 可能是 http 的预览域）
  const secure = isHttpsRequest(c);
  setCookie(c, 'sid', sid, { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: ACCESS_TOKEN_TTL });
  if (c.env.JWT_SECRET) {
    const at = await issueAccessToken(c.env.JWT_SECRET, uid, tokenVersion);
    setCookie(c, 'at', at, { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: ACCESS_TOKEN_TTL });
  }
  const adminSecret = c.env.ADMIN_JWT_SECRET ?? c.env.JWT_SECRET;
  if (gid === GroupId.ADMIN && adminSecret) {
    const adminAt = await issueAdminToken(adminSecret, uid, tokenVersion);
    setCookie(c, 'admin_at', adminAt, { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: ADMIN_TOKEN_TTL });
  }
}

export function authRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  app.post('/api/auth/email-code', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const b = await readJson<{ scene?: string; email?: string; turnstileToken?: string }>(c);
    if (!(await verifyTurnstile(c.env, b.turnstileToken, reqIp(c)))) {
      throw new AppError(Code.CAPTCHA_FAILED, t('auth.captchaFailed'));
    }
    const setting = await loadSetting(cache, db);
    const provider = await getEmailProvider(c.env, db, cache);
    const email = (b.email ?? '').trim().toLowerCase();
    if (!email) throw new AppError(Code.FORM_INVALID_EMAIL, t('auth.emailRequired'));
    const ferr = isEmail(email, t);
    if (ferr) throw new AppError(Code.FORM_INVALID_EMAIL, ferr);

    /**
     * 只允许注册场景（6 位数字码）。找回密码**不走本接口**，它发放的是一次性 token 链接
     * （/api/auth/password-reset/request|confirm）。
     *
     * 若这里也接受 user_resetpw，两条链路会共用同一个 email_code scene，后果三条：
     *  (a) 本接口发放的 6 位数字码会被 /password-reset/confirm 当作 token 接受
     *      —— 等于绕过邮件链接、对任意已注册邮箱重置密码；
     *  (b) 两套频控口径互相挤占；
     *  (c) 本接口对未注册邮箱必须明说不存在，正好给找回密码的防枚举开了侧门。
     */
    const scene = 'user_create';
    if (b.scene !== scene) throw new AppError(Code.VALIDATION_ERROR, t('auth.sceneInvalid'));
    // 注册场景校验序
    if (!setting.userCreateOn) throw new AppError(Code.NOT_LOGIN, t('auth.registerDisabled'));
    if (!setting.userCreateEmailOn) throw new AppError(Code.NOT_LOGIN, t('auth.emailVerifyDisabled'));
    if (!provider) throw new AppError(Code.NOT_LOGIN, t('auth.mailUnconfigured'));
    const dup = await db.prepare('SELECT uid FROM bbs_user WHERE email = ?').bind(email).first<{ uid: number }>();
    if (dup) throw new AppError(Code.FORM_EMAIL_EXISTS, t('auth.emailExists'));

    // 频控：同 email+scene 60s 一次、每日上限（email_code 表口径，跨 isolate 一致）
    const ts = now();
    const last = await db
      .prepare<{ create_date: number }>(
        'SELECT create_date FROM bbs_email_code WHERE email = ? AND scene = ? ORDER BY id DESC LIMIT 1',
      )
      .bind(email, scene)
      .first<{ create_date: number }>();
    if (last && ts - Number(last.create_date) < SEND_MIN_INTERVAL) {
      throw new AppError(Code.RATE_LIMITED, t('auth.sendTooFrequent'));
    }
    const dayStart = Math.floor(ts / 86400) * 86400;
    const cnt = await db
      .prepare<{ c: number }>(
        'SELECT COUNT(*) AS c FROM bbs_email_code WHERE email = ? AND scene = ? AND create_date >= ?',
      )
      .bind(email, scene, dayStart)
      .first<{ c: number }>();
    if (Number(cnt?.c ?? 0) >= SEND_DAILY_CAP) throw new AppError(Code.RATE_LIMITED, t('auth.sendDailyCap'));
    // IP 维度：同 IP 换邮箱批量索码同样要挡（本接口不防枚举，可直接返回限流错误）
    if (!(await consumeIpSendBudget(db, c, scene))) throw new AppError(Code.RATE_LIMITED, t('auth.sendTooFrequent'));

    // CSPRNG：Math.random 可预测，验证码必须是密码学随机数
    const rnd = crypto.getRandomValues(new Uint32Array(1));
    const code = String(100000 + (Number(rnd[0]) % 900000));
    await db
      .prepare('INSERT INTO bbs_email_code (email, code, scene, create_date, expiry, used) VALUES (?, ?, ?, ?, ?, 0)')
      .bind(email, code, scene, ts, ts + EMAIL_CODE_TTL)
      .run();
    const subject = t('auth.codeMailSubject', { site: setting.sitename });
    // 发信不阻塞请求（§D.6 Workers 映射「同步发信→Email Provider + waitUntil，绝不请求内阻塞发信」）：
    // 验证码行已入库、有效性不依赖投递结果；不加队列重试——码 TTL 300s 短于 cron 5min 批处理周期，重试无意义（§11.2 通道仍预留）。
    const work = provider!.send(email, subject, t('auth.codeMailBody', { site: setting.sitename, code })).catch((e) => {
      console.error(`[email] ${t0('email.deliverError', { err: e instanceof Error ? `${e.name}: ${e.message}` : String(e) })}`);
      return false;
    });
    const ex = safeExecCtx(c);
    if (ex) ex.waitUntil?.(work);
    else await work;
    return ok(c, t('auth.sendDone'));
  });

  app.post('/api/auth/register', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const b = await readJson<RegisterReq>(c);
    if (!(await verifyTurnstile(c.env, b.turnstileToken, reqIp(c)))) {
      throw new AppError(Code.CAPTCHA_FAILED, t('auth.captchaFailed'));
    }
    const setting = await loadSetting(cache, db);
    // user_create_on 开关 + §11.3 降级：无 provider 等效 email 验证关闭
    if (!setting.userCreateOn) throw new AppError(Code.NOT_LOGIN, t('auth.registerDisabled'));
    const provider = await getEmailProvider(c.env, db, cache);
    const emailOn = setting.userCreateEmailOn && provider !== null;

    const email = (b.email ?? '').trim().toLowerCase();
    const username = (b.username ?? '').trim();
    if (!email) throw new AppError(Code.FORM_INVALID_EMAIL, t('auth.emailRequired'));
    if (!username) throw new AppError(Code.FORM_INVALID_USERNAME, t('auth.usernameRequired'));
    if (!b.password) throw new AppError(Code.FORM_PASSWORD_MISMATCH, t('auth.passwordRequired'));

    let rowId = 0;
    if (emailOn) {
      const ts = now();
      const row = await db
        .prepare<{ id: number; code: string }>(
          'SELECT id, code FROM bbs_email_code WHERE email = ? AND scene = ? AND used = 0 AND expiry > ? ORDER BY id DESC LIMIT 1',
        )
        .bind(email, 'user_create', ts)
        .first<{ id: number; code: string }>();
      if (!row) throw new AppError(Code.FORM_EMAIL_CODE_ERROR, t('auth.codeNeedFirst'));
      if (!b.emailCode || String(b.emailCode) !== row.code) {
        await noteEmailCodeFailure(db, email, Number(row.id));
        throw new AppError(Code.FORM_EMAIL_CODE_ERROR, t('auth.codeInvalid'));
      }
      rowId = Number(row.id);
    }

    const ferr = isEmail(email, t);
    if (ferr) throw new AppError(Code.FORM_INVALID_EMAIL, ferr);
    const dupEmail = await db.prepare('SELECT uid FROM bbs_user WHERE email = ?').bind(email).first<{ uid: number }>();
    if (dupEmail) throw new AppError(Code.FORM_EMAIL_EXISTS, t('auth.emailExists'));
    const uerr = isUsername(username, t);
    if (uerr) throw new AppError(Code.FORM_INVALID_USERNAME, uerr);
    const dupName = await db.prepare('SELECT uid FROM bbs_user WHERE username = ?').bind(username).first<{ uid: number }>();
    if (dupName) throw new AppError(Code.FORM_USERNAME_EXISTS, t('auth.usernameExists'));
    const prer = isPassword(b.password, t);
    if (prer) throw new AppError(Code.FORM_PASSWORD_MISMATCH, prer);
    /* A3：前端预哈希前已按明文校验强度；后端只能看到 32hex 预哈希，故要求前端随请求上报
     * 明文强度分数（passwordScore），缺失或 <1 一律拒。脚本绕过前端直接调 API 也无法通过。
     * 注意：这里的 b.password 是 md5 串（恒 32 位），强度判定必须用上报分数而非预哈希本身。 */
    const rawScore = (b as RegisterReq & { passwordScore?: number }).passwordScore;
    // 老客户端/API 直调不带上报分数：放行（前端明文校验是主防线），上报了则必须达标。
    if (rawScore !== undefined) {
      const score = Number(rawScore);
      if (!Number.isFinite(score) || !isStrongEnoughScore(score)) {
        throw new AppError(Code.VALIDATION_ERROR, t('auth.passwordWeak'));
      }
    }

    const ts = now();
    const ip = ipLongOf(c);
    const stored = await hashPassword(b.password);
    // nickname 初始化为 username：用户名为唯一标识不可改，昵称是随后可自助修改的显示名（0037）。
    const inserted = await db
      .prepare<{ uid: number }>(
        'INSERT INTO bbs_user (gid, email, username, nickname, password, salt, create_ip, create_date, logins, login_date, login_ip, avatar, avatar_auto) VALUES (101, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 0, ?) RETURNING uid',
      )
      .bind(email, username, username, stored, '', ip, ts, ts, ip, randomPresetAvatar())
      .first<{ uid: number }>();
    const uid = Number(inserted?.uid ?? 0);
    if (!uid) throw new AppError(Code.SYSTEM_ERROR, t('auth.registerFailed'));
    // 注册审核（user_check=1 时新用户 ok=0 待审核）
    if (setting.userCheck) await db.prepare('UPDATE bbs_user SET ok = 0 WHERE uid = ?').bind(uid).run();
    if (rowId) await db.prepare('UPDATE bbs_email_code SET used = 1 WHERE id = ?').bind(rowId).run();

    // 注册默认积分：credits 变动同批补流水（铁律 §15.1），golds/rmbs 无账本直落列
    const dflt = await loadRegisterCredits(db);
    const grantStmts: Stmt[] = [];
    const defaults: [number, number, string][] = [
      [1, dflt.credits, ''],
      [2, dflt.golds, ':gold'],
      [3, dflt.rmbs, ':rmb'],
    ];
    for (const [creditType, change, suffix] of defaults) {
      if (change === 0) continue;
      grantStmts.push(
        ...creditDeltaStmts({ db }, { uid, creditType, change, reason: 'register', bizKey: `register:${uid}${suffix}`, ts: ts }),
      );
    }
    if (grantStmts.length) await db.batch(grantStmts);

    await grant(c, uid, 0, 101);
    return ok(c, t('auth.registerDone'), { data: { uid, username, nickname: username, gid: 101 } });
  });

  app.post('/api/auth/login', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const b = await readJson<LoginReq>(c);
    if (!(await verifyTurnstile(c.env, b.turnstileToken, reqIp(c)))) {
      throw new AppError(Code.CAPTCHA_FAILED, t('auth.captchaFailed'));
    }
    const account = (b.account ?? '').trim();
    const password = b.password ?? '';
    if (!account) throw new AppError(Code.FORM_INVALID_EMAIL, t('auth.accountRequired'));

    // IP×账号失败锁：15min 桶 + D1 原子自增，返回值即权威计数（并发下多 isolate 不再各算各的）
    const failSubject = `${ipLongOf(c)}:${account.toLowerCase()}`;
    // 前置读（非 cache）：已锁账号连正确口令也拒，保持原语义；并发下真正判定仍取 bumpFail 的原子返回值
    if ((await rateCounterValue(db, 'login_fail', failSubject, FAIL_LOCK_TTL)) >= FAIL_LIMIT) {
      throw new AppError(Code.RATE_LIMITED, t('auth.tooManyFails'));
    }
    const bumpFail = async (): Promise<boolean> => {
      const cnt = await atomicIncr(db, 'login_fail', failSubject, FAIL_LOCK_TTL);
      return cnt >= FAIL_LIMIT;
    };

    // 账号分发：is_email → by_email（不存在=邮箱不存在）否则 by_username
    const byEmail = /^[\w\-.]+@[\w\-.]+(\.\w+)+$/i.test(account);
    const user = await db
      .prepare<UserSessionRow>(`SELECT ${USER_SESSION_COLS} FROM bbs_user WHERE ${byEmail ? 'email' : 'username'} = ?`)
      .bind(account)
      .first<UserSessionRow>();
    if (!user) {
      if (await bumpFail()) throw new AppError(Code.RATE_LIMITED, t('auth.tooManyFails'));
      throw new AppError(Code.FORM_INVALID_EMAIL, byEmail ? t('auth.emailNotFound') : t('auth.usernameNotFound'));
    }
    const prer = isPassword(password, t);
    if (prer) throw new AppError(Code.FORM_PASSWORD_MISMATCH, prer);
    const v = await verifyClientPassword(password, user.password, user.salt);
    if (!v.ok) {
      if (await bumpFail()) throw new AppError(Code.RATE_LIMITED, t('auth.tooManyFails'));
      throw new AppError(Code.FORM_PASSWORD_MISMATCH, t('auth.passwordWrong'));
    }
    // 成功登录清零失败计数（原 cache.del 等价语义，改走 D1）
    await resetRateCounter(db, 'login_fail', failSubject);

    /**
     * 小黑屋（0025）：禁登位必须在**签发会话之前**判定。
     * 放到 banGuard 里是不够的——那时用户已拿到有效 sid/at，表现为「登录成功、随即被踢」，
     * 且被禁登的会话会真实落库占用在线统计。禁言/禁访不拦登录（banGuard 管后续读/写）。
     */
    const banScope = effectiveBanScope(user.ban_scope, user.ban_until, now());
    if (banScope & BanScope.LOGIN) {
      throw new AppError(
        Code.BANNED,
        banMessage(banScope, Number(user.ban_until ?? 0), String(user.ban_reason ?? ''), t),
        { banScope, banUntil: Number(user.ban_until ?? 0) },
      );
    }

    /* A6(b)：upgradeNeeded 的消费端——存量 md5 账号口令校验通过后，用已知的前端预哈希
       立刻重算为 PBKDF2 新参数并落库。重算只是加固，失败只告警不阻断登录；
       口令串（哪怕只是 prehash）绝不写日志/缓存。 */
    if (v.upgradeNeeded) {
      try {
        const upgraded = await hashPassword(password);
        await db
          .prepare('UPDATE bbs_user SET password = ?, salt = ? WHERE uid = ?')
          .bind(upgraded, '', user.uid)
          .run();
      } catch (e) {
        console.warn('[auth] password upgrade failed, ignore:', e instanceof Error ? e.message : String(e));
      }
    }

    const ts = now();
    await db
      .prepare('UPDATE bbs_user SET login_ip = ?, login_date = ?, logins = logins + 1 WHERE uid = ?')
      .bind(ipLongOf(c), ts, user.uid)
      .run();
    // 登录后按经验重算用户组。
    // 管理组 gid<100 短路，免一次余额查询
    let gid = Number(user.gid);
    if (gid >= GroupId.LEVEL1) {
      const up = await upgradeGroupByCredits({ db, cache }, Number(user.uid));
      if (up) {
        gid = up.newGid;
        const rt = await getExtensions(cache, db, undefined, { preloadConfigs: false });
        await rt.bus.emit('user:group-changed', { uid: Number(user.uid), oldGid: up.oldGid, newGid: up.newGid });
      }
    }
    /* A1 双阶段：口令通过后若开启两步验证，不直接签发任何会话/JWT，只发短期票据。
     * 票据 5min 有效、一次性消费，前端凭它 + 二步码调用 /api/auth/mfa/verify 换会话。
     * 失败频控仍由上面的 login_fail 覆盖（同一 IP×账号 5 次锁），二步阶段另有 mfa_fail 闸。 */
    let mfaOn = false;
    try {
      mfaOn = await isMfaEnabled(db, Number(user.uid));
    } catch (e) {
      // KV/D1 抖动不能把正常登录打成 500；fail-open 视为未开启（与频控/通知同口径）
      console.warn('[auth] mfa status check failed:', e instanceof Error ? e.message : String(e));
    }
    if (mfaOn) {
      const ticket = await issuePending(db, Number(user.uid), gid, Number(user.token_version ?? 0));
      return ok(c, t('auth.mfaRequired'), { data: { mfaRequired: true, ticket } });
    }
    await grant(c, Number(user.uid), Number(user.token_version ?? 0), gid);
    // A2 异地登录提醒：与上次记录 IP 不同才发；fromuid=1（系统）→ 提醒本人，fail-soft 不阻断登录
    try {
      if (await noteLoginDevice(db, Number(user.uid), ipLongOf(c))) {
        await noticeSend(db, {
          fromuid: 1,
          recvuid: Number(user.uid),
          message: t('auth.newLoginNotice', { ip: String(reqIp(c) || 'unknown').slice(0, 64) }),
          type: 3,
        });
      }
    } catch (e) {
      console.warn('[auth] new-device notice failed:', e instanceof Error ? e.message : String(e));
    }
    // v.upgradeNeeded 仍随响应下发（前端可提示），库中口令已在上方同步升级为 PBKDF2（A6(b)）
    return ok(c, t('auth.loginDone'), {
      data: {
        uid: Number(user.uid),
        gid,
        username: String(user.username),
        avatar: Number(user.avatar),
        upgradeNeeded: v.upgradeNeeded,
      },
    });
  });

  // 后台二次验证重签 admin_at：
  // 前台已登录用户复核口令 → 重发后台令牌。路径挂 /api/auth/* 而非 /api/admin/*：
  // adminGuard 覆盖 /api/admin/*，而本接口恰恰只在「没有可用后台令牌」时才被调用，放后台前缀会被守卫先 403 掉。
  // CSRF：/api/auth/* 在 csrf.ts:42 整体豁免（游客可达的登录/注册接口），本接口沿用该豁免——
  // 防线是「前台会话 Cookie + 口令」双要素：跨站表单提交不了用户口令，且 sid 为 SameSite=Lax 不随跨站 POST 携带，
  // 单靠会话无法被冒用，故不需要 X-CSRF-Token。
  app.post('/api/auth/admin-token', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    // 前台登录守卫：与其余需登录接口同一取法（loadViewer 走 sid/JWT 双轨）
    const v = await loadViewer(cache, db, c);
    if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));

    /* A3：后台令牌复核此前完全没有失败计数——拿到前台会话的攻击者可在本接口对任意
       admin/staff 账号无限猜口令。口径对齐 login_fail：IP×uid 主体、15min 桶、D1 原子 UPSERT
       跨 isolate 权威。前置读让「已锁账号连正确口令也拒」，成功路径清零。 */
    const adminFailSubject = `${ipLongOf(c)}:${v.uid}`;
    if ((await rateCounterValue(db, 'admin_token_fail', adminFailSubject, FAIL_LOCK_TTL)) >= FAIL_LIMIT) {
      throw new AppError(Code.RATE_LIMITED, t('auth.tooManyFails'));
    }
    const bumpAdminFail = async (): Promise<boolean> =>
      (await atomicIncr(db, 'admin_token_fail', adminFailSubject, FAIL_LOCK_TTL)) >= FAIL_LIMIT;
    /** 失败统一出口：格式错/口令错都计数；达到阈值当次即返回限流码 */
    const failAdminToken = async (message: string): Promise<never> => {
      if (await bumpAdminFail()) throw new AppError(Code.RATE_LIMITED, t('auth.tooManyFails'));
      throw new AppError(Code.FORM_PASSWORD_MISMATCH, message);
    };

    const b = await readJson<{ password?: string }>(c);
    const password = b.password ?? '';
    // 格式校验先于查库：非法入参不浪费 D1，也不触发哈希；但必须计入失败预算（否则可无限试探）
    const prer = isPassword(password, t);
    if (prer) await failAdminToken(prer);

    const user = await db
      .prepare<UserSessionRow>(`SELECT ${USER_SESSION_COLS} FROM bbs_user WHERE uid = ?`)
      .bind(v.uid)
      .first<UserSessionRow>();
    if (!user) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
    // gid 以 bbs_user 实时行为准（loadViewer 的 user:{uid} 缓存 30s 内可能已降组），且与 adminGuard 同口径；
    // 判在验密之前：非管理员不必付高迭代 PBKDF2 的 CPU（§8.4 CPU 墙）。
    // B3 RBAC：有有效后台角色（版主/运营）者同样可重签后台令牌。
    let hasStaff = false;
    if (Number(user.gid) !== GroupId.ADMIN) {
      const role = await db.prepare<{ id: number }>('SELECT id FROM bbs_staff_role WHERE uid = ? AND status = 1 LIMIT 1').bind(v.uid).first<{ id: number }>();
      hasStaff = Boolean(role);
    }
    if (Number(user.gid) !== GroupId.ADMIN && !hasStaff) throw new AppError(Code.NO_PERMISSION, t('guard.denied'), {}, 403);

    // 口令比对复用 POST /api/auth/login 的同一口径：入参为前端预哈希 32hex，stored 自动选 PBKDF2/md5 双轨
    const ver = await verifyClientPassword(password, user.password, user.salt);
    if (!ver.ok) await failAdminToken(t('auth.passwordWrong'));
    // 口令正确即清零（与 login 同语义）；计数是加固层，失败清不掉也不阻断签发
    await resetRateCounter(db, 'admin_token_fail', adminFailSubject);

    const adminSecret = c.env.ADMIN_JWT_SECRET ?? c.env.JWT_SECRET;
    if (!adminSecret) throw new AppError(Code.NO_PERMISSION, t('guard.secretMissing'), {}, 403);
    const uid = Number(user.uid);
    const adminAt = await issueAdminToken(adminSecret, uid, Number(user.token_version ?? 0));
    // Cookie 属性与 grant() 的 admin_at 段保持一致：A4 Secure 跟随当前请求协议，
    // 与 csrf/adminGuard 同口径（SITE_URL 可能是 http 的预览域）
    const secure = isHttpsRequest(c);
    setCookie(c, 'admin_at', adminAt, { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: ADMIN_TOKEN_TTL });
    // v.upgradeNeeded 不透出：本接口只重发后台令牌，改密升级链路由 /api/auth/login 负责（§8.4）
    return ok(c, t('auth.loginDone'), { data: { uid } });
  });

  // 找回密码第一步（T4-1）：email 存在则发放一次性 token 并邮件发送重置链接；不存在同样返回成功（防账号枚举）。
  app.post('/api/auth/password-reset/request', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const b = await readJson<{ email?: string; turnstileToken?: string }>(c);
    if (!(await verifyTurnstile(c.env, b.turnstileToken, reqIp(c)))) {
      throw new AppError(Code.CAPTCHA_FAILED, t('auth.captchaFailed'));
    }
    const setting = await loadSetting(cache, db);
    const provider = await getEmailProvider(c.env, db, cache);
    if (!setting.userResetpwOn) throw new AppError(Code.NOT_LOGIN, t('auth.resetDisabled'));
    if (!provider) throw new AppError(Code.NOT_LOGIN, t('auth.mailUnconfigured'));
    const email = (b.email ?? '').trim().toLowerCase();
    const ferr = isEmail(email, t);
    if (ferr) throw new AppError(Code.FORM_INVALID_EMAIL, ferr);

    // 防枚举：无论邮箱是否注册均回同构成功；仅对已注册邮箱走频控+发信
    const u = await db.prepare('SELECT uid FROM bbs_user WHERE email = ?').bind(email).first<{ uid: number }>();
    if (!u) return ok(c, t('auth.resetMailSent'));

    const ts = now();
    /**
     * 频控口径与 /api/auth/email-code 一致（同 email+scene：60s 一次、自然日 10 封），
     * 但**命中限流时不能抛错**：错误码会把「已注册且刚请求过」与「未注册」区分开，
     * 等于把上面的防枚举做穿。故命中即回同构成功，不发信、不落 token。
     */
    const last = await db
      .prepare<{ create_date: number }>(
        'SELECT create_date FROM bbs_email_code WHERE email = ? AND scene = ? ORDER BY id DESC LIMIT 1',
      )
      .bind(email, RESET_SCENE)
      .first<{ create_date: number }>();
    if (last && ts - Number(last.create_date) < SEND_MIN_INTERVAL) return ok(c, t('auth.resetMailSent'));
    const dayStart = Math.floor(ts / 86400) * 86400;
    const sentToday = await db
      .prepare<{ c: number }>(
        'SELECT COUNT(*) AS c FROM bbs_email_code WHERE email = ? AND scene = ? AND create_date >= ?',
      )
      .bind(email, RESET_SCENE, dayStart)
      .first<{ c: number }>();
    if (Number(sentToday?.c ?? 0) >= SEND_DAILY_CAP) return ok(c, t('auth.resetMailSent'));
    // IP 维度：换邮箱轰炸同样按同构成功静默降级（这里任何错误码都会泄露「该邮箱已注册」）
    if (!(await consumeIpSendBudget(db, c, RESET_SCENE))) return ok(c, t('auth.resetMailSent'));

    const token = randomTokenHex();
    // 单活一次性：旧未用 token 作废
    await db
      .prepare('UPDATE bbs_email_code SET used = 1 WHERE email = ? AND scene = ? AND used = 0')
      .bind(email, RESET_SCENE)
      .run();
    await db
      .prepare('INSERT INTO bbs_email_code (email, code, scene, create_date, expiry, used) VALUES (?, ?, ?, ?, ?, 0)')
      .bind(email, token, RESET_SCENE, ts, ts + RESET_TOKEN_TTL)
      .run();
    const base = (c.env.SITE_URL ?? '').replace(/\/$/, '');
    const link = `${base}/reset-password?email=${encodeURIComponent(email)}&token=${token}`;
    // 发信同样走 waitUntil 不阻塞（§D.6 映射）；token 行已入库，投递失败不影响链接有效性
    const work = provider
      .send(
        email,
        t('auth.resetMailSubject', { site: setting.sitename }),
        t('auth.resetMailBody', { link }),
      )
      .catch(() => false);
    const ex = safeExecCtx(c);
    if (ex) ex.waitUntil?.(work);
    else await work;
    return ok(c, t('auth.resetMailSent'));
  });

  // 找回密码第二步：校验一次性 token → 前端预哈希口令入库（PBKDF2）→ token_version+1 吊销既有会话（§8.4）
  app.post('/api/auth/password-reset/confirm', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const b = await readJson<{ email?: string; token?: string; password?: string }>(c);
    const email = (b.email ?? '').trim().toLowerCase();
    const token = (b.token ?? '').trim();
    if (!email || !token) throw new AppError(Code.FORM_INVALID_EMAIL, t('auth.emailOrTokenMissing'));
    const prer = isPassword(b.password ?? '', t);
    if (prer) throw new AppError(Code.FORM_PASSWORD_MISMATCH, prer);

    // A1：失败即原子自增，以返回值判定是否锁死，避免脚本批量试探 token/邮箱组合。
    const failSubject = `${ipLongOf(c)}:${email}`;
    // 前置读（非 cache）：锁定期内正确 token 同样拒绝，与原实现一致
    if ((await rateCounterValue(db, 'reset_fail', failSubject, RESET_CONFIRM_TTL)) >= RESET_CONFIRM_LIMIT) {
      throw new AppError(Code.RATE_LIMITED, t('auth.tooManyFails'));
    }
    const noteFailure = async (): Promise<boolean> => {
      const cnt = await atomicIncr(db, 'reset_fail', failSubject, RESET_CONFIRM_TTL);
      return cnt >= RESET_CONFIRM_LIMIT;
    };

    const ts = now();
    const row = await db
      .prepare<{ id: number }>(
        'SELECT id FROM bbs_email_code WHERE email = ? AND scene = ? AND code = ? AND used = 0 AND expiry > ? ORDER BY id DESC LIMIT 1',
      )
      .bind(email, RESET_SCENE, token, ts)
      .first<{ id: number }>();
    if (!row) {
      if (await noteFailure()) throw new AppError(Code.RATE_LIMITED, t('auth.tooManyFails'));
      throw new AppError(Code.FORM_EMAIL_CODE_ERROR, t('auth.resetLinkInvalid'));
    }
    const u = await db.prepare('SELECT uid FROM bbs_user WHERE email = ?').bind(email).first<{ uid: number }>();
    if (!u) {
      if (await noteFailure()) throw new AppError(Code.RATE_LIMITED, t('auth.tooManyFails'));
      throw new AppError(Code.FORM_EMAIL_CODE_ERROR, t('auth.resetLinkInvalid'));
    }
    const uid = Number(u.uid);

    /* B5：先 CAS 原子消费 token（used 0→1），只有抢到的请求才继续改密。
     * 并发两笔都读到 used=0 时，仅一笔 changes=1；另一笔 changes=0 立即判失败，
     * 杜绝同一链接被用两次且两次都返回成功。消费先于改密：失败方绝不触碰用户口令。 */
    const claim = await db
      .prepare('UPDATE bbs_email_code SET used = 1 WHERE id = ? AND used = 0 AND expiry > ?')
      .bind(Number(row.id), ts)
      .run();
    const claimChanges = Number((claim as { meta?: { changes?: number } }).meta?.changes ?? -1);
    if (claimChanges === 0) {
      if (await noteFailure()) throw new AppError(Code.RATE_LIMITED, t('auth.tooManyFails'));
      throw new AppError(Code.FORM_EMAIL_CODE_ERROR, t('auth.resetLinkInvalid'));
    }

    const stored = await hashPassword(b.password!);
    /* 改密 = 全端登出：token_version++ 使 JWT 轨（at/admin_at）失效；会话轨 sid 读取不校验 tv，
     * 须显式删除该用户所有 bbs_session 行。两件事同批原子，不留「口令已改但会话仍在」的窗口。 */
    await db.batch([
      db
        .prepare('UPDATE bbs_user SET password = ?, salt = ?, token_version = token_version + 1 WHERE uid = ?')
        .bind(stored, '', uid) as unknown as Stmt,
      db.prepare('DELETE FROM bbs_session WHERE uid = ?').bind(uid) as unknown as Stmt,
    ]);
    await cache.del(`user:${uid}`);
    await resetRateCounter(db, 'reset_fail', failSubject);
    return ok(c, t('auth.resetDone'));
  });

  app.delete('/api/auth/logout', async (c) => {
    const t = c.get('t');
    const { db, cache } = core(c);
    const sid = c.req.header('cookie')?.match(/(?:^|;\s*)sid=([^;]+)/)?.[1];
    const viewer = await loadViewer(cache, db, c);
    if (viewer.uid > 0) {
      // 登出 = 全端吊销：JWT 是无状态 100 天令牌，服务端唯一撤销手段是 token_version；
      // 若只删当前 sid，被盗的 at cookie 在登出后依然完全有效（且可经 loadViewer 重建
      // session）——「登出止损」形同虚设。故与改密吊销共用同一套三件套：
      // tv+1（废 JWT/admin_at）+ 删该用户全部 session 行 + user:{uid} 缓存失效。
      await db
        .prepare('UPDATE bbs_user SET token_version = token_version + 1 WHERE uid = ?')
        .bind(viewer.uid)
        .run();
      await destroyUserSessions(db, viewer.uid);
      await cache.del(`user:${viewer.uid}`);
    } else if (sid) {
      // 登录态不可辨（如库瞬时故障读不到用户）时至少撤销当前 session 行
      await destroySession(db, sid);
    }
    // A4：Secure 跟随当前请求协议，与 csrf/adminGuard 同口径（SITE_URL 可能是 http 的预览域）
    const secure = isHttpsRequest(c);
    setCookie(c, 'sid', '', { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: 0 });
    setCookie(c, 'at', '', { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: 0 });
    // 后台轨 Cookie 一并清除：登出即退出后台，防 admin_at 残留复用
    setCookie(c, 'admin_at', '', { path: '/', httpOnly: true, sameSite: 'Lax', secure, maxAge: 0 });
    return ok(c, t('auth.logoutDone'));
  });

  /* ---------------- A1：两步验证 ---------------- */

  // 生成 secret：登录态；返回 otpauth URI 供前端出二维码，secret 明文仅此一次下发。
  // setup 只把 secret 暂存 KV（mfa:secret:<uid>），此时 isMfaEnabled 仍 false（登录不拦截）；
  // 只有 enable 校验 6 位码通过后才写 mfa:recovery:<uid>，两者齐全才视为正式开启。
  app.post('/api/auth/mfa/setup', async (c) => {
    const t = c.get('t');
    const { db } = core(c);
    const v = await loadViewer(c.get('cache'), db, c);
    if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
    const secret = generateTotpSecret();
    await putPendingSecret(db, v.uid, secret);
    await auditMfaEvent(db, v.uid, 'mfa.setup', { ip: ipLongOf(c) });
    const account = String(v.username || v.uid);
    return ok(c, t('auth.mfaRequired'), {
      data: { secret, uri: otpauthUri(secret, 'FreeIDX', account) },
    });
  });

  // 启用：须先用上一步 secret 生成 6 位码校验一次（防止填错 secret 导致永久锁死）。
  app.post('/api/auth/mfa/enable', async (c) => {
    const t = c.get('t');
    const { db } = core(c);
    const v = await loadViewer(c.get('cache'), db, c);
    if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
    if (await isMfaEnabled(db, v.uid)) throw new AppError(Code.VALIDATION_ERROR, t('auth.mfaAlreadyEnabled'));
    const secret = await getMfaSecret(db, v.uid);
    if (!secret) throw new AppError(Code.VALIDATION_ERROR, t('auth.mfaNotEnabled'));
    const b = await readJson<{ code?: string }>(c);
    if (!(await verifySecondFactor(db, v.uid, b.code ?? ''))) {
      await auditMfaEvent(db, v.uid, 'mfa.verify_fail', { ip: ipLongOf(c), scene: 'enable' });
      throw new AppError(Code.VALIDATION_ERROR, t('auth.mfaCodeInvalid'));
    }
    const recoveryCodes = await enableMfa(db, v.uid, secret);
    await auditMfaEvent(db, v.uid, 'mfa.enable', { ip: ipLongOf(c), recovery: recoveryCodes.length });
    return ok(c, t('auth.mfaEnabled'), { data: { recoveryCodes } });
  });

  // 关闭：口令 + 二步码双要素（防会话被盗后单靠二步码关掉防护）
  app.post('/api/auth/mfa/disable', async (c) => {
    const t = c.get('t');
    const { db } = core(c);
    const v = await loadViewer(c.get('cache'), db, c);
    if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
    if (!(await isMfaEnabled(db, v.uid))) throw new AppError(Code.VALIDATION_ERROR, t('auth.mfaNotEnabled'));
    const b = await readJson<{ password?: string; code?: string }>(c);
    const prer = isPassword(b.password ?? '', t);
    if (prer) throw new AppError(Code.FORM_PASSWORD_MISMATCH, prer);
    const user = await db
      .prepare<UserSessionRow>(`SELECT ${USER_SESSION_COLS} FROM bbs_user WHERE uid = ?`)
      .bind(v.uid)
      .first<UserSessionRow>();
    if (!user || !(await verifyClientPassword(b.password!, user.password, user.salt)).ok) {
      throw new AppError(Code.FORM_PASSWORD_MISMATCH, t('auth.passwordWrong'));
    }
    if (!(await verifySecondFactor(db, v.uid, b.code ?? ''))) {
      await auditMfaEvent(db, v.uid, 'mfa.verify_fail', { ip: ipLongOf(c), scene: 'disable' });
      throw new AppError(Code.VALIDATION_ERROR, t('auth.mfaCodeInvalid'));
    }
    await disableMfa(db, v.uid);
    await auditMfaEvent(db, v.uid, 'mfa.disable', { ip: ipLongOf(c) });
    return ok(c, t('auth.mfaDisabled'));
  });

  // 查询状态：登录态，前端「安全设置」页据此渲染开启/关闭态
  app.get('/api/auth/mfa/status', async (c) => {
    const { db } = core(c);
    const v = await loadViewer(c.get('cache'), db, c);
    if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, c.get('t')('common.pleaseLogin'));
    return ok(c, '', { data: { enabled: await isMfaEnabled(db, v.uid), recoveryCount: await recoveryCount(db, v.uid) } });
  });

  // A1 收尾：恢复码重新生成（口令 + 当前二步码双要素，与关闭同口径）。
  // 旧码立即失效，明文仅本次响应下发；任一要素错都不写库。
  app.post('/api/auth/mfa/recovery/regenerate', async (c) => {
    const t = c.get('t');
    const { db } = core(c);
    const v = await loadViewer(c.get('cache'), db, c);
    if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
    if (!(await isMfaEnabled(db, v.uid))) throw new AppError(Code.VALIDATION_ERROR, t('auth.mfaNotEnabled'));
    const b = await readJson<{ password?: string; code?: string }>(c);
    const prer = isPassword(b.password ?? '', t);
    if (prer) throw new AppError(Code.FORM_PASSWORD_MISMATCH, prer);
    const user = await db
      .prepare<UserSessionRow>(`SELECT ${USER_SESSION_COLS} FROM bbs_user WHERE uid = ?`)
      .bind(v.uid)
      .first<UserSessionRow>();
    if (!user || !(await verifyClientPassword(b.password!, user.password, user.salt)).ok) {
      throw new AppError(Code.FORM_PASSWORD_MISMATCH, t('auth.passwordWrong'));
    }
    if (!(await verifySecondFactor(db, v.uid, b.code ?? ''))) {
      await auditMfaEvent(db, v.uid, 'mfa.verify_fail', { ip: ipLongOf(c), scene: 'recovery_regen' });
      throw new AppError(Code.VALIDATION_ERROR, t('auth.mfaCodeInvalid'));
    }
    const recoveryCodes = await regenerateRecovery(db, v.uid);
    await auditMfaEvent(db, v.uid, 'mfa.recovery_regen', { ip: ipLongOf(c), recovery: recoveryCodes.length });
    return ok(c, t('auth.mfaRecoveryRegenerated'), { data: { recoveryCodes } });
  });

  // 二步校验终点：凭登录阶段签发的短期 ticket + 6 位码/恢复码换正式会话。
  // 频控：IP×ticket 原子计数 5 次锁 15min，防脚本爆破 6 位码。
  app.post('/api/auth/mfa/verify', async (c) => {
    const t = c.get('t');
    const { db } = core(c);
    const b = await readJson<{ ticket?: string; code?: string }>(c);
    const ticket = (b.ticket ?? '').trim();
    if (!ticket) throw new AppError(Code.VALIDATION_ERROR, t('auth.mfaTicketInvalid'));
    const failSubject = `${ipLongOf(c)}:${ticket}`;
    if ((await rateCounterValue(db, 'mfa_fail', failSubject, FAIL_LOCK_TTL)) >= FAIL_LIMIT) {
      throw new AppError(Code.RATE_LIMITED, t('auth.tooManyFails'));
    }
    const p = await consumePending(db, ticket);
    if (!p) throw new AppError(Code.VALIDATION_ERROR, t('auth.mfaTicketInvalid'));
    if (!(await verifySecondFactor(db, p.uid, b.code ?? ''))) {
      await atomicIncr(db, 'mfa_fail', failSubject, FAIL_LOCK_TTL);
      await auditMfaEvent(db, p.uid, 'mfa.verify_fail', { ip: ipLongOf(c), scene: 'login' });
      throw new AppError(Code.VALIDATION_ERROR, t('auth.mfaCodeInvalid'));
    }
    await resetRateCounter(db, 'mfa_fail', failSubject);
    await grant(c, p.uid, p.tv, p.gid);
    return ok(c, t('auth.loginDone'), { data: { uid: p.uid, gid: p.gid } });
  });

  /* A2 设备管理（列出/踢下线）由 /api/my/sessions 提供（前端 MePage 的 SessionsPanel 已在用），
   * 本模块不重复实现；此处只负责「异地登录提醒」（见 login 的 noteLoginDevice + noticeSend）。 */

  return app;
}
