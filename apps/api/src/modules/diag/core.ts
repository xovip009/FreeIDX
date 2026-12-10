/**
 * 前端 UI 自检诊断的纯函数（零迁移：记录全部存 KV）。
 * 用途：定位「页面能滚动但按钮点不动」这类主线程被占满的问题——
 * Service Worker 在独立线程检测到页面心跳超时后上报，主线程内的面包屑随心跳提前送达。
 */

/** 上报类型白名单：冻结守望 / 长任务 / 资源版本疑似陈旧 / 编辑器被反复重建 */
export const DIAG_KINDS = ['ui_freeze', 'long_task', 'stale_asset', 'composer_rebuild'] as const;
export type DiagKind = (typeof DIAG_KINDS)[number];

export function isDiagKind(v: unknown): v is DiagKind {
  return typeof v === 'string' && (DIAG_KINDS as readonly string[]).includes(v);
}

/** 同一服务端签发 vid（内含 IP(/64)+会话）30 秒内只收一条，防脚本换随机 vid 刷 KV */
export const DIAG_COOLDOWN_SEC = 30;
/** 诊断记录保留 14 天，够跨版本回溯又不会长期占用 KV */
export const DIAG_TTL_SEC = 14 * 24 * 3600;
/** 每个 vid（服务端签发，已含 IP 维度）最多保留 50 条事件、全局最多跟踪 100 个 vid */
export const DIAG_MAX_EVENTS = 50;
export const DIAG_MAX_VIDS = 100;
/** 全局每日事件对象预算：与 DIAG_TTL_SEC 配合，同时存活上限 ≈ 14×本值；防随机 vid 无限建 KV key */
export const DIAG_MAX_OBJECTS_PER_DAY = 500;
/** 全局对象预算键（按 UTC+8 日分桶） */
export const diagObjectsKey = (day: string): string => `diag:obj:${day}`;
/** detail 限长（字符），避免异常页面把整段 HTML 塞进上报 */
export const DIAG_MAX_DETAIL = 1500;

/** 冻结时长上限 180s；非法/负数归零 */
export function clampDuration(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.min(180_000, Math.round(n)) : 0;
}

/** 去掉控制字符（保留换行/制表）并限长，防止 KV 里存入不可读字节 */
export function sanitizeDetail(raw: unknown, max: number = DIAG_MAX_DETAIL): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, max);
}

export interface DiagEvent {
  /** kind */
  k: DiagKind;
  /** durationMs */
  d: number;
  /** timestamp ms */
  t: number;
  /** sanitized detail（JSON 字符串） */
  x: string;
}

export interface DiagIndexItem {
  key: string;
  t: number;
  k: DiagKind;
  d: number;
}

export const DIAG_VIDS_KEY = 'diag:vids';
export const diagIndexKey = (vid: string): string => `diag:ix:${vid}`;
export const diagCooldownKey = (id: string): string => `diag:cd:${id}`;
export const diagEventKey = (vid: string, ts: number, nonce: string): string => `diag:ev:${vid}:${ts}:${nonce}`;

/** 容错解析 KV 里的 JSON 数组，坏数据一律当空，不让诊断链路抛错 */
export function parseList<T>(raw: string | null): T[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? (v as T[]) : [];
  } catch {
    return [];
  }
}

/** 追加索引项并裁剪到最近 N 条（保持时间升序，便于 slice(-limit)） */
export function appendIndex(raw: string | null, item: DiagIndexItem, max: number = DIAG_MAX_EVENTS): DiagIndexItem[] {
  const list = parseList<DiagIndexItem>(raw).filter((x) => x && typeof x.key === 'string');
  list.push(item);
  return list.length > max ? list.slice(list.length - max) : list;
}

/** vid 索引去重并裁剪到最近 N 个 */
export function appendVid(raw: string | null, vid: string, max: number = DIAG_MAX_VIDS): string[] {
  const list = parseList<string>(raw).filter((x): x is string => typeof x === 'string' && x !== vid);
  list.push(vid);
  return list.length > max ? list.slice(list.length - max) : list;
}
