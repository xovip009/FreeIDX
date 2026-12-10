/**
 * 搜索无结果相似词（A1）：纯函数，按编辑距离从候选词表里找最接近的若干词。
 *
 * 设计要点：
 * - 码点级 Levenshtein（中文一字=一码点，英文按字母），阈值随词长放宽，短词从严防乱推。
 * - 纯函数、零依赖、零运行时推断：同一 query + 同一候选表必然得到同一结果，便于单测锁死。
 * - 候选由调用方（API）从标签词云 + 热搜词聚合后传入，本模块不碰 D1 / 缓存。
 */

/** 编辑距离允许的最大偏差（按 query 码点长） */
export function similarityMaxDistance(len: number): number {
  if (len < 2) return 0;
  if (len <= 3) return 1;
  if (len <= 6) return 2;
  return 3;
}

/** 码点级 Levenshtein 距离 */
export function levenshtein(a: string, b: string): number {
  const x = [...a];
  const y = [...b];
  if (x.length === 0) return y.length;
  if (y.length === 0) return x.length;
  let prev: number[] = Array.from({ length: y.length + 1 }, (_, i) => i);
  for (let i = 1; i <= x.length; i++) {
    const cur: number[] = [i];
    for (let j = 1; j <= y.length; j++) {
      cur[j] = Math.min(
        prev[j]! + 1,
        cur[j - 1]! + 1,
        prev[j - 1]! + (x[i - 1] === y[j - 1] ? 0 : 1),
      );
    }
    prev = cur;
  }
  return prev[y.length]!;
}

/** 候选词（word=词面，weight=词频/热度，越大越优先） */
export interface SimilarCandidate {
  word: string;
  weight: number;
}

/**
 * 从候选词表挑出与 query 最接近的 limit 个词。
 * - 排除 query 本身与重复词；
 * - 距离须 <= 阈值，且长度差不超过阈值（防长词被短 query 误匹配）；
 * - 排序：距离升序 → 词频降序 → 词面字典序（确定性）。
 */
export function suggestSimilarWords(
  query: string,
  candidates: readonly SimilarCandidate[],
  limit = 5,
): string[] {
  const q = [...query.trim()].slice(0, 32).join('');
  const qLen = [...q].length;
  if (qLen < 2) return [];
  const maxD = similarityMaxDistance(qLen);
  const seen = new Set<string>();
  const scored: { word: string; d: number; weight: number }[] = [];
  for (const c of candidates) {
    const word = String(c.word ?? '').trim();
    const wLen = [...word].length;
    if (!word || word === q || seen.has(word) || wLen < 2) continue;
    if (Math.abs(wLen - qLen) > maxD) continue;
    const d = levenshtein(q, word);
    if (d === 0 || d > maxD) continue;
    seen.add(word);
    scored.push({ word, d, weight: Number(c.weight) || 0 });
  }
  scored.sort((a, b) => a.d - b.d || b.weight - a.weight || a.word.localeCompare(b.word));
  return scored.slice(0, Math.max(0, limit)).map((x) => x.word);
}
