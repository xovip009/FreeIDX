/**
 * C3 后端错误率告警：后台只读聚合。
 *  GET /api/admin/error-overview?days=7 → 按类别汇总 + 按分钟曲线（adminGuard 覆盖 /api/admin/*）
 * 数据源：bbs_backend_error（envelope.handleError 用 waitUntil 写入）。
 */
import { Hono, type Context } from 'hono';
import { ok } from '../../middleware/envelope';
import type { ReadEnv } from '../shared';
import { intParam } from '../shared';
import { ERROR_KINDS, type ErrorKind } from '../../core/error-metrics';

type Ctx = Context<ReadEnv>;

interface ErrorRow {
  kind?: string;
  bucket?: number;
  path?: string;
  cnt?: number;
}

/** 后台聚合：近 N 天按类别汇总 + 分钟曲线（错误总数） */
async function overview(c: Ctx): Promise<Response> {
  const days = Math.min(30, Math.max(1, intParam(c.req.query('days'), 7)));
  const since = Math.floor((Date.now() - days * 86_400_000) / 60_000);
  /* B2：聚合下推到 D1，避免把 30 天逐桶逐路径明细全量拉进 Worker 内存。
     三个小结果集各一次查询；任一查询失败按空集处理，保持看板 fail-soft。 */
  const db = c.get('db');
  const aggregate = async (sql: string): Promise<ErrorRow[]> => {
    try {
      const r = await db.prepare<ErrorRow>(sql).bind(since).all();
      return r.results ?? [];
    } catch {
      return [];
    }
  };
  const [totalRows, bucketRows, pathRows] = await Promise.all([
    aggregate('SELECT kind, SUM(cnt) AS cnt FROM bbs_backend_error WHERE bucket >= ? GROUP BY kind'),
    aggregate('SELECT bucket, SUM(cnt) AS cnt FROM bbs_backend_error WHERE bucket >= ? GROUP BY bucket ORDER BY bucket ASC'),
    aggregate('SELECT path, SUM(cnt) AS cnt FROM bbs_backend_error WHERE bucket >= ? GROUP BY path ORDER BY cnt DESC LIMIT 10'),
  ]);
  const totals = Object.fromEntries(ERROR_KINDS.map((k) => [k, 0])) as Record<ErrorKind, number>;
  for (const row of totalRows) {
    const kind = String(row.kind ?? '') as ErrorKind;
    if (kind in totals) totals[kind] += Number(row.cnt ?? 0);
  }
  const series = bucketRows
    .map((row) => ({ bucket: Number(row.bucket ?? 0), errors: Number(row.cnt ?? 0) }))
    .sort((a, b) => a.bucket - b.bucket);
  const topPaths = pathRows
    .map((row) => ({ path: String(row.path ?? '') || '(unknown)', count: Number(row.cnt ?? 0) }))
    .sort((a, b) => b.count - a.count)
    .slice(0, 10);
  return ok(c, 'ok', { data: { days, totals, series, topPaths } });
}

export function errorMetricsRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.get('/api/admin/error-overview', overview);
  return app;
}
