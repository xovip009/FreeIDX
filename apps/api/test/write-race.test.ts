/**
 * B2 回帖尾指针单调守卫 + B3 batch 失败后回帖孤儿楼层清理。
 * 规则全部在本文件内定义（共享 helpers/fake-d1.ts 由另一子任务独占）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const now = Math.floor(Date.now() / 1000);
const SETTING = JSON.stringify({ runlevel: 5, lang: 'zh-cn', user_create_on: 1 });
const GROUP_ADMIN = {
  gid: 1, name: '管理员', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1,
  allowtop: 1, allowupdate: 1, allowdelete: 1, allowmove: 1, allowbanuser: 1, allowdeleteuser: 1, allowviewip: 1,
};
const AUTHOR = { uid: 1, gid: 1, username: 'admin', avatar: 7, password: 'x', salt: '', token_version: 0, email: 'a@b.c', threads: 2, posts: 5, credits: 0, vip_expire_at: 0 };
const FORUM1 = { fid: 1, name: '默认版块', rank: 1, threads: 2, todayposts: 0, todaythreads: 0, brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '' };
const threadRow = () => ({ fid: 1, closed: 0, top: 0, subject: '原标题', uid: 1, lastpid: 88 });

function baseRules(): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: SETTING } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM1] },
    { test: /bbs_forum_access/, rows: [] },
    { test: /FROM bbs_group/, rows: [GROUP_ADMIN] },
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 1, last_date: now }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => AUTHOR },
    { test: /SELECT uid,gid,credits FROM bbs_user WHERE uid IN/, rows: (p: readonly unknown[]) => p.map((u) => ({ uid: Number(u), gid: 1, credits: 0 })) },
    { test: /FROM bbs_thread WHERE tid = \?/, first: () => threadRow() },
    { test: /SELECT pid,tid,uid,message FROM bbs_post WHERE pid/, first: { pid: 5, tid: 9, uid: 2, message: '<p>x</p>' } },
    { test: /INSERT INTO bbs_post/, first: { pid: 100 }, rows: [{ pid: 100 }] },
    { test: /INSERT INTO bbs_notice/, first: { nid: 1 } },
    { test: /INSERT INTO bbs_mypost/, rows: [] },
    { test: /SELECT aid,filename,isimage FROM bbs_attach WHERE uid/, rows: [] },
    { test: /UPDATE bbs_attach/, rows: [], changes: 0 }, // 关联占位抢不到 → associateAttachments 早退
    // B2 尾列语句单独成规则，便于测试注入守卫模拟器
    { test: /UPDATE bbs_thread SET posts = posts \+ 1, lastpid = \?/, rows: [], apply: () => undefined },
    { test: /UPDATE bbs_post|UPDATE bbs_thread|UPDATE bbs_forum|UPDATE bbs_user/, rows: [] },
    { test: /DELETE FROM bbs_post WHERE pid = \?/, rows: [] },
  ];
}

function makeEnv(rules: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rules);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' } as never, calls };
}

const headers: HeadersInit = { 'content-type': 'application/json', cookie: 'sid=sessA; csrf=t', 'x-csrf-token': 't' };
beforeEach(() => l0Clear());

describe('B2 回帖尾指针单调守卫', () => {
  it('尾列 UPDATE 带 lastpid < ? 守卫，守卫值取本次新 pid', async () => {
    const r = makeEnv(baseRules());
    const res = await app.request('/api/threads/9/posts', { method: 'POST', headers, body: JSON.stringify({ message: '回复', doctype: 0 }) }, r.env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    const tail = r.calls.find((c) => /UPDATE bbs_thread SET posts = posts \+ 1, lastpid = \?/.test(c.sql));
    expect(tail).toBeTruthy();
    expect(tail!.sql).toMatch(/WHERE tid = \? AND lastpid < \?/);
    // bind: pid(0), uid(1), ts(2), username(3), tid(4), guardPid(5)
    expect(tail!.params[0]).toBe(100);
    expect(tail!.params[5]).toBe(100);
  });

  it('乱序回帖（先大 pid 后小 pid）：守卫使 lastpid 停在最大值', async () => {
    let lastpid = 88;
    const applied: number[] = [];
    const rules = baseRules();
    const tailRule = rules.find((x) => /UPDATE bbs_thread SET posts = posts/.test(x.test.source))!;
    tailRule.apply = (p: readonly unknown[]) => {
      const incoming = Number(p[5]);
      // 忠实模拟 SQL 守卫：lastpid < incoming 才覆盖
      if (lastpid < incoming) {
        lastpid = incoming;
        applied.push(incoming);
      }
    };
    const { db, calls } = fakeD1Sql(rules);
    const env = { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' } as never;

    // 第一次回帖拿到大 pid 90
    rules.find((x) => /INSERT INTO bbs_post/.test(x.test.source))!.first = () => ({ pid: 90 });
    await app.request('/api/threads/9/posts', { method: 'POST', headers, body: JSON.stringify({ message: 'A' }) }, env);
    // 第二次回帖拿到小 pid 85（乱序到达）
    rules.find((x) => /INSERT INTO bbs_post/.test(x.test.source))!.first = () => ({ pid: 85 });
    await app.request('/api/threads/9/posts', { method: 'POST', headers, body: JSON.stringify({ message: 'B' }) }, env);

    expect(applied).toEqual([90]);
    expect(lastpid).toBe(90);
    const tailCalls = calls.filter((c) => /UPDATE bbs_thread SET posts = posts \+ 1, lastpid = \?/.test(c.sql));
    expect(tailCalls.map((c) => Number(c.params[5]))).toEqual([90, 85]);
  });
});

describe('B3 回帖 batch 失败清理孤儿楼层', () => {
  it('batch 中途抛错 → 删除刚插入的 bbs_post，不留下 ok=1 孤儿楼层', async () => {
    const rules = baseRules();
    // 让 batch 中任一 UPDATE 失败；INSERT bbs_post 已独立提交
    rules.find((x) => /UPDATE bbs_post\|UPDATE bbs_thread\|UPDATE bbs_forum\|UPDATE bbs_user/.test(x.test.source))!.throws = 'batch failed';
    const { db, calls } = fakeD1Sql(rules);
    const env = { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' } as never;
    const res = await app.request('/api/threads/9/posts', { method: 'POST', headers, body: JSON.stringify({ message: '回复' }) }, env);
    expect(((await res.json()) as { code: number }).code).not.toBe(Code.OK);
    const dels = calls.filter((c) => /DELETE FROM bbs_post WHERE pid = \?/.test(c.sql));
    expect(dels.length).toBe(1);
    expect(dels[0]!.params).toEqual([100]);
  });
});
