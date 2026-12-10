/** 自建访问统计：纯函数 + schema 门禁 + 匿名打点分桶 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeAssets, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { statDay, pageScope, normalizeVid } from '../src/modules/stats/core';

describe('statDay（UTC+8 日界）', () => {
  it('北京时间 00:00 切日，UTC 日与本地日不同', () => {
    // 2026-11-25 08:00 CST = 2026-11-25 00:00 UTC
    expect(statDay(Date.parse('2026-11-25T00:00:00Z'))).toBe('2026-11-25');
    // 2026-11-25 07:59 CST = 2026-11-24 23:59 UTC → 本地已是 25 日
    expect(statDay(Date.parse('2026-11-24T23:59:00Z'))).toBe('2026-11-25');
    // 2026-11-24 07:59 CST = 2026-11-23 23:59 UTC → 本地仍是 24 日
    expect(statDay(Date.parse('2026-11-23T23:59:00Z'))).toBe('2026-11-24');
  });
});

describe('pageScope（规范化）', () => {
  it('去 query/hash、去尾斜杠、双斜杠合并', () => {
    expect(pageScope('/thread/123?foo=1#bar')).toBe('page:/thread/123');
    expect(pageScope('/thread/123/')).toBe('page:/thread/123');
    expect(pageScope('//discovery//')).toBe('page:/discovery');
  });
  it('非法字符过滤 + 长度上限，防 KV key 注入', () => {
    expect(pageScope('/a<>b')).toBe('page:/ab');
    expect(pageScope('/' + 'x'.repeat(500)).length).toBeLessThanOrEqual('page:'.length + 160);
    expect(pageScope('')).toBe('page:/');
  });
});

describe('normalizeVid（访客 id）', () => {
  it('接受 32 hex（含 UUID 横线），非法回落 anon', () => {
    expect(normalizeVid('a'.repeat(32))).toBe('a'.repeat(32));
    expect(normalizeVid('550e8400-e29b-41d4-a716-446655440000')).toBe('550e8400e29b41d4a716446655440000');
    expect(normalizeVid('<script>')).toBe('anon');
    expect(normalizeVid(undefined)).toBe('anon');
  });
});

beforeEach(() => l0Clear());

describe('GET /api/stats/hit（A3 匿名分桶）', () => {
  const rules: SqlRule[] = [
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 0, last_date: Math.floor(Date.now() / 1000) }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => ({ uid: 1, gid: 1, username: 'a', avatar: 0, password: 'x', salt: '', token_version: 1, email: 'a@b.c', threads: 0, posts: 0 }) },
    { test: /FROM bbs_group/, rows: [{ gid: 1, allowattach: 1 }] },
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /INSERT INTO bbs_visit_stat/, rows: [], changes: 1 },
    { test: /SELECT scope,pv,uv FROM bbs_visit_stat/, rows: [] },
  ];

  it('不同 IP 的匿名访客各自拿到节流桶，不再共用一个 anon 键', async () => {
    const cache = fakeKv();
    const { db } = fakeD1Sql(rules);
    const env = { DB: db, CACHE: cache, FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost', JWT_SECRET: 's'.repeat(32) };
    const hit = (ip: string) =>
      app.request(
        '/api/stats/hit?path=/x',
        { headers: { 'cf-connecting-ip': ip, 'user-agent': 'Mozilla/5.0 Chrome/120' } },
        env as never,
      );
    const a = await hit('198.51.100.1');
    const b = await hit('198.51.100.2');
    expect(((await a.json()) as { code: number }).code).toBe(Code.OK);
    expect(((await b.json()) as { code: number }).code).toBe(Code.OK);
    const lastKeys = [...cache.store.keys()].filter((k) => k.startsWith('visit:last:'));
    expect(lastKeys).toHaveLength(2);
  });

  it('B3：同 IP 换随机 vid 仍共用节流/去重键，PV 只计首次；不同 IP 各自计入', async () => {
    const cache = fakeKv();
    const { db, calls } = fakeD1Sql([
      { test: /SELECT scope,bucket,pv,uv FROM bbs_visit_stat/, rows: [] },
      ...rules,
    ]);
    const env = { DB: db, CACHE: cache, FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost', JWT_SECRET: 's'.repeat(32) };
    const hit = (vid: string, ip: string) =>
      app.request(
        `/api/stats/hit?path=/x&vid=${vid}`,
        { headers: { 'cf-connecting-ip': ip, 'user-agent': 'Mozilla/5.0 Chrome/120' } },
        env as never,
      );
    const first = (await (await hit('a'.repeat(32), '198.51.100.7')).json()) as { data: { vid: string } };
    expect(first.data.vid).toMatch(/^[0-9a-f]{32}$/);
    await hit('b'.repeat(32), '198.51.100.7');
    expect(calls.filter((c) => /INSERT INTO bbs_visit_stat/.test(c.sql))).toHaveLength(1);
    // 另一个 IP 独立计入
    await hit('c'.repeat(32), '198.51.100.8');
    expect(calls.filter((c) => /INSERT INTO bbs_visit_stat/.test(c.sql))).toHaveLength(2);
    expect(JSON.stringify(first.data)).not.toContain('198.51.100.7');
  });
});
