/**
 * B5 待审回帖过审补通知：
 * 前台 /api/check 与后台 /api/admin/check/batch 过审后按 pid 补发
 * 「主题作者 / 被引用者 / @用户」各 1 条，重复过审按 reply_to_nid 幂等不重发。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';

const now = () => Math.floor(Date.now() / 1000);
const SETTING = JSON.stringify({ runlevel: 5, lang: 'zh-cn' });
const MODERATOR = { uid: 3, gid: 3, username: 'mod', avatar: 0, password: 'x', salt: '', token_version: 0, email: 'm@b.c', threads: 0, posts: 0 };
const GROUP_SEECHECK = {
  gid: 3, name: '版主', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1,
  allowtop: 1, allowupdate: 1, allowdelete: 1, allowmove: 1, allowbanuser: 0, allowdeleteuser: 0, allowviewip: 1,
  see_check: 1,
};
const FORUM_OWNED = {
  fid: 1, name: '本版', rank: 1, threads: 1, todayposts: 0, todaythreads: 0,
  brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '3', seo_title: '', seo_keywords: '',
};

/** 回帖 pid=100：作者 uid=7（bob），主题作者 uid=1，引用 uid=3，@ 到 uid=4 */
function replyRules(): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: SETTING } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 3, last_date: now() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => MODERATOR },
    { test: /FROM bbs_group/, rows: [GROUP_SEECHECK] },
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM_OWNED] },
    { test: /bbs_forum_access/, rows: [] },
    { test: /SELECT fid FROM bbs_thread WHERE tid = \?/, first: { fid: 1 } },
    { test: /SELECT tid,uid,ok,create_date FROM bbs_post WHERE pid = \? AND isfirst = 0/, first: { tid: 9, uid: 7, ok: 0, create_date: 1700000000 } },
    { test: /UPDATE bbs_post SET ok = \? WHERE pid = \? AND isfirst = 0/, rows: [], changes: 1 },
    { test: /UPDATE bbs_thread SET posts = posts \+ 1 WHERE tid = \?/, rows: [] },
    { test: /UPDATE bbs_thread SET lastpid = \?/, rows: [] },
    { test: /SELECT 1 AS x FROM bbs_notice WHERE reply_to_nid = \? LIMIT 1/, first: null },
    {
      test: /SELECT p\.tid,p\.uid AS from_uid,p\.message,p\.quotepid,p\.create_date,u\.username AS from_username,th\.uid AS thread_uid,th\.subject FROM bbs_post p JOIN bbs_user u/,
      first: () => ({
        tid: 9, from_uid: 7, message: '你好 @alice', quotepid: 50, create_date: 1700000000,
        from_username: 'bob', thread_uid: 1, subject: '原标题',
      }),
    },
    { test: /SELECT uid,message FROM bbs_post WHERE pid = \? AND ok = 1/, first: { uid: 3, message: '<p>被引用</p>' } },
    { test: /SELECT uid, username FROM bbs_user WHERE username IN/, rows: () => [{ uid: 4, username: 'alice' }] },
  ];
}

function makeEnv(rs: SqlRule[]) {
  const noticeInserts: unknown[][] = [];
  rs.push({ test: /INSERT INTO bbs_notice/, first: { nid: 1 }, apply: (p) => { noticeInserts.push([...p]); } });
  const { db, calls } = fakeD1Sql(rs);
  return {
    env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' } as never,
    calls, noticeInserts,
  };
}

const checkHeaders: HeadersInit = { 'content-type': 'application/json', cookie: 'sid=sessM; csrf=tok123', 'x-csrf-token': 'tok123' };
beforeEach(() => l0Clear());

describe('B5 待审回帖过审补通知（前台 /api/check）', () => {
  it('过审后主题作者/被引用者/@用户各 1 条，重复过审不新增', async () => {
    const rs = replyRules();
    const dedup = rs.find((r) => /SELECT 1 AS x FROM bbs_notice WHERE reply_to_nid/.test(r.test.source))!;
    const e = makeEnv(rs);
    const approve = () => app.request('/api/check',
      { method: 'POST', headers: checkHeaders, body: JSON.stringify({ act: 1, id: 100, opt: 1 }) }, e.env);

    expect(((await (await approve()).json()) as { code: number }).code).toBe(Code.OK);
    expect(e.noticeInserts).toHaveLength(3);
    expect(e.noticeInserts.map((p) => Number(p[1])).sort()).toEqual([1, 3, 4]);
    expect(e.noticeInserts.every((p) => Number(p[6]) === 100)).toBe(true); // reply_to_nid=pid

    dedup.first = { x: 1 };
    expect(((await (await approve()).json()) as { code: number }).code).toBe(Code.OK);
    expect(e.noticeInserts).toHaveLength(3); // 幂等，不重复触达
  });
});

describe('B5 后台批量过审（/api/admin/check/batch）', () => {
  it('act=1 opt=1 也走同一补通知路径并幂等', async () => {
    const rs: SqlRule[] = [
      { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5 }) } },
      { test: /SELECT gid,token_version FROM bbs_user/, first: { gid: 1, token_version: 0 } },
      { test: /SELECT v FROM bbs_cache/, first: null },
      { test: /REPLACE INTO bbs_cache/, rows: [] },
      { test: /DELETE FROM bbs_cache/, rows: [] },
      { test: /SELECT tid,uid,ok,create_date FROM bbs_post WHERE pid = \? AND isfirst = 0/, first: { tid: 9, uid: 7, ok: 0, create_date: 1700000000 } },
      { test: /UPDATE bbs_post SET ok = \? WHERE pid = \? AND isfirst = 0/, rows: [], changes: 1 },
      { test: /UPDATE bbs_thread SET posts = posts \+ 1 WHERE tid = \?/, rows: [] },
      { test: /UPDATE bbs_thread SET lastpid = \?/, rows: [] },
      { test: /SELECT 1 AS x FROM bbs_notice WHERE reply_to_nid = \? LIMIT 1/, first: null },
      {
        test: /SELECT p\.tid,p\.uid AS from_uid,p\.message,p\.quotepid,p\.create_date,u\.username AS from_username,th\.uid AS thread_uid,th\.subject FROM bbs_post p JOIN bbs_user u/,
        first: () => ({
          tid: 9, from_uid: 7, message: '你好 @alice', quotepid: 50, create_date: 1700000000,
          from_username: 'bob', thread_uid: 1, subject: '原标题',
        }),
      },
      { test: /SELECT uid,message FROM bbs_post WHERE pid = \? AND ok = 1/, first: { uid: 3, message: '<p>被引用</p>' } },
      { test: /SELECT uid, username FROM bbs_user WHERE username IN/, rows: () => [{ uid: 4, username: 'alice' }] },
    ];
    const e = makeEnv(rs);
    const token = await issueAdminToken('admin-secret', 1, 0);
    const headers: HeadersInit = {
      cookie: `admin_at=${token}; csrf=t`, 'x-csrf-token': 't', 'content-type': 'application/json',
    };
    const env = { JWT_SECRET: 'admin-secret', SITE_URL: 'http://localhost', DB: (e.env as { DB: unknown }).DB, CACHE: fakeKv(), FILES: {} } as never;
    const res = await app.request('/api/admin/check/batch',
      { method: 'POST', headers, body: JSON.stringify({ act: 1, ids: [100], opt: 1 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    expect(e.noticeInserts.map((p) => Number(p[1])).sort()).toEqual([1, 3, 4]);
  });
});
