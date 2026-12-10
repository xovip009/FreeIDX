/**
 * A7 下载跨站防护：GET 下载有写副作用（down_* 扣分 + downloads+1），
 * sec-fetch-site 守卫必须在 price 判断之前对所有附件生效；无该头时按 Origin/Referer 兜底。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeR2, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const now = () => Math.floor(Date.now() / 1000);
const GROUP = {
  gid: 101, name: '初级会员', creditsfrom: 0, creditsto: 200,
  allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1,
  allowtop: 0, allowupdate: 0, allowdelete: 0, allowmove: 0, allowbanuser: 0, allowdeleteuser: 0, allowviewip: 0,
};
const FORUM = { fid: 1, name: '默认版块', rank: 1, threads: 2, todayposts: 0, todaythreads: 0, brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '' };

function rules(): SqlRule[] {
  return [
    {
      test: /SELECT v FROM bbs_kv WHERE k = \?/,
      first: (p: readonly unknown[]) =>
        p[0] === 'tt_credits'
          ? { v: JSON.stringify({ down_exp: 10 }) }
          : { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) },
    },
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 2, last_date: now() }) },
    { test: /token_version FROM bbs_user WHERE uid = \?/, first: () => ({ uid: 2, gid: 101, username: 'u2', token_version: 0 }) },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM] },
    { test: /bbs_forum_access/, rows: [] },
    { test: /FROM bbs_group/, rows: [GROUP] },
    {
      test: /SELECT aid,uid,tid,filename,orgfilename,filesize,isimage,status,credits FROM bbs_attach WHERE aid/,
      first: () => ({ aid: 42, uid: 9, tid: 9, filename: 'attach/202410/p.bin', orgfilename: 'p.bin', filesize: 5, isimage: 0, status: 1, credits: 0 }),
    },
    { test: /SELECT fid,content_buy,uid,ok FROM bbs_thread WHERE tid/, first: { fid: 1, ok: 1, content_buy: 0, uid: 9 } },
    { test: /SELECT plid FROM bbs_paylist WHERE tid = \? AND uid = \? AND type = 1/, first: null },
    { test: /SELECT vip_expire_at FROM bbs_user WHERE uid = \?/, first: { vip_expire_at: 0 } },
    { test: /SELECT 1 AS x FROM bbs_point_log/, first: null },
    { test: /SELECT credits,golds,rmbs FROM bbs_user WHERE uid = \?/, first: () => ({ credits: 100, golds: 100, rmbs: 100 }) },
    { test: /SELECT gid,credits FROM bbs_user WHERE uid = \?/, first: () => ({ gid: 101, credits: 100 }) },
    { test: /UPDATE bbs_user SET gid = \?/, rows: [] },
    { test: /INSERT INTO bbs_point_log/, rows: [] },
    { test: /UPDATE bbs_user SET credits = credits \+ \?/, rows: [] },
    { test: /UPDATE bbs_attach SET downloads/, rows: [] },
  ];
}

function envOf() {
  const { db, calls } = fakeD1Sql(rules());
  const r2 = fakeR2();
  r2.store.set('attach/202410/p.bin', { data: new TextEncoder().encode('DATA') });
  return { env: { DB: db, CACHE: fakeKv(), FILES: r2, SITE_URL: 'http://localhost' } as never, calls };
}

const headers = (extra: Record<string, string> = {}): HeadersInit => ({ cookie: 'sid=sessA', ...extra });

beforeEach(() => l0Clear());

describe('GET /api/attachments/:aid/download 跨站防护（A7）', () => {
  it('down_exp=10 + credits=0 + sec-fetch-site=cross-site → 拒绝，无扣分流水、downloads 不增', async () => {
    const r = envOf();
    const res = await app.request('/api/attachments/42/download',
      { headers: headers({ 'sec-fetch-site': 'cross-site' }) }, r.env);
    const body = (await res.json()) as { code: number };
    expect(body.code).toBe(Code.NO_PERMISSION);
    expect(r.calls.some((c) => /INSERT INTO bbs_point_log/.test(c.sql))).toBe(false);
    expect(r.calls.some((c) => /UPDATE bbs_attach SET downloads/.test(c.sql))).toBe(false);
  });

  it('无 sec-fetch-site 时 Origin 跨站 → 拒绝（兜底）', async () => {
    const r = envOf();
    const res = await app.request('/api/attachments/42/download',
      { headers: headers({ origin: 'https://evil.example' }) }, r.env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
    expect(r.calls.some((c) => /UPDATE bbs_attach SET downloads/.test(c.sql))).toBe(false);
  });

  it('无 sec-fetch-site/Origin 时 Referer 跨站 → 拒绝（兜底）', async () => {
    const r = envOf();
    const res = await app.request('/api/attachments/42/download',
      { headers: headers({ referer: 'https://evil.example/page' }) }, r.env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NO_PERMISSION);
    expect(r.calls.some((c) => /UPDATE bbs_attach SET downloads/.test(c.sql))).toBe(false);
  });

  it('站内 same-origin / 无跨站头 → 正常下载并扣分计数（不误伤 API 客户端与直链）', async () => {
    const a = envOf();
    const resA = await app.request('/api/attachments/42/download',
      { headers: headers({ 'sec-fetch-site': 'same-origin' }) }, a.env);
    expect(resA.status).toBe(200);
    expect(a.calls.some((c) => /INSERT INTO bbs_point_log/.test(c.sql))).toBe(true);
    expect(a.calls.some((c) => /UPDATE bbs_attach SET downloads/.test(c.sql))).toBe(true);

    const b = envOf();
    const resB = await app.request('/api/attachments/42/download', { headers: headers() }, b.env);
    expect(resB.status).toBe(200);
    expect(b.calls.some((c) => /UPDATE bbs_attach SET downloads/.test(c.sql))).toBe(true);

    const c = envOf();
    const resC = await app.request('/api/attachments/42/download',
      { headers: headers({ origin: 'http://localhost' }) }, c.env);
    expect(resC.status).toBe(200);
  });
});
