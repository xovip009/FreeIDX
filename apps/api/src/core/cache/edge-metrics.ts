/**
 * B4 边缘缓存命中率看板：写侧内存聚合 + 批量 UPSERT，读侧按窗口汇总。
 *
 * 为什么内存聚合：边缘缓存 HIT 是「零 D1」路径，若每次命中都写一条 D1，等于把省下的
 * 读取额度原样甚至加倍赔进去（每请求 1 写 > 原先 1 读）。因此命中状态先进 isolate 级
 * Map 聚合，累计到阈值才用**一条多值 UPSERT** 落库（4 列 × N 行 = 1 条语句，D1 每请求
 * 50 条语句预算内可忽略）；读看板时先 flush 当前 isolate 的残留，保证站长当场看到最新值。
 *
 * 多 isolate 部署下各实例各持一份聚合、各自 flush，D1 的 ON CONFLICT 累加天然汇总全网站
 * 数据，无需跨实例协调。fail-soft：落库失败把批次并回内存，下次重试，绝不拖垮缓存主链路。
 */
import type { D1b } from '../db';
import type { Waiter } from './edge';

export type EdgeState = 'HIT' | 'MISS' | 'HIT-STALE';

/** 内存聚合阈值：累计这么多次状态计数才批量落库一次 */
export const EDGE_METRIC_FLUSH_AT = 128;

/** key = `${bucket}|${kind}|${state}`（bucket 为 UTC+8 自然日，与 bbs_visit_stat 同口径） */
let pending = new Map<string, number>();
let pendingTotal = 0;

/** UTC+8 当日键 YYYY-MM-DD（与 modules/stats/core 的 statDay 逐项一致，避免重复 import 形成环） */
export function edgeDayBucket(nowMs: number = Date.now()): string {
  return new Date(nowMs + 8 * 3600_000).toISOString().slice(0, 10);
}

export function edgeMetricKey(bucket: string, kind: string, state: EdgeState): string {
  return `${bucket}|${kind}|${state}`;
}

/**
 * 把请求路径归入有限的几类，控制 kind 基数（D1 主键不因长尾 URL 膨胀）。
 * 分类口径与 edge.ts 的缓存分层一一对应：binary / doc / bootstrap / thread / 通用 api / 壳页。
 */
export function classifyEdgeKind(path: string): string {
  if (path === '/api/bootstrap') return 'bootstrap';
  if (path === '/api/threads' || /^\/api\/threads\/\d+$/.test(path)) return 'thread';
  if (/^\/files\//.test(path) || /^\/api\/attachments\/\d+\/preview$/.test(path)) return 'binary';
  if (/^\/(?:robots\.txt|llms\.txt|sitemap\.xml)$/.test(path)) return 'doc';
  if (path.startsWith('/api/')) return 'api';
  return 'shell';
}

/**
 * 记录一次缓存状态；达到阈值时在 waitUntil 旁路触发批量落库（不让 D1 写拖慢命中响应）。
 * ctx 缺失（单测裸请求）时 fire-and-forget，缓存层照常工作。
 */
export function noteEdge(
  path: string,
  state: EdgeState,
  db: D1b,
  ctx: Waiter | undefined,
): void {
  const key = edgeMetricKey(edgeDayBucket(), classifyEdgeKind(path), state);
  pending.set(key, (pending.get(key) ?? 0) + 1);
  pendingTotal++;
  if (pendingTotal >= EDGE_METRIC_FLUSH_AT) {
    const job = flushEdgeMetrics(db);
    if (ctx?.waitUntil) ctx.waitUntil(job);
    else void job;
  }
}

/**
 * 把内存聚合刷入 D1：一条多值 UPSERT（N 行一次语句），写完清空；
 * 失败则整批并回内存（累加上去，不重复也不丢），下次读看板或再达阈值时重试。
 */
export async function flushEdgeMetrics(db: D1b): Promise<boolean> {
  if (!pending.size) return false;
  const batch = pending;
  pending = new Map();
  pendingTotal = 0;
  const entries = [...batch.entries()];
  const sql =
    'INSERT INTO bbs_edge_metric (bucket,kind,state,cnt) VALUES ' +
    entries.map(() => '(?,?,?,?)').join(',') +
    ' ON CONFLICT(bucket,kind,state) DO UPDATE SET cnt = cnt + excluded.cnt';
  const binds: Array<string | number> = [];
  for (const [key, cnt] of entries) {
    const [bucket = '', kind = 'api', state = 'MISS'] = key.split('|');
    binds.push(bucket, kind, state, cnt);
  }
  try {
    await db.prepare(sql).bind(...binds).run();
    return true;
  } catch (e) {
    for (const [key, cnt] of entries) pending.set(key, (pending.get(key) ?? 0) + cnt);
    pendingTotal += entries.reduce((s, [, c]) => s + c, 0);
    console.warn('[edge-metric] flush failed (fail-soft):', e instanceof Error ? e.message : e);
    return false;
  }
}

/** 测试用：清空 isolate 级聚合（每个用例独立计数，避免阈值串台） */
export function resetEdgeMetrics(): void {
  pending = new Map();
  pendingTotal = 0;
}

/** 测试用：当前待落库的计数总量 */
export function pendingEdgeMetricTotal(): number {
  return pendingTotal;
}

export interface EdgeKindStat {
  kind: string;
  hit: number;
  miss: number;
  stale: number;
  hitRate: number;
}
export interface EdgeOverview {
  hit: number;
  miss: number;
  stale: number;
  hitRate: number;
  byKind: EdgeKindStat[];
}

/** 命中率 = HIT / 全部状态 ×100（保留 1 位小数）；HIT-STALE 单列，不并入命中分子 */
function rateOf(hit: number, miss: number, stale: number): number {
  const total = hit + miss + stale;
  return total > 0 ? Math.round((hit / total) * 1000) / 10 : 0;
}

/**
 * 看板读取：先 flush 当前 isolate 残留（站长当场可见），再按窗口从 D1 聚合。
 * 窗口起点按 UTC+8 自然日回推 days-1 天，与访问统计的 recentDays 同口径。
 */
export async function readEdgeOverview(db: D1b, days: number): Promise<EdgeOverview> {
  await flushEdgeMetrics(db);
  const end = edgeDayBucket();
  const start = edgeDayBucket(Date.now() - (days - 1) * 86400_000);
  const rows = await db.prepare<{ kind: string; state: string; cnt: number }>(
    'SELECT kind,state,SUM(cnt) AS cnt FROM bbs_edge_metric WHERE bucket >= ? AND bucket <= ? GROUP BY kind,state',
  )
    .bind(start, end)
    .all();
  const byKind = new Map<string, { hit: number; miss: number; stale: number }>();
  let hit = 0;
  let miss = 0;
  let stale = 0;
  for (const r of rows.results ?? []) {
    const cnt = Math.max(0, Number(r.cnt) || 0);
    const k = String(r.kind ?? 'api');
    let bucket = byKind.get(k);
    if (!bucket) {
      bucket = { hit: 0, miss: 0, stale: 0 };
      byKind.set(k, bucket);
    }
    if (r.state === 'HIT') { bucket.hit += cnt; hit += cnt; }
    else if (r.state === 'HIT-STALE') { bucket.stale += cnt; stale += cnt; }
    else { bucket.miss += cnt; miss += cnt; }
  }
  return {
    hit, miss, stale, hitRate: rateOf(hit, miss, stale),
    byKind: [...byKind.entries()]
      .map(([kind, b]) => ({ kind, ...b, hitRate: rateOf(b.hit, b.miss, b.stale) }))
      .sort((a, b) => (b.hit + b.miss + b.stale) - (a.hit + a.miss + a.stale)),
  };
}
