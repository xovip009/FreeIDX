/**
 * 自建访问统计路由（GET /api/stats/hit?path=&vid=；后台看板 GET /api/admin/stats/overview）。
 *
 * 设计要点：
 *  - GET 而非 POST：页面每次加载即打点，无需 CSRF；且不在 API_TTL 白名单 → 边缘层不缓存。
 *  - PV 每次 +1；UV 用 KV 按 (day, 服务端签 vid) 去重（2 天 TTL 自动 GC），同访客同日只计一次 site/page。
 *  - 防刷（A2/B3）：空/爬虫 UA 不计；同一服务端签 vid（含 IP(/64)+会话）10s 内重复打点只计首次（KV last-hit），
 *    客户端自报 vid 仅作提示，换随机值无法绕开节流。
 *  - 瘦身（C1）：D1 写入合并为 1 条多值 UPSERT、读数合并为 1 条 SELECT —— 由原来 7 条查询降到 2 条。
 *  - fail-soft：任何 KV/D1 异常都返回零值/空看板并记日志，绝不影响页面渲染。
 *  - 响应 no-store，避免浏览器/中间层缓存导致计数停滞。
 */
import { Hono, type Context } from 'hono';
import { ok } from '../../middleware/envelope';
import type { D1b } from '../../core/db';
import { readEdgeOverview, type EdgeOverview } from '../../core/cache/edge-metrics';
import type { ReadEnv } from '../shared';
import { visitorIdOf } from './visitor';
import { ZERO_STATS, isBotUa, isRapidHit, pageScope, recentDays, statDay, type VisitStats } from './core';

type Ctx = Context<ReadEnv>;

const UV_TTL = 172800; // 2 天：跨日自动失效，无需 cron 清理
const LAST_TTL = 3600; // last-hit 仅用于 10s 节流，1 小时 TTL 足够

/** 单条多值 UPSERT：site/page × total/day 四行一次落库（C1：4 写 → 1 写） */
async function bump(db: D1b, scope: string, day: string, siteUv: number, pageUv: number): Promise<void> {
  await db.prepare(
    'INSERT INTO bbs_visit_stat (scope,bucket,pv,uv) VALUES (?,?,1,?),(?,?,1,?),(?,?,1,?),(?,?,1,?) ' +
      'ON CONFLICT(scope,bucket) DO UPDATE SET pv = pv + 1, uv = uv + excluded.uv',
  )
    .bind('site', 'total', siteUv, 'site', day, siteUv, scope, 'total', pageUv, scope, day, pageUv)
    .run();
}

/** 单条 SELECT 读回 6 项（C1：3 读 → 1 读）：按 (scope,bucket) 精确匹配三行 */
async function readStats(db: D1b, scope: string, day: string): Promise<VisitStats> {
  const rows = await db.prepare<{ scope: string; bucket: string; pv: number; uv: number }>(
    'SELECT scope,bucket,pv,uv FROM bbs_visit_stat WHERE (scope = ? AND bucket = ?) OR (scope = ? AND bucket = ?) OR (scope = ? AND bucket = ?)',
  )
    .bind('site', day, 'site', 'total', scope, 'total')
    .all();
  let siteToday: { pv?: number; uv?: number } = {};
  let siteAll: { pv?: number; uv?: number } = {};
  let pageAll: { pv?: number; uv?: number } = {};
  for (const r of rows.results ?? []) {
    // B6：必须按 (scope,bucket) 匹配。此前只看 scope，缺当日行时会把 (site,total)
    // 误当成 siteToday，导致 todayPv 返回累计值。
    if (r.scope === 'site' && r.bucket === day) siteToday = r;
    else if (r.scope === 'site' && r.bucket === 'total') siteAll = r;
    else pageAll = r;
  }
  return {
    todayPv: Math.max(0, Number((siteToday as { pv?: number }).pv) || 0),
    todayUv: Math.max(0, Number((siteToday as { uv?: number }).uv) || 0),
    sitePv: Math.max(0, Number(siteAll.pv) || 0),
    siteUv: Math.max(0, Number(siteAll.uv) || 0),
    pagePv: Math.max(0, Number(pageAll.pv) || 0),
    pageUv: Math.max(0, Number(pageAll.uv) || 0),
  };
}

async function hit(c: Ctx): Promise<Response> {
  c.header('Cache-Control', 'no-store');
  try {
    const day = statDay();
    const scope = pageScope(c.req.query('path') ?? '/');
    /* B3：问号里的 vid 是前端 localStorage 提示值，脚本可每次换随机串，绝不做节流/去重键。
       服务端签发 vid = HMAC(IP(/64) + 会话身份 + 站点盐)，键天然带 IP 维度；
       PV/UV 节流（visit:last）与去重（visit:uv）统一用它，响应回带供前端沿用。 */
    const visitorKey = await visitorIdOf(c);
    const db = c.get('db');
    const nowSec = Math.floor(Date.now() / 1000);

    // A2 防刷①：空/爬虫 UA 不写入计数，但仍读回当前值给前端展示
    const bot = isBotUa(c.req.header('user-agent'));
    let counted = !bot;
    if (counted) {
      const lastHitKey = `visit:last:${day}:${visitorKey}`;
      const last = await c.env.CACHE.get(lastHitKey);
      const lastSec = last ? Number(last) : undefined;
      if (isRapidHit(lastSec, nowSec)) counted = false;
      else await c.env.CACHE.put(lastHitKey, String(nowSec), { expirationTtl: LAST_TTL });
    }

    if (counted) {
      // UV 去重：KV 存当日该 vid 已计过 UV 的 scope 列表；site 恒计一次，page 每页每访客一次。
      const uvKey = `visit:uv:${day}:${visitorKey}`;
      let seen: string[] = [];
      const raw = await c.env.CACHE.get(uvKey);
      if (raw) {
        try {
          const parsed: unknown = JSON.parse(raw);
          if (Array.isArray(parsed)) seen = parsed.filter((x): x is string => typeof x === 'string');
        } catch {
          seen = [];
        }
      }
      const siteUv = seen.includes('site') ? 0 : 1;
      const pageUv = seen.includes(scope) ? 0 : 1;
      if (siteUv || pageUv) {
        await c.env.CACHE.put(uvKey, JSON.stringify([...new Set([...seen, 'site', scope])]), { expirationTtl: UV_TTL });
      }
      await bump(db as D1b, scope, day, siteUv, pageUv);
    }
    const stats = await readStats(db as D1b, scope, day);
    return ok(c, 'ok', { data: { ...stats, vid: visitorKey } });
  } catch (err) {
    console.warn('[stats] hit failed (fail-soft):', err);
    return ok(c, 'ok', { data: ZERO_STATS });
  }
}

/** B4 边缘缓存命中率的 fail-soft 空值（D1 未建 0044 表时看板仍正常出数） */
const EMPTY_EDGE: EdgeOverview = { hit: 0, miss: 0, stale: 0, hitRate: 0, byKind: [] };

/** A1 后台看板：窗口曲线 + 热门页面 TOP10 + B4 边缘命中率（adminGuard 已覆盖 /api/admin/*） */
async function overview(c: Ctx): Promise<Response> {
  c.header('Cache-Control', 'no-store');
  const empty = {
    window: 7, today: { pv: 0, uv: 0 }, total: { pv: 0, uv: 0 }, series: [], topPages: [],
    funnel: { registered: 0, firstThread: 0, firstReply: 0, returned: 0, firstThreadRate: 0, returnRate: 0 },
    edge: EMPTY_EDGE,
  };
  try {
    const rawDays = Number(c.req.query('days'));
    const days = [7, 30].includes(rawDays) ? rawDays : 7;
    const today = statDay();
    const span = recentDays(today, days);
    const db = c.get('db') as D1b;

    const [seriesRows, totalRow, pageRows, funnelRow] = await Promise.all([
      db.prepare<{ bucket: string; pv: number; uv: number }>(
        'SELECT bucket,pv,uv FROM bbs_visit_stat WHERE scope = ? AND bucket >= ? AND bucket <= ? ORDER BY bucket',
      )
        .bind('site', span[0], today)
        .all(),
      db.prepare('SELECT pv,uv FROM bbs_visit_stat WHERE scope = ? AND bucket = ?')
        .bind('site', 'total')
        .first<{ pv: number; uv: number }>(),
      db.prepare<{ scope: string; pv: number; uv: number }>(
        "SELECT scope,pv,uv FROM bbs_visit_stat WHERE scope LIKE 'page:%' AND bucket = ? ORDER BY pv DESC LIMIT 10",
      )
        .bind('total')
        .all(),
      // C4 用户增长漏斗：窗口内注册→首帖→回访，单条标量子查询（沿用 admin/runtime.ts 范式）
      db.prepare<{ registered: number; first_thread: number; first_reply: number; returned: number }>(
        'SELECT (SELECT COUNT(*) FROM bbs_user WHERE create_date >= ?) AS registered, ' +
          '(SELECT COUNT(*) FROM bbs_user u WHERE u.create_date >= ? AND EXISTS (SELECT 1 FROM bbs_thread t WHERE t.uid = u.uid)) AS first_thread, ' +
          '(SELECT COUNT(*) FROM bbs_user u WHERE u.create_date >= ? AND EXISTS (SELECT 1 FROM bbs_post p WHERE p.uid = u.uid AND p.isfirst = 0)) AS first_reply, ' +
          '(SELECT COUNT(*) FROM bbs_user WHERE create_date >= ? AND logins > 1) AS returned',
      )
        .bind(Math.floor(Date.now() / 1000) - days * 86400, Math.floor(Date.now() / 1000) - days * 86400,
          Math.floor(Date.now() / 1000) - days * 86400, Math.floor(Date.now() / 1000) - days * 86400)
        .first<{ registered: number; first_thread: number; first_reply: number; returned: number }>(),
    ]);

    const byDay = new Map((seriesRows.results ?? []).map((r) => [r.bucket, r]));
    const series = span.map((d) => {
      const r = byDay.get(d);
      return { day: d, pv: Number(r?.pv) || 0, uv: Number(r?.uv) || 0 };
    });
    /* B4 边缘命中率独立查询：内部先 flush 当前 isolate 聚合再读。
       单独兜底——0044 未迁移/写失败时不影响 PV 曲线与漏斗（fail-soft 分级）。 */
    let edge: EdgeOverview = EMPTY_EDGE;
    try {
      edge = await readEdgeOverview(db, days);
    } catch (err) {
      console.warn('[stats] edge overview failed (fail-soft):', err);
    }
    return ok(c, 'ok', {
      data: {
        window: days,
        today: series[series.length - 1] ?? { pv: 0, uv: 0 },
        total: { pv: Number(totalRow?.pv) || 0, uv: Number(totalRow?.uv) || 0 },
        series,
        topPages: (pageRows.results ?? []).map((r) => ({ path: r.scope.replace(/^page:/, ''), pv: Number(r.pv) || 0, uv: Number(r.uv) || 0 })),
        funnel: (() => {
          const registered = Number(funnelRow?.registered) || 0;
          const firstThread = Number(funnelRow?.first_thread) || 0;
          const firstReply = Number(funnelRow?.first_reply) || 0;
          const returned = Number(funnelRow?.returned) || 0;
          const rate = (n: number) => (registered > 0 ? Math.round((n / registered) * 1000) / 10 : 0);
          return {
            registered, firstThread, firstReply, returned,
            firstThreadRate: rate(firstThread),
            returnRate: rate(returned),
          };
        })(),
        edge,
      },
    });
  } catch (err) {
    console.warn('[stats] overview failed (fail-soft):', err);
    return ok(c, 'ok', { data: empty });
  }
}

export function statsRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.get('/api/stats/hit', hit);
  app.get('/api/admin/stats/overview', overview);
  return app;
}
