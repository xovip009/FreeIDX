/**
 * 前端 UI 自检诊断上报（公开写 + admin 只读）。
 *
 *  POST /api/diag              body { vid, kind, durationMs, detail }
 *  GET  /api/admin/diag        ?vid=...&limit=20 → 已上报 vid 列表 + 指定 vid 的事件
 *
 * 与 B2 遥测分离：遥测只存数字聚合，无法带出「卡住前最后做了什么」。
 * 这里把面包屑写进 KV（14 天 TTL），零迁移；adminGuard 已覆盖 /api/admin/*。
 * 全链路 fail-soft：诊断写入失败绝不影响用户操作。
 */
import { Hono, type Context } from 'hono';
import { ok } from '../../middleware/envelope';
import { normalizeVid, statDay } from '../stats/core';
import { visitorIdOf } from '../stats/visitor';
import { intParam, type ReadEnv } from '../shared';
import {
  appendIndex,
  appendVid,
  clampDuration,
  diagCooldownKey,
  diagEventKey,
  diagIndexKey,
  diagObjectsKey,
  DIAG_COOLDOWN_SEC,
  DIAG_MAX_OBJECTS_PER_DAY,
  DIAG_TTL_SEC,
  DIAG_VIDS_KEY,
  isDiagKind,
  parseList,
  sanitizeDetail,
  type DiagEvent,
  type DiagIndexItem,
} from './core';

type Ctx = Context<ReadEnv>;

/** 公开上报：vid 冷却 + 类型白名单 + 限长；返回 accepted 供前端决定保留/清除本地记录 */
async function report(c: Ctx): Promise<Response> {
  c.header('Cache-Control', 'no-store');
  try {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return ok(c, 'ok', { data: { accepted: 0 } });
    }
    /* B3：body.vid 仅为前端提示，脚本可随机伪造；冷却/索引键一律用服务端签发 vid
       （HMAC(IP(/64)+会话+站点盐)），随机 vid 换不出新桶。响应回带归一化 vid。 */
    const vid = await visitorIdOf(c);
    const last = Number((await c.env.CACHE.get(diagCooldownKey(vid))) ?? 0);
    const elapsed = Date.now() - last;
    if (last && elapsed < DIAG_COOLDOWN_SEC * 1000) {
      return ok(c, 'ok', { data: { accepted: 0, vid, retryAfterMs: DIAG_COOLDOWN_SEC * 1000 - elapsed } });
    }
    await c.env.CACHE.put(diagCooldownKey(vid), String(Date.now()), { expirationTtl: DIAG_COOLDOWN_SEC * 2 });

    if (!isDiagKind(body.kind)) return ok(c, 'ok', { data: { accepted: 0, vid } });

    /* 全局 KV 对象数上限：按日计事件数，TTL 14 天 ⇒ 同时存活对象有上界。
       即使攻击者轮换 IP/会话拿到不同签名 vid，也无法无限建 diag:ev:* key。 */
    const budgetKey = diagObjectsKey(statDay());
    const used = Number((await c.env.CACHE.get(budgetKey)) ?? 0);
    if (used >= DIAG_MAX_OBJECTS_PER_DAY) return ok(c, 'ok', { data: { accepted: 0, vid } });
    await c.env.CACHE.put(budgetKey, String(used + 1), { expirationTtl: DIAG_TTL_SEC });

    const ts = Date.now();
    const nonce = Math.random().toString(36).slice(2, 10);
    const key = diagEventKey(vid, ts, nonce);
    const event: DiagEvent = {
      k: body.kind,
      d: clampDuration(body.durationMs),
      t: ts,
      x: sanitizeDetail(body.detail),
    };
    await c.env.CACHE.put(key, JSON.stringify(event), { expirationTtl: DIAG_TTL_SEC });

    const index = appendIndex(await c.env.CACHE.get(diagIndexKey(vid)), {
      key,
      t: ts,
      k: event.k,
      d: event.d,
    } satisfies DiagIndexItem);
    await c.env.CACHE.put(diagIndexKey(vid), JSON.stringify(index), { expirationTtl: DIAG_TTL_SEC });
    await c.env.CACHE.put(
      DIAG_VIDS_KEY,
      JSON.stringify(appendVid(await c.env.CACHE.get(DIAG_VIDS_KEY), vid)),
      { expirationTtl: DIAG_TTL_SEC },
    );
    return ok(c, 'ok', { data: { accepted: 1, vid } });
  } catch {
    return ok(c, 'ok', { data: { accepted: 0 } });
  }
}

/** 后台只读：先列出有上报的 vid，带 vid 参数再读该 vid 最近 limit 条详情 */
async function list(c: Ctx): Promise<Response> {
  try {
    const limit = Math.min(50, Math.max(1, intParam(c.req.query('limit'), 20)));
    const vids = parseList<string>(await c.env.CACHE.get(DIAG_VIDS_KEY));
    const rawVid = c.req.query('vid');
    if (!rawVid) return ok(c, 'ok', { data: { vids, vid: null, events: [] } });

    const vid = normalizeVid(rawVid);
    const index = parseList<DiagIndexItem>(await c.env.CACHE.get(diagIndexKey(vid)))
      .filter((x) => x && typeof x.key === 'string')
      .slice(-limit)
      .reverse();
    const events = await Promise.all(
      index.map(async (item) => {
        const raw = await c.env.CACHE.get(item.key);
        if (!raw) return null;
        try {
          return { key: item.key, ...(JSON.parse(raw) as DiagEvent) };
        } catch {
          return null;
        }
      }),
    );
    return ok(c, 'ok', { data: { vids, vid, events: events.filter(Boolean) } });
  } catch {
    return ok(c, 'ok', { data: { vids: [], vid: null, events: [] } });
  }
}

export function diagRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.post('/api/diag', report);
  app.get('/api/admin/diag', list);
  return app;
}
