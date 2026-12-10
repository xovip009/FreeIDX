/** B6 今日统计错位：必须按 (scope,bucket) 精确匹配，缺当日行时 todayPv=0 而非返回累计值 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeAssets, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { statDay } from '../src/modules/stats/core';

const now = () => Math.floor(Date.now() / 1000);
const day = statDay();

function envOf(rows: unknown[]) {
  const rules: SqlRule[] = [
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 0, last_date: now() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => ({ uid: 1, gid: 1, username: 'a', avatar: 0, password: 'x', salt: '', token_version: 1, email: 'a@b.c', threads: 0, posts: 0 }) },
    { test: /FROM bbs_group/, rows: [{ gid: 1, allowattach: 1 }] },
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /INSERT INTO bbs_visit_stat/, rows: [], changes: 1 },
    { test: /SELECT scope,bucket,pv,uv FROM bbs_visit_stat/, rows },
  ];
  const { db } = fakeD1Sql(rules);
  return { DB: db, CACHE: fakeKv(), FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost' } as never;
}

const headers: HeadersInit = { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120', 'cf-connecting-ip': '198.51.100.9' };
beforeEach(() => l0Clear());

describe('GET /api/stats/hit（B6 今日桶）', () => {
  it('只有 (site,total) 一行时 todayPv=0，sitePv 仍为累计值', async () => {
    const env = envOf([{ scope: 'site', bucket: 'total', pv: 500, uv: 100 }]);
    const res = await app.request('/api/stats/hit?path=/x&vid=' + 'a'.repeat(32), { headers }, env);
    const body = (await res.json()) as {
      code: number; data: { todayPv: number; todayUv: number; sitePv: number; siteUv: number };
    };
    expect(body.code).toBe(Code.OK);
    expect(body.data.todayPv).toBe(0);
    expect(body.data.todayUv).toBe(0);
    expect(body.data.sitePv).toBe(500);
    expect(body.data.siteUv).toBe(100);
  });

  it('三行齐全时按 (scope,bucket) 精确取值，不回归', async () => {
    const env = envOf([
      { scope: 'site', bucket: day, pv: 12, uv: 5 },
      { scope: 'site', bucket: 'total', pv: 500, uv: 100 },
      { scope: 'page:/x', bucket: 'total', pv: 7, uv: 3 },
    ]);
    const res = await app.request('/api/stats/hit?path=/x&vid=' + 'b'.repeat(32), { headers }, env);
    const body = (await res.json()) as {
      code: number; data: { todayPv: number; todayUv: number; sitePv: number; siteUv: number; pagePv: number; pageUv: number };
    };
    expect(body.code).toBe(Code.OK);
    expect(body.data).toMatchObject({ todayPv: 12, todayUv: 5, sitePv: 500, siteUv: 100, pagePv: 7, pageUv: 3 });
  });
});
