/** A1 拼音搜索容错：静态表纯函数 + 全拼/首字母/前缀匹配 + 确定性 */
import { describe, it, expect } from 'vitest';
import {
  pinyinOf,
  initialsOf,
  isPinyinQuery,
  suggestByPinyin,
} from '../src/core/search-pinyin';
import type { SimilarCandidate } from '@freeidx/shared';

const cands: SimilarCandidate[] = [
  { word: '工具', weight: 30 },
  { word: '桌面整理', weight: 20 },
  { word: '教程', weight: 10 },
  { word: '开源软件', weight: 15 },
  { word: 'Tank', weight: 5 },
];

describe('A1 拼音转换纯函数', () => {
  it('常用词全拼准确（无声调）', () => {
    expect(pinyinOf('工具')).toBe('gongju');
    expect(pinyinOf('搜索')).toBe('sousuo');
    expect(pinyinOf('开源软件')).toBe('kaiyuanruanjian');
    expect(pinyinOf('桌面整理')).toBe('zhuomianzhengli');
  });

  it('首字母缩写', () => {
    expect(initialsOf('工具')).toBe('gj');
    expect(initialsOf('桌面整理')).toBe('zmzl');
    expect(initialsOf('开源软件')).toBe('kyrj');
  });

  it('非汉字原样小写保留（兼容英文候选）', () => {
    expect(pinyinOf('Tank')).toBe('tank');
    expect(initialsOf('Tank')).toBe('tank'); // 英文词无首字母缩写语义，逐字符保留
    expect(pinyinOf('a工具b')).toBe('agongjub');
  });

  it('多音字取表内主读音，首字母稳定', () => {
    // 静态表对多音字固定取 pinyin-pro 词库首读音，确定不漂移
    expect(pinyinOf('重庆')).toBe('zhongqing');
    expect(initialsOf('银行')).toBe('yx'); // 行→xing（词库首读音）
    expect(pinyinOf('重庆')).toBe(pinyinOf('重庆'));
  });
});

describe('A1 拼音 query 判定', () => {
  it('纯字母 2..16 才视为拼音 query', () => {
    expect(isPinyinQuery('gongju')).toBe(true);
    expect(isPinyinQuery('gj')).toBe(true);
    expect(isPinyinQuery('g')).toBe(false);
    expect(isPinyinQuery('工具')).toBe(false);
    expect(isPinyinQuery('gong ju')).toBe(false);
    expect(isPinyinQuery('g1ju')).toBe(false);
    expect(isPinyinQuery('a'.repeat(17))).toBe(false);
  });
});

describe('A1 拼音匹配', () => {
  it('全拼命中：gongju → 工具', () => {
    expect(suggestByPinyin('gongju', cands, 5)).toContain('工具');
  });

  it('首字母命中：gj → 工具，zmzl → 桌面整理', () => {
    expect(suggestByPinyin('gj', cands, 5)).toContain('工具');
    expect(suggestByPinyin('zmzl', cands, 5)).toContain('桌面整理');
  });

  it('全拼前缀命中：kaiyuan → 开源软件', () => {
    expect(suggestByPinyin('kaiyuan', cands, 5)).toContain('开源软件');
  });

  it('全拼相等（rank0）优先于全拼前缀（rank2）', () => {
    const pool: SimilarCandidate[] = [
      { word: '角色', weight: 1 }, // 全拼=jiaose（角取首读音 jiao），rank0，低热度
      { word: '角色扮演', weight: 200 }, // 全拼=jiaosebanyan，前缀命中 rank2，高热度
    ];
    const got = suggestByPinyin('jiaose', pool, 5);
    expect(got[0]).toBe('角色'); // rank0 压过 rank2，即使热度最低
    expect(got[1]).toBe('角色扮演');
  });

  it('同档（首字母 rank1）按热度降序', () => {
    const pool: SimilarCandidate[] = [
      { word: '工具', weight: 1 }, // 首字母=gj
      { word: '高级', weight: 100 }, // 首字母=gj，热度高
    ];
    const got = suggestByPinyin('gj', pool, 5);
    expect(got[0]).toBe('高级');
    expect(got[1]).toBe('工具');
  });

  it('中文 query 不触发拼音匹配（交给编辑距离通道）', () => {
    expect(suggestByPinyin('工具', cands, 5)).toEqual([]);
  });

  it('大小写不敏感、去首尾空格', () => {
    expect(suggestByPinyin('  GJ  ', cands, 5)).toContain('工具');
    expect(suggestByPinyin('GONGJU', cands, 5)).toContain('工具');
  });

  it('limit 生效且结果确定性', () => {
    const a = suggestByPinyin('g', cands, 5); // 单字母不触发
    expect(a).toEqual([]);
    const b = suggestByPinyin('j', cands, 5);
    expect(b).toEqual([]);
    const x = suggestByPinyin('gj', cands, 1);
    const y = suggestByPinyin('gj', cands, 1);
    expect(x).toEqual(y);
    expect(x).toHaveLength(1);
  });

  it('无命中返回空', () => {
    expect(suggestByPinyin('xyzxyz', cands, 5)).toEqual([]);
    expect(suggestByPinyin('gj', [], 5)).toEqual([]);
  });

  it('候选去重：重复词只出一次', () => {
    const got = suggestByPinyin('gj', [...cands, { word: '工具', weight: 999 }], 5);
    expect(got.filter((w) => w === '工具')).toHaveLength(1);
  });

  it('排除 query 字面自身（similar 不回显用户输入）', () => {
    const pool: SimilarCandidate[] = [
      { word: 'gongju', weight: 100 }, // 与 query 字面相同，全拼相等但应排除
      { word: '工具推荐', weight: 5 }, // 全拼前缀命中，应保留
    ];
    const got = suggestByPinyin('gongju', pool, 5);
    expect(got).not.toContain('gongju');
    expect(got).toContain('工具推荐');
  });
});
