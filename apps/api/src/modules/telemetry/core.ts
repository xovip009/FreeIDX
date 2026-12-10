/** B2 前端遥测纯函数：类型白名单、指标范围校验、分钟桶，集中便于单测。 */

/** 上报类型白名单：错误与四项核心网页指标（含 INP，2026 取代 FID） */
export const METRIC_KINDS = ['js_error', 'promise_error', 'lcp', 'cls', 'fcp', 'inp'] as const;
export type MetricKind = (typeof METRIC_KINDS)[number];

export function isMetricKind(v: unknown): v is MetricKind {
  return typeof v === 'string' && (METRIC_KINDS as readonly string[]).includes(v);
}

/** 分钟桶（Unix 秒 ÷ 60），同一分钟内同类型指标合并为一行 UPSERT */
export function minuteBucket(nowMs: number = Date.now()): number {
  return Math.floor(nowMs / 60_000);
}

/** CLS 是无量纲分数（0..10 放大 100 倍存毫秒列），LCP/FCP 为毫秒（上限 60s） */
export function normalizeValue(kind: MetricKind, raw: unknown): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return -1;
  if (kind === 'cls') return Math.min(1000, Math.round(n * 100));
  return Math.min(60_000, Math.round(n));
}

/** 单 vid 冷却窗口：60 秒内最多一批上报，防同源脚本刷写 D1 */
export const TELEMETRY_COOLDOWN_SEC = 60;
