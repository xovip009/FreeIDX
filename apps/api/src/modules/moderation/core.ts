/**
 * B3 内容治理纯逻辑（无 I/O，单测友好）：敏感词匹配、举报理由归一、屏蔽列表过滤。
 * 敏感词来自 bbs_kv 的 `mod_words`（JSON 字符串数组，后台「内容治理」页维护），
 * 空/缺失 = 不过滤。逐条 includes 匹配，命中返回该词供提示；不区分大小写（拉丁词）。
 */

/** 从 bbs_kv 的 v 值解析敏感词数组（容错：非法 JSON / 非数组 / 非字符串项一律忽略） */
export function parseModWords(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim());
  } catch {
    return [];
  }
}

/** 返回命中到的第一个敏感词（原文），未命中返回 null */
export function firstBadWord(text: string, words: string[]): string | null {
  if (!words.length) return null;
  const lower = text.toLowerCase();
  for (const w of words) {
    if (w && lower.includes(w.toLowerCase())) return w;
  }
  return null;
}

/** 举报理由归一：去空白、截断 200 字，空则返回默认标签 */
export function normalizeReason(raw: string | undefined, fallback = 'Other'): string {
  const s = String(raw ?? '').trim().replace(/\s+/g, ' ');
  return s ? [...s].slice(0, 200).join('') : fallback;
}

/** 按屏蔽 uid 集合过滤行（前台隐藏自己屏蔽的用户内容） */
export function filterBlocked<T extends { uid: number }>(rows: T[], blockedUids: ReadonlySet<number>): T[] {
  if (!blockedUids.size) return rows;
  return rows.filter((r) => !blockedUids.has(Number(r.uid)));
}
