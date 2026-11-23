/**
 * C3 慢查询监控：D1b.maybeRecordSlow 的行为面。
 *  - 低于阈值不落库；超阈值异步 INSERT bbs_slow_query（只记 SQL 模板 + path，不记参数）
 *  - 1s 窗口节流（最多 5 条）；未 mock INSERT（生产表缺失等）fail-soft 不抛（console.warn）
 * 模块级节流 state 跨用例污染 → beforeEach vi.resetModules + 动态 import（每用例独立模块图）。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeD1Sql } from './helpers/fake-d1';

describe('C3 慢查询监控', () => {
  let D1b: typeof import('../src/core/db').D1b;
  let SLOW_QUERY_MS: number;

  beforeEach(async () => {
    vi.resetModules();
    const m = await import('../src/core/db');
    D1b = m.D1b;
    SLOW_QUERY_MS = m.SLOW_QUERY_MS;
  });

  const flush = () => new Promise((r) => setTimeout(r, 10));

  it('低于阈值不触发落库', async () => {
    const { db, calls } = fakeD1Sql([{ test: /INSERT INTO bbs_slow_query/, rows: [] }]);
    const d1 = D1b.of(db);
    d1.maybeRecordSlow('SELECT 1', SLOW_QUERY_MS - 1);
    await flush();
    expect(calls.filter((c) => /INSERT INTO bbs_slow_query/.test(c.sql))).toHaveLength(0);
  });

  it('超阈值触发落库：SQL 模板 + path，不记参数', async () => {
    const { db, calls } = fakeD1Sql([{ test: /INSERT INTO bbs_slow_query/, rows: [] }]);
    const d1 = D1b.of(db);
    d1.setMeta({ path: '/api/threads' });
    d1.maybeRecordSlow('SELECT 1', SLOW_QUERY_MS + 50);
    await flush();
    const ins = calls.filter((c) => /INSERT INTO bbs_slow_query/.test(c.sql));
    expect(ins).toHaveLength(1);
    expect(ins[0]!.params[1]).toBe('SELECT 1'); // sql 模板
    expect(ins[0]!.params[2]).toBe('/api/threads'); // path
  });

  it('节流：1s 窗口最多 5 条', async () => {
    const { db, calls } = fakeD1Sql([{ test: /INSERT INTO bbs_slow_query/, rows: [] }]);
    const d1 = D1b.of(db);
    for (let i = 0; i < 8; i++) d1.maybeRecordSlow('SELECT 1', SLOW_QUERY_MS + 10);
    await flush();
    expect(calls.filter((c) => /INSERT INTO bbs_slow_query/.test(c.sql))).toHaveLength(5);
  });

  it('fail-soft：未 mock INSERT（表缺失）不抛，console.warn', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { db } = fakeD1Sql([]); // 无 INSERT rule → fakeD1Sql unmatched → catch
    const d1 = D1b.of(db);
    expect(() => d1.maybeRecordSlow('SELECT 1', SLOW_QUERY_MS + 10)).not.toThrow();
    await flush();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
