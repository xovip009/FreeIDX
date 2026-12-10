/**
 * 搜索无结果相似词候选（A1）：从热搜词计数 + 可读版块标签词云聚合候选词，L2 缓存。
 *
 * 安全：标签只取当前用户可读版块（与 /api/tags 同口径），缓存键含版块集合摘要，
 * 防止不同权限用户串用同一份候选导致私密版块标签词泄露。热搜词为全站公开聚合，无此问题。
 * fail-soft：任一聚合失败返回空候选，搜索主流程不受影响。
 */

import type { D1b } from './db';
import type { Cache } from './cache';
import {
  normalizeHotKeyword,
  SEARCH_HOT_BUCKETS,
  SEARCH_HOT_SCOPE,
  SEARCH_HOT_WINDOW,
} from './search-hot';
import type { SimilarCandidate } from '@freeidx/shared';

/** 候选词上限（词表过大反而稀释相似词质量，且增加纯函数扫描量） */
export const SIMILAR_CANDIDATE_MAX = 200;
/** 标签词扫描上限（与 /api/tags 同源，控制单次 rows_read） */
export const SIMILAR_TAG_SCAN_MAX = 1000;
/** 候选缓存 TTL（秒） */
export const SIMILAR_TTL = 600;
/** 最终建议条数 */
export const SIMILAR_RESULT_LIMIT = 5;

/** 版块集合 → 稳定摘要（整数排序拼接，避免顺序差异造成缓存键漂移） */
export function readableKey(readable: readonly number[]): string {
  return [...readable].map(Number).filter((n) => Number.isFinite(n) && n > 0).sort((a, b) => a - b).join(',');
}

/**
 * 加载相似词候选。热搜词与标签词云各自独立缓存：
 * - 热搜键全站共用；
 * - 标签键带 readable 摘要，权限隔离。
 */
export async function loadSimilarCandidates(
  db: D1b,
  cache: Cache,
  readable: readonly number[],
  nowSec: number,
): Promise<SimilarCandidate[]> {
  const [hot, tags] = await Promise.all([
    loadHotCandidates(db, cache, nowSec),
    loadTagCandidates(db, cache, readable),
  ]);
  return [...hot, ...tags];
}

async function loadHotCandidates(db: D1b, cache: Cache, nowSec: number): Promise<SimilarCandidate[]> {
  const key = 'search:similar-hot';
  const hit = await cache.get<SimilarCandidate[]>(key);
  if (hit !== null) return hit;
  try {
    const bucketNow = Math.floor(nowSec / SEARCH_HOT_WINDOW);
    const bucketFrom = bucketNow - SEARCH_HOT_BUCKETS + 1;
    const rows = await db
      .prepare<{ subject: string; cnt: number }>(
        `SELECT subject, SUM(cnt) AS cnt FROM bbs_rate_counter
         WHERE scope = ? AND bucket >= ? AND bucket <= ?
         GROUP BY subject ORDER BY cnt DESC, subject ASC LIMIT ?`,
      )
      .bind(SEARCH_HOT_SCOPE, bucketFrom, bucketNow, SIMILAR_CANDIDATE_MAX)
      .all();
    const list = rows.results
      .map((r) => ({ word: String(r.subject), weight: Number(r.cnt) }))
      .filter((x) => normalizeHotKeyword(x.word) === x.word);
    await cache.set(key, list, SIMILAR_TTL);
    return list;
  } catch (e) {
    console.warn('[search-similar] hot candidates failed, fail-open:', e instanceof Error ? e.message : e);
    return [];
  }
}

async function loadTagCandidates(db: D1b, cache: Cache, readable: readonly number[]): Promise<SimilarCandidate[]> {
  const fids = [...readable].map(Number).filter((n) => Number.isFinite(n) && n > 0);
  if (!fids.length) return [];
  const key = `search:similar-tags:${readableKey(fids)}`;
  const hit = await cache.get<SimilarCandidate[]>(key);
  if (hit !== null) return hit;
  try {
    const rows = await db
      .prepare<{ tags: string | null }>(
        `SELECT tags FROM bbs_thread WHERE ok = 1 AND fid IN (${fids.map(() => '?').join(',')}) LIMIT ?`,
      )
      .bind(...fids, SIMILAR_TAG_SCAN_MAX)
      .all();
    const counts = new Map<string, number>();
    for (const row of rows.results) {
      const names = new Set(
        String(row.tags ?? '')
          .split(',')
          .map((x) => x.trim().slice(0, 12))
          .filter((x) => normalizeHotKeyword(x) === x),
      );
      for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    const list = [...counts.entries()]
      .map(([word, weight]) => ({ word, weight }))
      .sort((a, b) => b.weight - a.weight || a.word.localeCompare(b.word))
      .slice(0, SIMILAR_CANDIDATE_MAX);
    await cache.set(key, list, SIMILAR_TTL);
    return list;
  } catch (e) {
    console.warn('[search-similar] tag candidates failed, fail-open:', e instanceof Error ? e.message : e);
    return [];
  }
}
