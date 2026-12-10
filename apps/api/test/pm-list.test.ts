/** B1 私信会话列表：单条聚合 SQL 取会话/末条摘要/未读数 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeAssets, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const nowSec = () => Math.floor(Date.now() / 1000);
const AUTHOR = { uid: 1, gid: 1, username: 'alice', avatar: 0, password: 'x', salt: '', token_version: 0, email: 'a@b.c', threads: 0, posts: 0 };

function env(rows: unknown[]) {
  const rules: SqlRule[] = [
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 1, last_date: nowSec() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => AUTHOR },
    { test: /FROM bbs_group/, rows: [{ gid: 1, allowattach: 1 }] },
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /FROM bbs_pm_conversation p/, rows },
  ];
  const { db, calls } = fakeD1Sql(rules);
  return {
    env: { DB: db, CACHE: fakeKv(), FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost' },
    calls,
  };
}

beforeEach(() => l0Clear());

describe('GET /api/my/pm/conversations（B1）', () => {
  it('一次 D1 查询返回摘要与未读数，不再 N+1', async () => {
    const e = env([
      { cid: 9, peer: 2, last_date: 100, last_message: '你好', last_fromuid: 2, unread: 3 },
      { cid: 8, peer: 3, last_date: 90, last_message: '收到', last_fromuid: 1, unread: 0 },
    ]);
    const res = await app.request(
      '/api/my/pm/conversations',
      { headers: { cookie: 'sid=sessA' } },
      e.env as never,
    );
    const body = (await res.json()) as { code: number; data: { list: { cid: number; peer: number; summary: string; outgoing: boolean; unread: number }[] } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.list).toMatchObject([
      { cid: 9, peer: 2, summary: '你好', outgoing: false, unread: 3 },
      { cid: 8, peer: 3, summary: '收到', outgoing: true, unread: 0 },
    ]);
    const convCalls = e.calls.filter((x) => /bbs_pm_conversation/.test(x.sql));
    expect(convCalls).toHaveLength(1);
    expect(convCalls[0]!.params).toEqual([1, 1, 1, 1]);
  });
});
