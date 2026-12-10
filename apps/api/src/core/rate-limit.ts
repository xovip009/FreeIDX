/**
 * 通用计数型频控（A2）：发帖/回帖/附件在 Turnstile 之外再加一层按 uid + IP 的窗口限额。
 * 动机：未配置 TURNSTILE_SECRET 时 verifyTurnstile 直通（见 core/turnstile.ts），
 * 此时写接口对脚本完全敞开；配置后 Turnstile 也只挡机器人，同一真人刷帖仍需限额。
 *
 * 计数落 D1 bbs_rate_counter（0054）：先前走 bbs_cache 的「读-判-写」三步，
 * 多 isolate 并发读同一旧值后各自写入 +1，实际阈值被放大。现改为单条 UPSERT
 * `cnt = cnt + 1 ... RETURNING cnt`，判定依据为数据库返回的权威计数，天然原子。
 * 每次请求 2 条 D1 写（uid/IP 双闸），比原方案 2 读 + 2 写还少一半往返。
 * fail-open：数据库异常放行，绝不因基础设施抖动阻断正常用户发帖（与 AI 限流 fail-soft 同口径）。
 */
import type { D1b } from './db';

/** 每 60 秒窗口的写操作上限（主题/回帖各计一条；留足真人连续回帖空间） */
export const WRITE_RATE_LIMIT = 12;

/**
 * F1 各动作分钟上限。资金类从严、社交类留足真人空间；
 * 限额集中定义避免各端点魔数漂移，改值只动此处。
 */
export const ACTION_LIMITS = {
  transfer: 10,
  exchange: 6,
  tip: 20,
  task_claim: 30,
  order: 8,
  pm: 12,
  follow: 30,
  search_ip: 30,
  my_export: 6,
} as const;
const WINDOW_SEC = 60;
/** 计数行保留窗口：分钟桶 + 5 分钟余量，每小时 cron 统一 GC */
export const RATE_COUNTER_KEEP_BUCKETS = 5;

/**
 * scope → 窗口秒数（同时决定 bucket 粒度与 GC 保留口径）。
 * - thread/reply/attach：写操作分钟桶（A2 原口径）
 * - login_fail/reset_fail/code_fail/admin_token_fail：认证失败锁 15min
 * - send_ip：IP 发信预算按小时桶（与 IP_SEND_WINDOW 对齐）
 * 统一注册在此，GC 才能按各自粒度算 cutoff——否则小时桶会被分钟 cutoff 误删，预算秒归零。
 */
export const RATE_SCOPE_WINDOWS: Readonly<Record<string, number>> = {
  thread: WINDOW_SEC,
  reply: WINDOW_SEC,
  attach: WINDOW_SEC,
  // F1 资金/社交端点动作闸：与写操作同为分钟桶，统一走 GC 的分钟组，勿用其它窗口。
  transfer: WINDOW_SEC,
  exchange: WINDOW_SEC,
  tip: WINDOW_SEC,
  task_claim: WINDOW_SEC,
  order: WINDOW_SEC,
  pm: WINDOW_SEC,
  follow: WINDOW_SEC,
  search_ip: WINDOW_SEC,
  // B2 热搜词：小时桶（与 atomicIncr 的 SEARCH_HOT_WINDOW=3600 对齐），GC 按 3600 窗口保留 2 桶
  search_kw: 3600,
  // B1 个人数据导出：与搜索同为分钟桶，防脚本批量拖库自己的数据
  my_export: WINDOW_SEC,
  login_fail: 900,
  reset_fail: 900,
  code_fail: 900,
  admin_token_fail: 900,
  // A1：两步验证码失败锁 15min（与 login_fail 同粒度，防脚本爆破 6 位码）
  mfa_fail: 900,
  send_ip: 3600,
  // A4：AI 日配额与日成本预留按 UTC 日分桶；GC 对 86400 桶保留 2 个（今天+昨天）
  ai_quota: 86400,
  ai_cost: 86400,
};

/**
 * 通用原子自增：按窗口算桶，单条 UPSERT ... RETURNING cnt 返回权威计数。
 * fail-open：D1 异常返回 0，调用方据此放行主流程（不阻断真人登录/重置/发信）。
 * @param scope 计数桶（见 RATE_SCOPE_WINDOWS）
 * @param subject 主体（如 `ip:账号`、`email`、`ip:场景`）
 * @param ttlSec 窗口秒数（决定 bucket 粒度；调用方与注册表保持一致）
 */
export async function atomicIncr(db: D1b, scope: string, subject: string, ttlSec: number): Promise<number> {
  try {
    const bucket = Math.floor(Date.now() / 1000 / Math.max(1, ttlSec));
    const row = await db
      .prepare(
        `INSERT INTO bbs_rate_counter (bucket, scope, subject, cnt) VALUES (?, ?, ?, 1)
         ON CONFLICT(bucket, scope, subject) DO UPDATE SET cnt = cnt + 1 RETURNING cnt`,
      )
      .bind(bucket, scope, subject)
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  } catch (e) {
    console.warn('[rate-limit] D1 counter failed, fail-open:', e instanceof Error ? e.message : e);
    return 0;
  }
}

/**
 * 通用原子增减（A4 成本预留）：与 atomicIncr 同型 UPSERT，但支持任意增量（负数=释放）。
 * 返回权威计数；fail-open 返回 0。floorAtZero=true 时扣减不会把计数压成负数。
 */
export async function atomicAdd(
  db: D1b,
  scope: string,
  subject: string,
  ttlSec: number,
  amount: number,
  floorAtZero = false,
): Promise<number> {
  try {
    const bucket = Math.floor(Date.now() / 1000 / Math.max(1, ttlSec));
    const expr = floorAtZero && amount < 0 ? 'MAX(0, cnt + excluded.cnt)' : 'cnt + excluded.cnt';
    const row = await db
      .prepare(
        `INSERT INTO bbs_rate_counter (bucket, scope, subject, cnt) VALUES (?, ?, ?, ?)
         ON CONFLICT(bucket, scope, subject) DO UPDATE SET cnt = ${expr} RETURNING cnt`,
      )
      .bind(bucket, scope, subject, amount)
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  } catch (e) {
    console.warn('[rate-limit] D1 counter add failed, fail-open:', e instanceof Error ? e.message : e);
    return 0;
  }
}

/**
 * 读取当前桶计数：仅用于「已锁账号连正确口令/token 也拒绝」的前置判定。
 * 权威判定仍是 atomicIncr 的返回值——本读只影响短窗口内的早拒，不参与读-改-写。
 */
export async function rateCounterValue(db: D1b, scope: string, subject: string, ttlSec: number): Promise<number> {
  try {
    const bucket = Math.floor(Date.now() / 1000 / Math.max(1, ttlSec));
    const row = await db
      .prepare<{ cnt: number }>('SELECT cnt FROM bbs_rate_counter WHERE bucket = ? AND scope = ? AND subject = ?')
      .bind(bucket, scope, subject)
      .first<{ cnt: number }>();
    return Number(row?.cnt ?? 0);
  } catch {
    return 0; // fail-open：读不到计数就当未锁
  }
}

/** 成功路径重置失败计数：删除该主体全部桶（fail-open，计数是加固层不是主流程） */
export async function resetRateCounter(db: D1b, scope: string, subject: string): Promise<void> {
  try {
    await db.prepare('DELETE FROM bbs_rate_counter WHERE scope = ? AND subject = ?').bind(scope, subject).run();
  } catch (e) {
    console.warn('[rate-limit] D1 counter reset failed, ignore:', e instanceof Error ? e.message : e);
  }
}

/**
 * 原子计数 + 判定是否放行。返回 true=放行，false=超限。
 * 两个维度都先自增再判定：被拒请求也占额度，是不被绕过的保守口径；
 * 超限行会在 60s 后随新桶自然失效，不会长期锁死用户。
 * @param db D1 句柄
 * @param kind 'thread' | 'reply' | 'attach'（分桶，互不占用额度）
 * @param uid 登录用户 uid（>0）
 * @param ipLong 点分 IPv4 转整数（ipToLong）
 */
export async function writeRateAllow(
  db: D1b,
  kind: 'thread' | 'reply' | 'attach',
  uid: number,
  ipLong: number,
  limit = WRITE_RATE_LIMIT,
): Promise<boolean> {
  try {
    const subjects = [`u:${uid}`, `ip:${ipLong}`];
    const counts = await Promise.all(subjects.map((subject) => atomicIncr(db, kind, subject, WINDOW_SEC)));
    // 任一维度超限即拒（uid 与 IP 双闸）
    return counts.every((n) => n <= limit);
  } catch (e) {
    console.warn('[write-rate] D1 counter failed, fail-open:', e instanceof Error ? e.message : e);
    return true;
  }
}

/**
 * F1 通用动作频控：uid + IP 双闸的原子判定，scope 必须已在 RATE_SCOPE_WINDOWS 注册（否则 GC 漏清）。
 * 与 writeRateAllow 同型，但限额按动作单独传入；fail-open 与既有口径一致。
 * @param scope 动作分桶（见 RATE_SCOPE_WINDOWS 的 F1 段）
 * @param uid 登录 uid；<=0 时只判 IP 闸（匿名搜索）
 * @param ipLong IPv4 整数 / IPv6 折叠值
 */
export async function actionRateAllow(
  db: D1b,
  scope: string,
  uid: number,
  ipLong: number,
  limit: number,
): Promise<boolean> {
  const subjects = uid > 0 ? [`u:${uid}`, `ip:${ipLong}`] : [`ip:${ipLong}`];
  const ttl = RATE_SCOPE_WINDOWS[scope] ?? WINDOW_SEC;
  try {
    const counts = await Promise.all(subjects.map((subject) => atomicIncr(db, scope, subject, ttl)));
    return counts.every((n) => n <= limit);
  } catch (e) {
    console.warn('[action-rate] D1 counter failed, fail-open:', e instanceof Error ? e.message : e);
    return true;
  }
}

/**
 * 每小时档清理过期计数桶：按 scope 窗口分组算 cutoff。
 * 分钟桶保留 5 个（覆盖当前窗口 + 4 分钟余量），粗粒度桶保留 2 个（覆盖当前 + 1 个窗口）。
 * 不能只用分钟 cutoff——认证 15min / 发信 1h 桶的桶号远小于分钟桶号，会被一次性全删，限流形同虚设。
 */
export async function rateCounterGc(db: D1b, nowSec: number): Promise<number> {
  const groups = new Map<number, string[]>();
  for (const [scope, windowSec] of Object.entries(RATE_SCOPE_WINDOWS)) {
    const scopes = groups.get(windowSec) ?? [];
    scopes.push(scope);
    groups.set(windowSec, scopes);
  }
  let removed = 0;
  for (const [windowSec, scopes] of groups) {
    const keep = windowSec === WINDOW_SEC ? RATE_COUNTER_KEEP_BUCKETS : 2;
    const cutoff = Math.floor(nowSec / windowSec) - keep;
    const ph = scopes.map(() => '?').join(',');
    const r = await db
      .prepare(`DELETE FROM bbs_rate_counter WHERE bucket < ? AND scope IN (${ph})`)
      .bind(cutoff, ...scopes)
      .run();
    removed += Number((r.meta as unknown as { changes?: number } | undefined)?.changes ?? 0);
  }
  return removed;
}
