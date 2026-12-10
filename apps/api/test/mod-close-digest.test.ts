/**
 * C4 后端回归：close 值未变不再写 modlog/计 executed/发事件；
 * digest 值域与 top 同口径（整数 0-3），非法值直接校验失败而非静默 clamp。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { l0Clear } from '../src/core/cache';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';

const SETTING = JSON.stringify({ runlevel: 5, sitename: 'FreeIDX', lang: 'zh-cn' });
const GROUP_ADMIN = {
  gid: 1, name: '管理员', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1,
  allowtop: 1, allowupdate: 1, allowdelete: 1, allowmove: 1, allowbanuser: 1, allowdeleteuser: 1, allowviewip: 1,
};
const FORUM1 = { fid: 1, name: 'f', rank: 1, threads: 2, todayposts: 0, todaythreads: 0, brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '' };
const AUTHOR = { uid: 1, gid: 1, username: 'admin', avatar: 7, password: 'x', salt: '', token_version: 0, email: 'a@b.c', threads: 2, posts: 5 };
const th = (over: Record<string, unknown> = {}) => ({ tid: 9, fid: 1, uid: 2, subject: 't', firstpid: 80, top: 0, closed: 0, digest: 0, ok: 0, ...over });

function makeEnv(threads: Record<string, unknown>[] = [th()]) {
  const rules: SqlRule[] = [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: SETTING } },
    { test: /FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM1] },
    { test: /bbs_forum_access/, rows: [] },
    { test: /FROM bbs_group/, rows: [GROUP_ADMIN] },
    { test: /FROM bbs_session WHERE sid/, first: (p: readonly unknown[]) => ({ uid: Number(p[0]) === 0 ? 0 : 1, last_date: Math.floor(Date.now() / 1000) }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => AUTHOR },
    { test: /SELECT uid,gid,credits FROM bbs_user WHERE uid IN/, rows: [] },
    { test: /FROM bbs_thread WHERE tid IN/, rows: threads },
    { test: /INSERT INTO bbs_modlog/, rows: [] },
    { test: /INSERT INTO bbs_notice/, first: { nid: 1 } },
    // A5 精华 CAS 需返回 changes>0
    { test: /UPDATE bbs_thread|UPDATE bbs_forum|UPDATE bbs_user|UPDATE bbs_thread_top/, rows: [], changes: 1 },
  ];
  const { db, calls } = fakeD1Sql(rules);
  return {
    env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' },
    calls,
    sqls: () => calls.map((c) => c.sql).join('\n'),
  };
}
const authed = (): HeadersInit => ({ 'content-type': 'application/json', cookie: 'sid=sessA; csrf=tok', 'x-csrf-token': 'tok' });

beforeEach(() => l0Clear());

describe('close 值未变守卫', () => {
  it('closed 已=1 再设 1 → NO_PERMISSION，无 UPDATE / modlog / executed', async () => {
    const r = makeEnv([th({ closed: 1 })]);
    const res = await app.request(
      '/api/mod/threads',
      { method: 'POST', headers: authed(), body: JSON.stringify({ tids: [9], action: 'close', value: 1 }) },
      r.env as never,
    );
    const body = (await res.json()) as { code: number; data?: { count?: number } };
    expect(body.code).toBe(Code.NO_PERMISSION);
    expect(r.sqls()).not.toMatch(/UPDATE bbs_thread SET closed = \?/);
    expect(r.sqls()).not.toMatch(/INSERT INTO bbs_modlog/);
    expect(body.data?.count).toBeUndefined();
  });

  it('closed 已=0 再设 0 → NO_PERMISSION，无 modlog', async () => {
    const r = makeEnv([th({ closed: 0 })]);
    const res = await app.request(
      '/api/mod/threads',
      { method: 'POST', headers: authed(), body: JSON.stringify({ tids: [9], action: 'close', value: 0 }) },
      r.env as never,
    );
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
    expect(r.sqls()).not.toMatch(/INSERT INTO bbs_modlog/);
  });

  it('closed 0→1 正常变更 → OK + modlog(close) + 通知（回归）', async () => {
    const r = makeEnv([th({ closed: 0 })]);
    const res = await app.request(
      '/api/mod/threads',
      { method: 'POST', headers: authed(), body: JSON.stringify({ tids: [9], action: 'close', value: 1 }) },
      r.env as never,
    );
    const body = (await res.json()) as { code: number; data?: { count?: number } };
    expect(body.code).toBe(Code.OK);
    expect(body.data?.count).toBe(1);
    expect(r.sqls()).toMatch(/UPDATE bbs_thread SET closed = \?/);
    expect(r.calls.filter((c) => /INSERT INTO bbs_modlog/.test(c.sql)).map((c) => String(c.params[6]))).toEqual(['close']);
    expect(r.sqls()).toMatch(/INSERT INTO bbs_notice/);
  });
});

describe('digest 整数值域校验', () => {
  it.each([9, -1, 1.5])('非法值 %s → VALIDATION_ERROR，不写库', async (value) => {
    const r = makeEnv([th({ digest: 1 })]);
    const res = await app.request(
      '/api/mod/threads',
      { method: 'POST', headers: authed(), body: JSON.stringify({ tids: [9], action: 'digest', value }) },
      r.env as never,
    );
    expect(((await res.json()) as { code: number }).code).toBe(Code.VALIDATION_ERROR);
    expect(r.sqls()).not.toMatch(/UPDATE bbs_thread SET digest = \?/);
    expect(r.sqls()).not.toMatch(/INSERT INTO bbs_modlog/);
  });

  it('合法值 2 → OK，写 digest + modlog（回归）', async () => {
    const r = makeEnv([th({ digest: 1 })]);
    const res = await app.request(
      '/api/mod/threads',
      { method: 'POST', headers: authed(), body: JSON.stringify({ tids: [9], action: 'digest', value: 2 }) },
      r.env as never,
    );
    const body = (await res.json()) as { code: number; data?: { count?: number } };
    expect(body.code).toBe(Code.OK);
    expect(body.data?.count).toBe(1);
    expect(r.sqls()).toMatch(/UPDATE bbs_thread SET digest = \?/);
  });
});

/** A5 后端纵深防线：残留的跨版块 tid 即使随批量请求送达也不得被处理。 */
describe('expectFid 跨版块防线', () => {
  it('expectFid=1 时只处理 fid=1 的 tid，fid=2 的 tid 被跳过', async () => {
    const r = makeEnv([
      th({ tid: 9, fid: 1, closed: 0 }),
      th({ tid: 10, fid: 2, closed: 0 }),
    ]);
    const res = await app.request(
      '/api/mod/threads',
      {
        method: 'POST',
        headers: authed(),
        body: JSON.stringify({ tids: [9, 10], action: 'close', value: 1, expectFid: 1 }),
      },
      r.env as never,
    );
    const body = (await res.json()) as { code: number; data?: { count?: number } };
    expect(body.code).toBe(Code.OK);
    expect(body.data?.count).toBe(1);
    // UPDATE 的参数为 [closed, tid]，只允许 tid=9 落库
    const updatedTids = r.calls
      .filter((c) => /UPDATE bbs_thread SET closed = \?/.test(c.sql))
      .map((c) => Number(c.params[1]));
    expect(updatedTids).toEqual([9]);
  });

  it('不传 expectFid 时保持原行为（全局后台），两个 tid 都处理', async () => {
    const r = makeEnv([
      th({ tid: 9, fid: 1, closed: 0 }),
      th({ tid: 10, fid: 2, closed: 0 }),
    ]);
    const res = await app.request(
      '/api/mod/threads',
      { method: 'POST', headers: authed(), body: JSON.stringify({ tids: [9, 10], action: 'close', value: 1 }) },
      r.env as never,
    );
    expect(((await res.json()) as { data?: { count?: number } }).data?.count).toBe(2);
  });
});
