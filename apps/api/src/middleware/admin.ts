/**
 * 后台守卫（T3-3，DoD：非 gid=1 一律 403）：校验 admin_at（JWT）→ 回查 bbs_user.gid===1 且 token_version 匹配 → 每次续期滑动 1h。
 * 与前台会话解耦：仅凭 admin_at 独立密钥签名；缺密钥/缺 cookie/过期/降组/改密 → 清 cookie + 403（业务码 NO_PERMISSION，HTTP 403）。
 * 挂载方式：app.use('/api/admin/*', adminGuard())——先于 admin 路由；无 admin_at 时对任意 /api/admin/* 直接拒绝。
 */
import type { MiddlewareHandler } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { ADMIN_TOKEN_TTL, Code, GroupId } from '@freeidx/shared';
import { AppError } from './envelope';
import { issueAdminToken, readAdminToken } from '../core/auth/admin';
import { isHttpsRequest } from '../core/site';
import { adminUidOf } from '../modules/shared';
import type { ReadEnv } from '../modules/shared';

const cookieAttrs = (secure: boolean) => ({ path: '/', httpOnly: true, sameSite: 'Lax' as const, secure });

export function adminGuard(): MiddlewareHandler<ReadEnv> {
  return async (c, next) => {
    const t = c.get('t');
    const secret = c.env.ADMIN_JWT_SECRET ?? c.env.JWT_SECRET ?? '';
    // Secure 跟随当前请求协议（多域名/预览域下 SITE_URL 可能与实际请求域不一致）
    const secure = isHttpsRequest(c);
    if (!secret) throw new AppError(Code.NO_PERMISSION, t('guard.secretMissing'), {}, 403);

    const reject = (message: string): never => {
      setCookie(c, 'admin_at', '', { ...cookieAttrs(secure), maxAge: 0 });
      throw new AppError(Code.NO_PERMISSION, message, {}, 403);
    };

    const p = await readAdminToken(getCookie(c, 'admin_at'), secret);
    if (!p) return reject(t('guard.loginRequired'));

    const u = await c
      .get('db')
      .prepare<{ gid: number; token_version: number }>('SELECT gid,token_version FROM bbs_user WHERE uid = ?')
      .bind(p.uid)
      .first<{ gid: number; token_version: number }>();
    if (!u || Number(u.token_version) !== p.tv) return reject(t('guard.denied'));

    // B3 RBAC：gid=1 超管全站放行；否则查有效后台角色（版主/运营/超级版主），按角色 scope 放行。
    const isSuper = Number(u.gid) === GroupId.ADMIN;
    let all = isSuper;
    let fids: number[] = [];
    if (!isSuper) {
      const roles = await c.get('db')
        .prepare<{ fid: number }>('SELECT fid FROM bbs_staff_role WHERE uid = ? AND status = 1')
        .bind(p.uid)
        .all();
      const rows = roles.results ?? [];
      if (!rows.length) return reject(t('guard.denied'));
      all = rows.some((r) => Number(r.fid) === 0);
      fids = [...new Set(rows.map((r) => Number(r.fid)).filter((f) => f > 0))];
    }
    c.set('adminScope', { all, fids, isGidAdmin: isSuper });

    /* A1：adminScope 此前只写不拦，单 fid 授权 staff 凭 admin_at 可直呼全站路由
       （setting / users:ban / orders:refund / staff / export / maintenance / cache:clear）。
       全站路由要求 scope.all（fid=0 运营或超管）；单 fid staff 仅放行已按 fid 过滤的
       工作台与举报队列。此处直接拒绝，不复用 reject() 以免误清 staff 的后台令牌。 */
    if (!all) {
      const path = new URL(c.req.url).pathname;
      const fidScoped =
        path === '/api/admin/workbench' ||
        path.startsWith('/api/admin/moderation/reports');
      if (!fidScoped) throw new AppError(Code.NO_PERMISSION, t('guard.denied'), {}, 403);
    }

    // 续期：滑动 1h，活跃后台不掉线、闲置超 1h 自然过期（3600s 滑动续期语义）
    const fresh = await issueAdminToken(secret, p.uid, Number(u.token_version));
    setCookie(c, 'admin_at', fresh, { ...cookieAttrs(secure), maxAge: ADMIN_TOKEN_TTL });
    await next();
  };
}

/**
 * D3 高风险后台动作审计：记录破坏性写（删/作废/退款/清空）与高危非删除写（改积分/配置/封禁/改组等）。
 * F3：原 DANGEROUS 只认 delete/remove/refund 等路径，改积分、改配置、封禁、改权限组均不落审计，
 * 事后无法追溯「谁在何时改了余额/权限」。本轮扩为两段正则：
 *  - DESTRUCTIVE：原破坏性动作，保持全匹配；
 *  - SENSITIVE_WRITE：高危资源写路径，按「动作段/资源段」锚定，避免误吞普通查询类 POST（如 ai/test、simulate）。
 * 敏感字段永不入表：detail 只存 method + 查询串（去 token/key/密码类参数），body 一律不记。
 * fail-soft：审计写失败不阻断主操作，仅告警（审计表非业务主链路）。
 */
const DESTRUCTIVE = /\/(?:delete|remove|void|refund|clear|purge|recycle|empty|truncate)(?:\/|$)|\/cache\/clear(?:\/|$)/i;
const SENSITIVE_WRITE = /\/(?:points\/(?:adjust|balance|groups|register-credits|rules|upgrade)|setting(?:\/|$)|email-setting(?:\/|$)|users\/[^/]+\/(?:ban|unban)|users\/[^/]+$|users\/bans|groups(?:\/|$)|staff(?:\/|$)|v\/(?:setting|user|pass|reject)|vip\/plans(?:\/|$)|mcp\/tokens(?:\/|$)|orders\/[^/]+\/settle|check\/(?:batch|setting)|extensions\/[^/]+$|notices(?:\/|$)|forums\/[^/]+\/icon)/i;
const SENSITIVE_Q = /(token|key|secret|password|pwd|code)=[^&]*/gi;

export function adminActionAudit(): MiddlewareHandler<ReadEnv> {
  return async (c, next) => {
    if (c.req.method === 'GET' || c.req.method === 'HEAD' || c.req.method === 'OPTIONS') return next();
    const url = new URL(c.req.url);
    if (!DESTRUCTIVE.test(url.pathname) && !SENSITIVE_WRITE.test(url.pathname)) return next();
    const db = c.get('db');
    const q = url.search.replace(SENSITIVE_Q, 'token=[redacted]').slice(0, 300);
    const detail = JSON.stringify({ method: c.req.method, query: q });
    // uid 从 admin_at 解出的 token 取（守卫已验签）；拿不到记 0，不阻断主操作。
    const uid = await adminUidOf(c);
    try {
      await db
        .prepare('INSERT INTO bbs_admin_action_audit (uid,action,target,detail,create_date) VALUES (?,?,?,?,?)')
        .bind(uid, c.req.method, url.pathname.slice(0, 200), detail, Math.floor(Date.now() / 1000))
        .run();
    } catch (e) {
      console.warn('[admin-audit] write failed:', e instanceof Error ? e.message : String(e));
    }
    await next();
  };
}
