/** A1 FTS5 搜索规划：纯函数单测（trigram 最小长度、列限定、转义、回退判定） */
import { describe, it, expect } from 'vitest';
import { planFtsSearch, escapeFtsLiteral, searchTerms, TRIGRAM_MIN, SEARCH_TERM_MAX } from '../src/core/search-fts';

describe('searchTerms', () => {
  it('空白拆词并截断到上限', () => {
    expect(searchTerms('  桌面  整理  神器  Rust  GPUI  A  B')).toHaveLength(SEARCH_TERM_MAX);
    expect(searchTerms('  a   b ')).toEqual(['a', 'b']);
    expect(searchTerms('   ')).toEqual([]);
  });
});

describe('escapeFtsLiteral', () => {
  it('双引号翻倍（FTS5 字符串字面量规则）', () => {
    expect(escapeFtsLiteral('a"b')).toBe('"a""b"');
    expect(escapeFtsLiteral('开源替代')).toBe('"开源替代"');
  });
});

describe('planFtsSearch', () => {
  it('空关键词回退 LIKE', () => {
    const p = planFtsSearch('   ');
    expect(p.usable).toBe(false);
    expect(p.reason).toBe('empty');
    expect(p.matchExpr).toBe('');
  });

  it('1-2 码点短词回退 LIKE（trigram 硬约束，防「开源」0 结果回归）', () => {
    expect(TRIGRAM_MIN).toBe(3);
    for (const q of ['开', '开源', 'A', 'ab', '开源 A', '开源 桌面整理']) {
      const p = planFtsSearch(q);
      expect(p.usable, q).toBe(false);
      expect(p.reason).toBe('short-term');
    }
  });

  it('≥3 码点词走 MATCH，多词 AND 连接', () => {
    const p = planFtsSearch('开源替代 文件管理器');
    expect(p.usable).toBe(true);
    expect(p.matchExpr).toBe('"开源替代" AND "文件管理器"');
  });

  it('列限定时每词前缀 subject :（与 LIKE 标题口径一致）', () => {
    const p = planFtsSearch('桌面整理 开源替代', 'subject');
    expect(p.matchExpr).toBe('subject : "桌面整理" AND subject : "开源替代"');
  });

  it('非法列名不得注入（正则白名单）', () => {
    const p = planFtsSearch('桌面整理', 'subject); DROP TABLE x;--');
    expect(p.matchExpr).toBe('"桌面整理"');
  });

  it('保留最多 4 个词，其余忽略', () => {
    const p = planFtsSearch('aaaa bbbb cccc dddd eeee');
    expect(p.matchExpr).toBe('"aaaa" AND "bbbb" AND "cccc" AND "dddd"');
  });

  it('含双引号的 3 字以上词正确转义', () => {
    const p = planFtsSearch('a"bc');
    expect(p.matchExpr).toBe('"a""bc"');
  });
});
