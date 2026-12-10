/** A1 搜索无结果相似词：编辑距离纯函数 + 排序确定性 + 候选缓存隔离 */
import { describe, it, expect } from 'vitest';
import { levenshtein, similarityMaxDistance, suggestSimilarWords, type SimilarCandidate } from '@freeidx/shared';
import { readableKey, SIMILAR_CANDIDATE_MAX, SIMILAR_TAG_SCAN_MAX } from '../src/core/search-similar';

describe('A1 编辑距离纯函数', () => {
  it('相同/空串边界', () => {
    expect(levenshtein('', '')).toBe(0);
    expect(levenshtein('', 'abc')).toBe(3);
    expect(levenshtein('abc', '')).toBe(3);
    expect(levenshtein('桌面整理', '桌面整理')).toBe(0);
  });

  it('中文单字替换/插入/删除各计 1', () => {
    expect(levenshtein('开源替代', '开源替带')).toBe(1); // 替换
    expect(levenshtein('桌面整理', '桌面整里')).toBe(1);
    expect(levenshtein('abc', 'ab')).toBe(1); // 删除
    expect(levenshtein('ab', 'abc')).toBe(1); // 插入
    expect(levenshtein('开源', '开源软件')).toBe(2);
  });

  it('阈值随词长放宽：短词从严、长词略宽', () => {
    expect(similarityMaxDistance(1)).toBe(0);
    expect(similarityMaxDistance(2)).toBe(1);
    expect(similarityMaxDistance(3)).toBe(1);
    expect(similarityMaxDistance(4)).toBe(2);
    expect(similarityMaxDistance(6)).toBe(2);
    expect(similarityMaxDistance(7)).toBe(3);
    expect(similarityMaxDistance(20)).toBe(3);
  });
});

describe('A1 相似词排序', () => {
  const cands: SimilarCandidate[] = [
    { word: '开源替代', weight: 10 }, // 距离 1
    { word: '开源软件', weight: 30 }, // 距离 2
    { word: '桌面整理', weight: 50 }, // 距离远，应被过滤
    { word: '开源替带', weight: 5 }, // 距离 1，低频
    { word: '开源', weight: 99 }, // 长度差 2，距离 2（词长 4→2）
  ];

  it('按距离升序、同距离按词频降序，排除 query 自身', () => {
    const got = suggestSimilarWords('开源替代', cands, 5);
    expect(got).not.toContain('开源替代');
    // '开源替带' 与 '开源替代' 距离 1；'开源软件' 距离 2（替→软、代→件）
    // 同距离 1 只有 '开源替带'，排第一；其后是距离 2 中词频更高的 '开源软件'(30) 胜过 '开源'(99 但长度差=2 且距离 2，也在列)
    expect(got[0]).toBe('开源替带');
  });

  it('query 本身不出现在结果', () => {
    const got = suggestSimilarWords('开源替代', [...cands, { word: '开源替代', weight: 100 }], 5);
    expect(got).not.toContain('开源替代');
  });

  it('距离超阈值与长度差超限的词被过滤', () => {
    const got = suggestSimilarWords('开源替代', [
      { word: '桌面清理收纳', weight: 100 },
      { word: '开源替代', weight: 1 },
    ], 5);
    expect(got).not.toContain('桌面清理收纳');
  });

  it('短词（<2 码点）不产生建议', () => {
    expect(suggestSimilarWords('a', cands, 5)).toEqual([]);
    expect(suggestSimilarWords('', cands, 5)).toEqual([]);
  });

  it('limit 生效且结果确定性（同输入多轮一致）', () => {
    const pool: SimilarCandidate[] = [
      { word: '开源替带', weight: 2 },
      { word: '开源替代', weight: 9 },
      { word: '开源软件', weight: 4 },
      { word: '开源项目', weight: 7 },
    ];
    const a = suggestSimilarWords('开源替代', pool, 2);
    const b = suggestSimilarWords('开源替代', pool, 2);
    expect(a).toEqual(b);
    expect(a).toHaveLength(2);
  });

  it('空候选表返回空', () => {
    expect(suggestSimilarWords('开源替代', [], 5)).toEqual([]);
  });
});

describe('A1 候选常量与缓存键', () => {
  it('候选/扫描上限为正整数', () => {
    expect(SIMILAR_CANDIDATE_MAX).toBeGreaterThan(0);
    expect(SIMILAR_TAG_SCAN_MAX).toBeGreaterThanOrEqual(SIMILAR_CANDIDATE_MAX);
  });

  it('readableKey 对顺序不敏感、过滤非法值', () => {
    expect(readableKey([2, 1, 3])).toBe('1,2,3');
    expect(readableKey([3, 1, 2])).toBe('1,2,3');
    expect(readableKey([0, -1, 2, Number.NaN])).toBe('2');
    expect(readableKey([])).toBe('');
  });
});
