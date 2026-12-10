/** 回帖过审（POST /api/check act=1 opt=1）：尾列补写含 lastusername 标量子查询（§20.2 结构性修复） */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const now = () => Math.floor(Date.now() / 1000);
const SETTING = JSON.stringify({ runlevel: 5, lang: 'zh-cn' });
const MODERATOR = { uid: 3, gid: 3, username: 'mod', avatar: 0, password: 'x', salt: '', token_version: 0, email: 'm@b.c', threads: 0, posts: 0 };
const GROUP_SEECHECK = {
  gid: 3, name: '版主', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1,
  allowtop: 1, allowupdate: 1, allowdelete: 1, allowmove: 1, allowbanuser: 0, allowdeleteuser: 0, allowviewip: 1,
  see_check: 1,
};
/** 审核类操作按 allowtop 校验版务权：gid=3 版主须在 moduids 名册内 */
const FORUM_OWNED = {
  fid: 1, name: '本版', rank: 1, threads: 1, todayposts: 0, todaythreads: 0,
  brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '3', seo_title: '', seo_keywords: '',
};

function rules(): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: SETTING } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /FROM bbs_session WHERE sid/, first: (p: readonly unknown[]) => ({ uid: Number(p[0]) === 0 ? 0 : 3, last_date: now() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => MODERATOR },
    { test: /FROM bbs_group/, rows: [GROUP_SEECHECK] },
    { test: /FROM bbs_forum ORDER BY/, rows: [] },
    { test: /bbs_forum_access/, rows: [] },
    { test: /SELECT fid FROM bbs_thread WHERE tid = \?/, first: { fid: 1 } },
    { test: /SELECT tid,uid,ok,create_date FROM bbs_post WHERE pid = \? AND isfirst = 0/, first: { tid: 9, uid: 7, ok: 0, create_date: 1700000000 } },
    // A6：CAS 翻转需返回 changes=1 才会追加 posts+1/尾列/通知
    { test: /UPDATE bbs_post|UPDATE bbs_thread/, rows: [], changes: 1 },
  ];
}

function makeEnv(rs = rules()) {
  const { db, calls } = fakeD1Sql(rs);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' } as never, calls };
}
const headers = (): HeadersInit => ({ 'content-type': 'application/json', cookie: 'sid=sessM; csrf=tok123', 'x-csrf-token': 'tok123' });

beforeEach(() => l0Clear());

describe('POST /api/check（回帖过审补列）', () => {
  it('act=1 opt=1：尾列补写含 lastusername 标量子查询（取回帖者当前用户名）', async () => {
    const rs = rules();
    rs.find((r) => /FROM bbs_forum ORDER BY/.test(r.test.source))!.rows = [FORUM_OWNED];
    const { env, calls } = makeEnv(rs);
    const res = await app.request('/api/check', { method: 'POST', headers: headers(), body: JSON.stringify({ act: 1, id: 100, opt: 1 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    const tail = calls.find((c) =>
      /UPDATE bbs_thread SET lastpid = \?, lastuid = \?, last_date = \?, lastusername = \(SELECT username FROM bbs_user WHERE uid = \?\) WHERE tid = \? AND lastpid < \?/.test(c.sql),
    );
    expect(tail).toBeTruthy();
    expect(tail?.params).toEqual([100, 7, 1700000000, 7, 9, 100]);
  });

  it('act=1 opt=-2：see_check 但无目标版块 allowdelete → 拒绝回帖真删（不执行任何删除）', async () => {
    const rs = rules();
    rs.push(
      { test: /SELECT t\.fid FROM bbs_post p INNER JOIN bbs_thread t/, first: { fid: 1 } },
      { test: /DELETE FROM bbs_post|DELETE FROM bbs_attach|DELETE FROM bbs_mypost/, rows: [] },
    );
    const { env, calls } = makeEnv(rs);
    const res = await app.request('/api/check', { method: 'POST', headers: headers(), body: JSON.stringify({ act: 1, id: 100, opt: -2 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
    expect(calls.some((c) => /DELETE FROM bbs_post|DELETE FROM bbs_attach|DELETE FROM bbs_mypost/.test(c.sql))).toBe(false);
  });

  it('act=0 opt=1：see_check 但无目标版块 allowtop → 拒绝主题通过（不执行置位）', async () => {
    const rs = rules();
    rs.find((r) => /FROM bbs_forum ORDER BY/.test(r.test.source))!.rows = [{ ...FORUM_OWNED, moduids: '' }];
    const { env, calls } = makeEnv(rs);
    const res = await app.request('/api/check', { method: 'POST', headers: headers(), body: JSON.stringify({ act: 0, id: 9, opt: 1 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
    expect(calls.some((c) => /UPDATE bbs_thread SET ok/.test(c.sql))).toBe(false);
  });

  it('act=0 opt=-1：主题不存在 → NOT_FOUND', async () => {
    const rs = rules();
    rs.find((r) => /SELECT fid FROM bbs_thread WHERE tid/.test(r.test.source))!.first = null;
    const { env, calls } = makeEnv(rs);
    const res = await app.request('/api/check', { method: 'POST', headers: headers(), body: JSON.stringify({ act: 0, id: 9, opt: -1 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NOT_FOUND);
    expect(calls.some((c) => /UPDATE bbs_thread SET ok/.test(c.sql))).toBe(false);
  });

  it('act=1 opt=-1：see_check 但无目标版块 allowtop → 拒绝回帖拒绝（不改审核态/计数）', async () => {
    const rs = rules();
    rs.find((r) => /FROM bbs_forum ORDER BY/.test(r.test.source))!.rows = [{ ...FORUM_OWNED, moduids: '' }];
    const { env, calls } = makeEnv(rs);
    const res = await app.request('/api/check', { method: 'POST', headers: headers(), body: JSON.stringify({ act: 1, id: 100, opt: -1 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
    expect(calls.some((c) => /UPDATE bbs_post SET ok/.test(c.sql))).toBe(false);
  });

  it('A6：两名审核员并发过审（都读到 ok=0）→ 只有一条 posts+1 与一条通知', async () => {
    let dbOk = 0;
    let postsInc = 0;
    let notices = 0;
    const rs: SqlRule[] = [
      { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: SETTING } },
      { test: /SELECT v FROM bbs_cache/, first: null },
      { test: /REPLACE INTO bbs_cache/, rows: [] },
      { test: /DELETE FROM bbs_cache/, rows: [] },
      { test: /FROM bbs_session WHERE sid/, first: (p: readonly unknown[]) => ({ uid: Number(p[0]) === 0 ? 0 : 3, last_date: now() }) },
      { test: /FROM bbs_user WHERE uid = \?/, first: () => MODERATOR },
      { test: /FROM bbs_group/, rows: [GROUP_SEECHECK] },
      { test: /FROM bbs_forum ORDER BY/, rows: [FORUM_OWNED] },
      { test: /bbs_forum_access/, rows: [] },
      { test: /SELECT fid FROM bbs_thread WHERE tid = \?/, first: { fid: 1 } },
      // 两个请求都在 CAS 前读到同一旧快照 ok=0
      { test: /SELECT tid,uid,ok,create_date FROM bbs_post WHERE pid = \? AND isfirst = 0/, first: () => ({ tid: 9, uid: 7, ok: 0, create_date: 1700000000 }) },
      {
        test: /UPDATE bbs_post SET ok = \? WHERE pid = \? AND isfirst = 0 AND ok <> \?/,
        rows: [],
        changes: (p: readonly unknown[]) => {
          if (Number(p[0]) === dbOk) return 0;
          dbOk = Number(p[0]);
          return 1;
        },
      },
      { test: /UPDATE bbs_thread SET posts = posts \+ 1/, rows: [], apply: () => void postsInc++ },
      { test: /UPDATE bbs_thread/, rows: [] },
      { test: /SELECT 1 AS x FROM bbs_notice WHERE reply_to_nid = \? LIMIT 1/, first: null },
      {
        test: /^SELECT p\.tid,p\.uid AS from_uid/,
        first: () => ({ tid: 9, from_uid: 7, message: '你好', quotepid: 0, create_date: 1700000000, from_username: 'bob', thread_uid: 1, subject: 't' }),
      },
      { test: /INSERT INTO bbs_notice/, rows: [], apply: () => void notices++ },
    ];
    const { env, calls } = makeEnv(rs);
    const body = JSON.stringify({ act: 1, id: 100, opt: 1 });
    const a = await app.request('/api/check', { method: 'POST', headers: headers(), body }, env);
    const b = await app.request('/api/check', { method: 'POST', headers: headers(), body }, env);
    expect(((await a.json()) as { code: number }).code).toBe(Code.OK);
    expect(((await b.json()) as { code: number }).code).toBe(Code.OK);
    expect(postsInc).toBe(1);
    expect(notices).toBe(1);
    expect(calls.filter((c) => /UPDATE bbs_thread SET posts = posts \+ 1/.test(c.sql))).toHaveLength(1);
  });

  it('POST /api/recycle opt=-1：恢复也校验目标版块权限，无权限不执行置位', async () => {
    const rs = rules();
    rs.find((r) => r.test.test('SELECT v FROM bbs_kv WHERE k = ?'))!.first = { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn', recycle: 1 }) };
    rs.find((r) => /FROM bbs_forum ORDER BY/.test(r.test.source))!.rows = [{ ...FORUM_OWNED, moduids: '' }];
    const { env, calls } = makeEnv(rs);
    const res = await app.request('/api/recycle', { method: 'POST', headers: headers(), body: JSON.stringify({ tid: 9, opt: -1 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
    expect(calls.some((c) => /UPDATE bbs_thread SET ok/.test(c.sql))).toBe(false);
  });

  it('POST /api/recycle opt=-1：有版务权时恢复主题与首帖', async () => {
    const rs = rules();
    rs.find((r) => r.test.test('SELECT v FROM bbs_kv WHERE k = ?'))!.first = { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn', recycle: 1 }) };
    rs.find((r) => /FROM bbs_forum ORDER BY/.test(r.test.source))!.rows = [FORUM_OWNED];
    const { env, calls } = makeEnv(rs);
    const res = await app.request('/api/recycle', { method: 'POST', headers: headers(), body: JSON.stringify({ tid: 9, opt: -1 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    expect(calls.some((c) => /UPDATE bbs_thread SET ok/.test(c.sql))).toBe(true);
    expect(calls.some((c) => /UPDATE bbs_post SET ok/.test(c.sql))).toBe(true);
  });

  it('act=0 opt=-2：see_check 但无目标版块 allowdelete → 拒绝真删（不执行任何删除）', async () => {
    const rs = rules();
    rs.push(
      { test: /SELECT tid,fid,uid FROM bbs_thread WHERE tid/, first: { tid: 9, fid: 1, uid: 7 } },
      { test: /DELETE FROM bbs_thread|DELETE FROM bbs_post/, rows: [] },
    );
    const { env, calls } = makeEnv(rs);
    const res = await app.request('/api/check', { method: 'POST', headers: headers(), body: JSON.stringify({ act: 0, id: 9, opt: -2 }) }, env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
    expect(calls.some((c) => /DELETE FROM bbs_thread|DELETE FROM bbs_post/.test(c.sql))).toBe(false);
  });
});