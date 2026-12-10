/** B2 热搜词：归一化纯函数 + 小时桶聚合读 + scope 注册 + fail-soft */
import { describe, it, expect, beforeEach } from 'vitest';
import { fakeD1Sql, fakeKv } from './helpers/fake-d1';
import { Cache, l0Clear } from '../src/core/cache';
import { D1b } from '../src/core/db';
import { RATE_SCOPE_WINDOWS } from '../src/core/rate-limit';
import {
  loadHotKeywords,
  normalizeHotKeyword,
  recordSearchKeyword,
  SEARCH_HOT_BUCKETS,
  SEARCH_HOT_LIMIT,
  SEARCH_HOT_MAX_LEN,
  SEARCH_HOT_MIN_LEN,
  SEARCH_HOT_SCOPE,
  SEARCH_HOT_TTL,
  SEARCH_HOT_WINDOW,
} from '../src/core/search-hot';

const NOW = 1_800_000_000;

// L0 是模块级全局 Map，测试间必须清空，否则前一个用例的 search:hot 命中会串到下一个
beforeEach(() => l0Clear());

function makeCache(rules: Parameters<typeof fakeD1Sql>[0] = []) {
  // bbs_cache 是 L2 读穿缓存：用内存 Map 模拟 REPLACE/SELECT，才能验证「第二次读不打 D1」
  const store = new Map<string, string>();
  const { db } = fakeD1Sql([
    ...rules,
    {
      test: /SELECT v FROM bbs_cache WHERE k = \?/,
      first: (p: readonly unknown[]) => {
        const v = store.get(String(p[0]));
        return v === undefined ? null : { v };
      },
    },
    {
      test: /REPLACE INTO bbs_cache/,
      changes: 1,
      apply: (p: readonly unknown[]) => { store.set(String(p[0]), String(p[1])); },
    },
  ]);
  const d1 = new D1b(db as never);
  const cache = new Cache({ DB: db, CACHE: fakeKv(), SITE_URL: '' } as never, d1, () => NOW);
  return { d1, cache, store };
}

describe('normalizeHotKeyword', () => {
  it('去首尾空白、截到最大码点长', () => {
    expect(normalizeHotKeyword('  桌面整理  ')).toBe('桌面整理');
    expect(normalizeHotKeyword('a'.repeat(100))).toHaveLength(SEARCH_HOT_MAX_LEN);
  });

  it(`少于 ${SEARCH_HOT_MIN_LEN} 码点不参与`, () => {
    expect(normalizeHotKeyword('')).toBe('');
    expect(normalizeHotKeyword(' ')).toBe('');
    expect(normalizeHotKeyword('a')).toBe('');
    expect(normalizeHotKeyword('中')).toBe('');
  });

  it('纯标点/纯符号不参与（防刷榜）', () => {
    for (const s of ['!!!', '···', '---', '😀😀', '（）', '   ']) {
      expect(normalizeHotKeyword(s), s).toBe('');
    }
  });

  it('中英文数字混排保留', () => {
    expect(normalizeHotKeyword('FreeIDX 2.9')).toBe('FreeIDX 2.9');
    expect(normalizeHotKeyword('开源替代')).toBe('开源替代');
  });
});

describe('scope 注册与桶口径', () => {
  it('search_kw 已注册 3600 秒窗口（否则 GC 漏清小时桶）', () => {
    expect(RATE_SCOPE_WINDOWS[SEARCH_HOT_SCOPE]).toBe(SEARCH_HOT_WINDOW);
    expect(SEARCH_HOT_WINDOW).toBe(3600);
  });

  it('统计近 24 桶、TOP 10、缓存 600s', () => {
    expect(SEARCH_HOT_BUCKETS).toBe(24);
    expect(SEARCH_HOT_LIMIT).toBe(10);
    expect(SEARCH_HOT_TTL).toBe(600);
  });
});

describe('recordSearchKeyword', () => {
  it('有效词写小时桶（scope=search_kw），短词/脏词不写', async () => {
    const calls: { sql: string; params: readonly unknown[] }[] = [];
    const { db } = fakeD1Sql([
      {
        test: /INSERT INTO bbs_rate_counter/,
        first: (p: readonly unknown[]) => { calls.push({ sql: 'incr', params: p }); return { cnt: 1 }; },
      },
    ]);
    const d1 = new D1b(db as never);
    await recordSearchKeyword(d1, '  桌面整理  ', NOW);
    await recordSearchKeyword(d1, 'a', NOW);       // 短词
    await recordSearchKeyword(d1, '!!!', NOW);     // 纯符号
    expect(calls).toHaveLength(1);
    const first = calls[0]!;
    expect(first.params[1]).toBe(SEARCH_HOT_SCOPE);
    expect(first.params[2]).toBe('桌面整理');
    // 桶号按 3600 秒窗口
    expect(first.params[0]).toBe(Math.floor(NOW / SEARCH_HOT_WINDOW));
  });

  it('D1 写失败时 fail-soft，不抛错（不阻断搜索）', async () => {
    const { db } = fakeD1Sql([{ test: /INSERT INTO bbs_rate_counter/, throws: 'D1 down' }]);
    const d1 = new D1b(db as never);
    await expect(recordSearchKeyword(d1, '桌面整理', NOW)).resolves.toBeUndefined();
  });
});

describe('loadHotKeywords', () => {
  it('聚合近 24 桶 COUNT 倒序，过滤历史脏词', async () => {
    const { d1, cache } = makeCache([
      {
        test: /SELECT subject, SUM\(cnt\) AS cnt FROM bbs_rate_counter/,
        rows: [
          { subject: '桌面整理', cnt: 18 },
          { subject: 'a', cnt: 99 },       // 历史短词脏数据 → 过滤
          { subject: '开源替代', cnt: 7 },
        ],
      },
    ]);
    const list = await loadHotKeywords(d1, cache, NOW);
    expect(list).toEqual([
      { keyword: '桌面整理', count: 18 },
      { keyword: '开源替代', count: 7 },
    ]);
  });

  it('桶参数为近 24 小时区间，LIMIT=10', async () => {
    let captured: readonly unknown[] = [];
    const { d1, cache } = makeCache([
      {
        test: /SELECT subject, SUM\(cnt\) AS cnt FROM bbs_rate_counter/,
        rows: [],
        apply: (p: readonly unknown[]) => { captured = p; },
      },
    ]);
    await loadHotKeywords(d1, cache, NOW);
    expect(captured[0]).toBe(SEARCH_HOT_SCOPE);
    expect(captured[1]).toBe(Math.floor(NOW / SEARCH_HOT_WINDOW) - SEARCH_HOT_BUCKETS + 1);
    expect(captured[2]).toBe(Math.floor(NOW / SEARCH_HOT_WINDOW));
    expect(captured[3]).toBe(SEARCH_HOT_LIMIT);
  });

  it('结果走 L2 缓存：第二次读不再打 D1', async () => {
    let selects = 0;
    const { d1, cache } = makeCache([
      {
        test: /SELECT subject, SUM\(cnt\) AS cnt FROM bbs_rate_counter/,
        rows: [{ subject: '桌面整理', cnt: 3 }],
        apply: () => { selects += 1; },
      },
    ]);
    const first = await loadHotKeywords(d1, cache, NOW);
    const second = await loadHotKeywords(d1, cache, NOW);
    expect(first).toEqual(second);
    expect(selects).toBe(1);
  });
});
