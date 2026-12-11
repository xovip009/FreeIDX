/**
 * 拼音搜索容错（A1）：用户输入全拼/首字母（如 gongju / gj）命中中文候选词（如「工具」）。
 *
 * 设计要点：
 * - 复用静态汉字→拼音表 PINYIN_TABLE（离线生成，运行时零依赖、零网络、零 D1）。
 * - 纯函数：同一 query + 同一候选表必然得到同一结果，便于单测锁死。
 * - 只对「纯 ASCII 字母 query」生效；中文 query 交给编辑距离相似词通道，避免语义串味。
 * - 匹配强度：全拼相等 > 首字母相等 > 全拼前缀；同强度按候选词热度降序，确定性排序。
 * - 表惰性解析一次（Map），Worker 冷启动后复用，不重复 split。
 */

import tableData from './pinyin-table.json';
import type { SimilarCandidate } from '@freeidx/shared';

/** 静态表字符串（JSON 数据文件，不进硬编码中文 AST 扫描；运行时零依赖） */
const PINYIN_TABLE: string = tableData.table;

let cachedMap: Map<string, string> | null = null;

/** 惰性解析静态表为 Map（只解析一次） */
function table(): Map<string, string> {
  if (cachedMap) return cachedMap;
  const m = new Map<string, string>();
  for (const pair of PINYIN_TABLE.split(' ')) {
    const i = pair.indexOf(':');
    if (i > 0) m.set(pair.slice(0, i), pair.slice(i + 1)!);
  }
  cachedMap = m;
  return m;
}

/** 把词转成无声调全拼；非汉字原样保留小写（兼容英文候选词/标签） */
export function pinyinOf(word: string): string {
  const t = table();
  let out = '';
  for (const ch of [...word]) {
    const py = t.get(ch);
    out += py ?? ch.toLowerCase();
  }
  return out;
}

/** 取全拼串每个音节的首字母（即拼音首字母缩写） */
export function initialsOf(word: string): string {
  const t = table();
  let out = '';
  for (const ch of [...word]) {
    const py = t.get(ch);
    out += py ? py[0]! : ch.toLowerCase();
  }
  return out;
}

/** 是否是可做拼音匹配的 query：纯字母，长度 2..16 */
export function isPinyinQuery(query: string): boolean {
  const q = query.trim().toLowerCase();
  return /^[a-z]{2,16}$/.test(q);
}

interface PinyinHit {
  word: string;
  rank: number; // 0 全拼相等 / 1 首字母相等 / 2 全拼前缀
  weight: number;
}

/**
 * 从候选词表挑出与拼音 query 最接近的 limit 个中文词。
 * - 全拼相等、首字母相等、全拼前缀三档，强度依次递减；
 * - 同档按热度降序 → 词面字典序（确定性）；
 * - 排除 query 字面自身与重复词。
 */
export function suggestByPinyin(
  query: string,
  candidates: readonly SimilarCandidate[],
  limit = 5,
): string[] {
  const q = query.trim().toLowerCase();
  if (!isPinyinQuery(q)) return [];
  const seen = new Set<string>();
  const hits: PinyinHit[] = [];
  for (const c of candidates) {
    const word = String(c.word ?? '').trim();
    // 排除 query 字面自身（与编辑距离通道口径一致，避免 similar 回显用户输入）
    if (!word || word.toLowerCase() === q || seen.has(word)) continue;
    const full = pinyinOf(word);
    const abbr = initialsOf(word);
    let rank = -1;
    if (full === q) rank = 0;
    else if (abbr === q) rank = 1;
    else if (full.startsWith(q)) rank = 2;
    if (rank < 0) continue;
    seen.add(word);
    hits.push({ word, rank, weight: Number(c.weight) || 0 });
  }
  hits.sort((a, b) => a.rank - b.rank || b.weight - a.weight || a.word.localeCompare(b.word));
  return hits.slice(0, Math.max(0, limit)).map((x) => x.word);
}
