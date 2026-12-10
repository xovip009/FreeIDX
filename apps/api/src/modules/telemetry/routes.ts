/**
 * B2 前端遥测：公开批量上报（免登录）+ 后台聚合看板。
 *  POST /api/telemetry         body { vid, items:[{kind, value}] }，vid 60s 冷却，超限丢弃
 *  GET  /api/admin/telemetry   ?days=7  → 按类型汇总 + 按分钟曲线 + TOP 错误页
 * 所有写路径 fail-soft：遥测失败绝不影响用户操作；读路径 adminGuard 保护。
 */
import { Hono, type Context } from 'hono';
import { ok } from '../../middleware/envelope';
import { visitorIdOf } from '../stats/visitor';
import { isMetricKind, minuteBucket, normalizeValue, TELEMETRY_COOLDOWN_SEC } from './core';
import type { ReadEnv } from '../shared';
import { intParam } from '../shared';

type Ctx = Context<ReadEnv>;
const COOLDOWN_KEY = (vid: string) => `tele:cooldown:${vid}`;

/** 公开上报：vid 冷却 + 类型白名单 + 单批最多 20 条；写入按分钟桶多值 UPSERT */
async function report(c: Ctx): Promise<Response> {
  c.header('Cache-Control', 'no-store');
  const db = c.get('db');
  try {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return ok(c, 'ok', { data: { accepted: 0 } });
    }
    /* B3：body.vid 是前端 localStorage 提示值，脚本可任意伪造，绝不当节流键。
       服务端签发的 vid 已含 IP（/64）+ 会话身份，冷却键天然带 IP 维度；
       响应回带归一化 vid，前端可直接沿用（当前前端忽略该字段，保持兼容）。 */
    const vid = await visitorIdOf(c);
    const last = Number((await c.env.CACHE.get(COOLDOWN_KEY(vid))) ?? 0);
    const elapsed = Date.now() - last;
    if (last && elapsed < TELEMETRY_COOLDOWN_SEC * 1000) {
      /* 告诉前端还要等多久再重试，供其调度下一次 flush（前端当前按 30s 周期重试，仍兼容） */
      return ok(c, 'ok', { data: { accepted: 0, vid, retryAfterMs: TELEMETRY_COOLDOWN_SEC * 1000 - elapsed } });
    }
    await c.env.CACHE.put(COOLDOWN_KEY(vid), String(Date.now()), { expirationTtl: TELEMETRY_COOLDOWN_SEC * 2 });
    const items = Array.isArray(body.items) ? body.items.slice(0, 20) : [];
    const bucket = minuteBucket();
    const agg = new Map<string, { cnt: number; sum: number }>();
    for (const raw of items) {
      if (!raw || typeof raw !== 'object') continue;
      const it = raw as Record<string, unknown>;
      if (!isMetricKind(it.kind)) continue;
      const value = normalizeValue(it.kind, it.value);
      if (value < 0) continue;
      const cur = agg.get(it.kind) ?? { cnt: 0, sum: 0 };
      cur.cnt += 1;
      cur.sum += value;
      agg.set(it.kind, cur);
    }
    if (agg.size > 0) {
      await db.batch(
        [...agg.entries()].map(([kind, v]) =>
          db
            .prepare(
              `INSERT INTO bbs_client_metric (bucket, kind, cnt, sum_ms) VALUES (?, ?, ?, ?)
               ON CONFLICT(bucket, kind) DO UPDATE SET cnt = cnt + excluded.cnt, sum_ms = sum_ms + excluded.sum_ms`,
            )
            .bind(bucket, kind, v.cnt, v.sum),
        ),
      );
    }
    return ok(c, 'ok', { data: { accepted: agg.size, vid } });
  } catch {
    return ok(c, 'ok', { data: { accepted: 0 } });
  }
}

interface MetricRow {
  kind?: string;
  bucket?: number;
  cnt?: number;
  sum_ms?: number;
}

/** 后台聚合：近 N 天按类型汇总（均值）+ 分钟曲线（错误类）；聚合下推 D1，均值直接 sum/count（D2） */
async function overview(c: Ctx): Promise<Response> {
  const db = c.get('db');
  const days = Math.min(30, Math.max(1, intParam(c.req.query('days'), 7)));
  const since = minuteBucket(Date.now() - days * 86_400_000);
  const aggregate = async (sql: string): Promise<MetricRow[]> => {
    try {
      const r = await db.prepare<MetricRow>(sql).bind(since).all();
      return r.results ?? [];
    } catch {
      return [];
    }
  };
  const [kindRows, seriesRows] = await Promise.all([
    aggregate('SELECT kind, SUM(cnt) AS cnt, SUM(sum_ms) AS sum_ms FROM bbs_client_metric WHERE bucket >= ? GROUP BY kind'),
    aggregate(
      "SELECT bucket, SUM(cnt) AS cnt FROM bbs_client_metric WHERE bucket >= ? AND kind IN ('js_error','promise_error') GROUP BY bucket ORDER BY bucket ASC",
    ),
  ]);
  const totals: Record<string, { count: number; avg: number }> = {};
  for (const row of kindRows) {
    const kind = String(row.kind ?? '');
    const count = Number(row.cnt ?? 0);
    const sum = Number(row.sum_ms ?? 0);
    totals[kind] = { count, avg: count > 0 ? Math.round(sum / count) : 0 };
  }
  const series = seriesRows
    .map((row) => ({ bucket: Number(row.bucket ?? 0), errors: Number(row.cnt ?? 0) }))
    .sort((a, b) => a.bucket - b.bucket);
  return ok(c, 'ok', { data: { days, totals, series } });
}

export function telemetryRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.post('/api/telemetry', report);
  app.get('/api/admin/telemetry', overview);
  return app;
}
