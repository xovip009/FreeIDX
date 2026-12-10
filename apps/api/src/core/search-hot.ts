/**
 * 热搜词（B2）：复用 bbs_rate_counter 的小时桶原子自增，零迁移、零 KV 写额度占用。
 *
 * 设计要点：
 * - 每次有效搜索调 atomicIncr('search_kw', kw, 3600)，小时桶；scope 已注册 RATE_SCOPE_WINDOWS，
 *   cron 每小时 GC 按各自 3600 窗口保留 2 桶（当前+上一小时），不会无界增长。
 * - 读侧聚合最近 24 桶（近 24 小时）SUM(cnt) 倒序 TOP N；结果挂 L2 缓存 600s，
 *   避免每次打开搜索页都做一次 GROUP BY 全桶扫描。
 * - 关键词先经 normalizeHotKeyword 归一化：trim、截长、过滤空白/过短/纯符号，
 *   防止脏词刷榜与超长 subject 撑大表。
 */

import type { D1b } from './db';
import type { Cache } from './cache';

/** 热搜词 scope（小时桶，GC 窗口 3600） */
export const SEARCH_HOT_SCOPE = 'search_kw';
/** 热搜词桶窗口：1 小时 */
export const SEARCH_HOT_WINDOW = 3600;
/** 统计窗口：近 24 桶 = 24 小时 */
export const SEARCH_HOT_BUCKETS = 24;
/** 榜单条数上限 */
export const SEARCH_HOT_LIMIT = 10;
/** 参与榜单的最小关键词长度（码点；短词无区分度且易刷榜） */
export const SEARCH_HOT_MIN_LEN = 2;
/** 单条关键词最长（码点） */
export const SEARCH_HOT_MAX_LEN = 32;
/** 榜单缓存 TTL（秒） */
export const SEARCH_HOT_TTL = 600;

/**
 * 归一化热搜关键词。返回空串表示该词不参与热搜统计。
 * 只保留有实际字符内容、长度在 [MIN, MAX] 的词；首尾空白去除。
 */
export function normalizeHotKeyword(q: string): string {
  const kw = q.trim().slice(0, SEARCH_HOT_MAX_LEN * 4); // 先粗截防超长输入，码点截断在下面
  const chars = [...kw].slice(0, SEARCH_HOT_MAX_LEN);
  const joined = chars.join('').trim();
  if ([...joined].length < SEARCH_HOT_MIN_LEN) return '';
  // 纯空白/纯标点不作为热搜词（标点无信息量，且易被刷榜）
  if (!/[\p{L}\p{N}]/u.test(joined)) return '';
  return joined;
}

/**
 * 记录一次有效搜索（fail-soft：计数失败不影响搜索结果）。
 * 桶号由传入的 nowSec 计算，与 loadHotKeywords 的读侧严格同口径（也便于测试注入时间）。
 * SQL 形状与 rate-limit 的 atomicIncr 一致，共用同一套表与 GC 规则。
 */
export async function recordSearchKeyword(db: D1b, q: string, nowSec: number): Promise<void> {
  const kw = normalizeHotKeyword(q);
  if (!kw) return;
  const bucket = Math.floor(nowSec / SEARCH_HOT_WINDOW);
  try {
    await db
      .prepare(
        `INSERT INTO bbs_rate_counter (bucket, scope, subject, cnt) VALUES (?, ?, ?, 1)
         ON CONFLICT(bucket, scope, subject) DO UPDATE SET cnt = cnt + 1 RETURNING cnt`,
      )
      .bind(bucket, SEARCH_HOT_SCOPE, kw)
      .first<{ cnt: number }>();
  } catch (e) {
    console.warn('[search-hot] counter failed, fail-open:', e instanceof Error ? e.message : e);
  }
}

export interface HotKeyword {
  keyword: string;
  count: number;
}

/**
 * 读近 24 小时热搜 TOP N（带 L2 缓存）。
 * 缓存键固定——榜单是聚合视图，600s 陈旧窗口可接受；记录侧只写 rate_counter，不失效该键。
 */
export async function loadHotKeywords(db: D1b, cache: Cache, nowSec: number): Promise<HotKeyword[]> {
  const key = 'search:hot';
  const hit = await cache.get<HotKeyword[]>(key);
  if (hit !== null) return hit;
  const bucketNow = Math.floor(nowSec / SEARCH_HOT_WINDOW);
  const bucketFrom = bucketNow - SEARCH_HOT_BUCKETS + 1;
  const rows = await db
    .prepare<{ subject: string; cnt: number }>(
      `SELECT subject, SUM(cnt) AS cnt FROM bbs_rate_counter
       WHERE scope = ? AND bucket >= ? AND bucket <= ?
       GROUP BY subject ORDER BY cnt DESC, subject ASC LIMIT ?`,
    )
    .bind(SEARCH_HOT_SCOPE, bucketFrom, bucketNow, SEARCH_HOT_LIMIT)
    .all();
  const list = rows.results
    .map((r) => ({ keyword: String(r.subject), count: Number(r.cnt) }))
    .filter((x) => normalizeHotKeyword(x.keyword) === x.keyword); // 双保险：历史脏 subject 不出榜
  await cache.set(key, list, SEARCH_HOT_TTL);
  return list;
}
