/**
 * 搜索 FTS5 接入规划（A1）：纯函数，决定关键词能否走 FTS5 trigram 索引及如何构造 MATCH 表达式。
 *
 * 背景：迁移 0045 已建 ft_thread/ft_post 两张 external-content FTS5 虚表（tokenize=trigram）
 * 及 AFTER INSERT/UPDATE/DELETE 触发器，写帖/编辑自动同步索引、存量已回填。查询层此前仍用
 * LIKE '%kw%' 全表扫描，本模块让查询层在条件允许时改走 MATCH + bm25，短词回退 LIKE。
 *
 * trigram 硬约束（实测 D1）：token 至少 3 个字符（中文按码点计），少于 3 的查询返回空集。
 * 因此任一关键词 <3 码点时必须整体回退 LIKE，否则用户搜「开源」会 0 结果——是致命回归。
 * MATCH 里的双引号需翻倍转义（FTS5 字符串字面量规则），反斜杠也转义防注入。
 */

/** FTS5 trigram 最小 token 长度（码点数，中文一字=一码点） */
export const TRIGRAM_MIN = 3;

/** 关键词最大参与数（与现有 LIKE 多词 AND 上限一致） */
export const SEARCH_TERM_MAX = 4;

/** 规划结果：usable=true 时走 MATCH，否则调用方回退 LIKE */
export interface FtsPlan {
  usable: boolean;
  /** FTS5 MATCH 表达式（已转义、词间 AND）；usable=false 时为空串 */
  matchExpr: string;
  /** 参与 MATCH 的词（原样，供日志/测试断言） */
  terms: string[];
  /** 因短词被拒绝（供测试与诊断） */
  reason?: 'short-term' | 'empty';
}

/** 拆词：空白分隔，保留原样（不做小写化——trigram 不区分大小写，交给引擎） */
export function searchTerms(q: string): string[] {
  return q.split(/\s+/).filter(Boolean).slice(0, SEARCH_TERM_MAX);
}

/** FTS5 字符串字面量转义：内部双引号翻倍。trigram 查询不需要 * 通配，原样短语即可。 */
export function escapeFtsLiteral(s: string): string {
  return `"${s.replace(/"/g, '""')}"`;
}

/**
 * 规划搜索查询。
 * - 空关键词 → 回退（empty）
 * - 任一关键词码点数 <3 → 回退 LIKE（short-term）
 * - 其余 → MATCH 表达式 = 每个词转义后 AND 连接
 *
 * column 可选：给每个词加 FTS5 列限定（如 `subject : "xxx"`），使命中口径与 LIKE 回退
 * （range=thread 仅 subject）一致；ft_thread 索引 subject/tags/summary，不限定会多命中标签/摘要。
 */
export function planFtsSearch(q: string, column?: string): FtsPlan {
  const terms = searchTerms(q);
  if (!terms.length) return { usable: false, matchExpr: '', terms, reason: 'empty' };
  if (terms.some((t) => [...t].length < TRIGRAM_MIN)) {
    return { usable: false, matchExpr: '', terms, reason: 'short-term' };
  }
  const prefix = column && /^[a-z_][a-z0-9_]*$/.test(column) ? `${column} : ` : '';
  return { usable: true, matchExpr: terms.map((t) => `${prefix}${escapeFtsLiteral(t)}`).join(' AND '), terms };
}
