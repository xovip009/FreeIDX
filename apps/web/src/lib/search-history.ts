/**
 * 搜索历史（C1）：本地 localStorage 保存最近 N 条关键词，零后端依赖、零隐私外传。
 * 只存非空、去重的查询词；容量封顶 12，防止 localStorage 无界增长。
 */
const KEY = 'fi_search_history';
const MAX = 12;
/** 单条关键词保存上限：超出部分截断（C3），调用方须给出可见提示 */
export const SEARCH_HISTORY_MAX_LEN = 120;

export function readSearchHistory(): string[] {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return [];
    const v: unknown = JSON.parse(raw);
    if (!Array.isArray(v)) return [];
    return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).slice(0, MAX);
  } catch {
    return [];
  }
}

/** 把关键词提到历史最前，去重并封顶；返回新列表 */
export function pushSearchHistory(kw: string): string[] {
  const v = kw.trim().slice(0, SEARCH_HISTORY_MAX_LEN);
  if (!v) return readSearchHistory();
  const next = [v, ...readSearchHistory().filter((x) => x !== v)].slice(0, MAX);
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    /* 隐私模式/配额满：静默忽略，不影响搜索 */
  }
  return next;
}

export function clearSearchHistory(): string[] {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* noop */
  }
  return [];
}
