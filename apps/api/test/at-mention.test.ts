/**
 * B4 @提及通知风暴 / 孤儿回帖：
 * 1000 个 @ 名称时接口仍成功、回帖已落库、@查询不撑爆 D1 变量、通知数封顶为 20+1，
 * 且通知整批走 noticeSendMany（单次 db.batch）并在失败时 fail-soft。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const now = Math.floor(Date.now() / 1000);
const SETTING = JSON.stringify({ runlevel: 5, lang: 'zh-cn' });
const GROUP_ADMIN = {
  gid: 1, name: '管理员', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1,
  allowtop: 1, allowupdate: 1, allowdelete: 1, allowmove: 1, allowbanuser: 1, allowdeleteuser: 1, allowviewip: 1,
};
const AUTHOR = { uid: 1, gid: 1, username: 'admin', avatar: 7, password: 'x', salt: '', token_version: 0, email: 'a@b.c', threads: 2, posts: 5, credits: 0, vip_expire_at: 0 };
const FORUM1 = { fid: 1, name: '默认版块', rank: 1, threads: 2, todayposts: 0, todaythreads: 0, brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '' };
const threadRow = () => ({ fid: 1, closed: 0, top: 0, subject: '原标题', uid: 7, posts: 10, ok: 1 });

function baseRules() {
  const noticeInserts: unknown[][] = [];
  const atQueryParams: unknown[][] = [];
  const rules: SqlRule[] = [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: SETTING } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM1] },
    { test: /bbs_forum_access/, rows: [] },
    { test: /FROM bbs_group/, rows: [GROUP_ADMIN] },
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 1, last_date: now }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => AUTHOR },
    { test: /SELECT uid,gid,credits FROM bbs_user WHERE uid IN/, rows: (p) => p.map((u) => ({ uid: Number(u), gid: 1, credits: 0 })) },
    {
      test: /SELECT uid, username FROM bbs_user WHERE username IN/,
      rows: (p: readonly unknown[]) => {
        atQueryParams.push([...p]);
        return p.map((name, i) => ({ uid: 100 + i, username: String(name) }));
      },
    },
    { test: /FROM bbs_thread WHERE tid = \?/, first: () => threadRow() },
    { test: /INSERT INTO bbs_post/, first: { pid: 100 }, rows: [{ pid: 100 }] },
    {
      test: /INSERT INTO bbs_notice/,
      first: { nid: 1 },
      apply: (p: readonly unknown[]) => { noticeInserts.push([...p]); },
    },
    { test: /INSERT INTO bbs_mypost/, rows: [] },
    { test: /SELECT aid,filename,isimage FROM bbs_attach WHERE uid/, rows: [] },
    { test: /UPDATE bbs_attach/, rows: [], changes: 0 },
    { test: /UPDATE bbs_thread SET posts = posts \+ 1, lastpid = \?/, rows: [] },
    { test: /UPDATE bbs_post|UPDATE bbs_thread|UPDATE bbs_forum|UPDATE bbs_user/, rows: [] },
    { test: /DELETE FROM bbs_post WHERE pid = \?/, rows: [] },
  ];
  const { db, calls } = fakeD1Sql(rules);
  const env = { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' } as never;
  return { env, calls, noticeInserts, atQueryParams, rules };
}

const headers: HeadersInit = { 'content-type': 'application/json', cookie: 'sid=sessA; csrf=t', 'x-csrf-token': 't' };
beforeEach(() => l0Clear());

describe('B4 @提及上限与通知批处理', () => {
  it('1000 个 @：接口成功、回帖落库、IN 占位符<=20、通知封顶 21 条且 reply_to_nid=pid', async () => {
    const r = baseRules();
    const names = Array.from({ length: 1000 }, (_, i) => `@u${String(i).padStart(4, '0')}`).join(' ');
    const res = await app.request('/api/threads/9/posts', {
      method: 'POST', headers, body: JSON.stringify({ message: names, doctype: 0 }),
    }, r.env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);

    // 回帖确实落库
    expect(r.calls.some((c) => /INSERT INTO bbs_post/.test(c.sql))).toBe(true);
    // @ 查询不溢出：单次 IN 最多 20 个占位符
    expect(r.atQueryParams.length).toBeGreaterThan(0);
    expect(Math.max(...r.atQueryParams.map((p) => p.length))).toBeLessThanOrEqual(20);
    // 通知封顶：1 条主题作者评论 + 20 条 @ = 21
    expect(r.noticeInserts.length).toBe(21);
    expect(r.noticeInserts.every((p) => Number(p[6]) === 100)).toBe(true); // reply_to_nid = pid
  });

  it('通知发送失败时 fail-soft：回帖已成功落库，接口仍返回 OK', async () => {
    const r = baseRules();
    const noticeRule = r.rules.find((x) => /INSERT INTO bbs_notice/.test(x.test.source))!;
    noticeRule.throws = 'notice batch failed';
    const res = await app.request('/api/threads/9/posts', {
      method: 'POST', headers, body: JSON.stringify({ message: '你好 @u0001', doctype: 0 }),
    }, r.env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    expect(r.calls.some((c) => /INSERT INTO bbs_post/.test(c.sql))).toBe(true);
  });
});
