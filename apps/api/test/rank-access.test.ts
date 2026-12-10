/** A2 排行榜私版块泄漏：三个端点均按游客可见 fid 过滤，缓存键纳入可见 fid 摘要 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { l0Clear } from '../src/core/cache';
import { fakeD1Sql, fakeKv, fakeAssets, type SqlRule } from './helpers/fake-d1';

const SETTING = JSON.stringify({ runlevel: 5, lang: 'zh-cn' });
const GUEST_GROUP = {
  gid: 0, name: '游客', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 0, allowpost: 1, allowattach: 0, allowdown: 1,
};
const MEMBER_GROUP = { ...GUEST_GROUP, gid: 101, name: '会员' };
const FORUM_PUBLIC = {
  fid: 1, name: '公开版块', rank: 1, threads: 1, todayposts: 0, todaythreads: 0,
  brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '',
};
/** accesson=1 且游客组无 accesslist 行 → 游客不可见 */
const FORUM_PRIVATE = { ...FORUM_PUBLIC, fid: 2, name: '私密版块', accesson: 1 };
const PRIVATE_TITLE = '私密版块标题';

/** 按 fid 参数反查标题：若路由把 fid=2 传进 SQL，断言就能抓到泄漏 */
const rowsByFid = (p: readonly unknown[]) =>
  p.flatMap((x) => {
    if (Number(x) === 1) return [{ tid: 1, subject: '公开版块标题' }];
    if (Number(x) === 2) return [{ tid: 2, subject: PRIVATE_TITLE }];
    return [];
  });

function rules(): SqlRule[] {
  return [
    { test: /FROM bbs_kv/, first: { v: SETTING } },
    { test: /FROM bbs_group/, rows: [GUEST_GROUP, MEMBER_GROUP] },
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM_PUBLIC, FORUM_PRIVATE] },
    { test: /FROM bbs_forum_access/, rows: [{ fid: 2, gid: 101, allowread: 1 }] },
    { test: /FROM bbs_thread WHERE ok = 1 AND create_date > \? AND fid IN/, rows: rowsByFid },
    { test: /FROM bbs_thread WHERE ok = 1 AND fid IN/, rows: rowsByFid },
    { test: /FROM bbs_thread WHERE fid = \? AND ok = 1/, rows: (p) => (Number(p[0]) === 1 ? [{ tid: 1, subject: '公开版块标题' }] : [{ tid: 2, subject: PRIVATE_TITLE }]) },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
  ];
}

function envFor() {
  const { db, calls } = fakeD1Sql(rules());
  return { env: { DB: db, CACHE: fakeKv(), FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost' } as never, calls };
}

const get = async (path: string, env: unknown) => {
  const res = await app.request(path, { headers: { 'user-agent': 'Mozilla/5.0 Chrome/120' } }, env as never);
  return (await res.json()) as { code: number; data?: { list?: { subject?: string; tid?: number }[] } };
};

beforeEach(() => l0Clear());

describe('A2 排行榜游客可见性', () => {
  it('GET /api/rank/threads（all）：SQL 带 fid IN 且只含可见 fid，私密标题不出现', async () => {
    const { env, calls } = envFor();
    const body = await get('/api/rank/threads?range=all&limit=10', env);
    expect(body.code).toBe(Code.OK);
    expect(body.data?.list?.map((x) => x.subject)).toEqual(['公开版块标题']);
    const sql = calls.filter((c) => /FROM bbs_thread WHERE ok = 1 AND fid IN/.test(c.sql));
    expect(sql.length).toBe(1);
    expect(sql[0]!.params).toEqual([1, 10]);
    // 缓存键纳入可见 fid 摘要
    expect(calls.some((c) => /REPLACE INTO bbs_cache/.test(c.sql) && String(c.params[0]).endsWith(':1'))).toBe(true);
  });

  it('GET /api/rank/threads（week）：同样按可见 fid 过滤', async () => {
    const { env, calls } = envFor();
    const body = await get('/api/rank/threads?range=week&limit=10', env);
    expect(body.code).toBe(Code.OK);
    expect(body.data?.list?.map((x) => x.subject)).toEqual(['公开版块标题']);
    const sql = calls.filter((c) => /create_date > \? AND fid IN/.test(c.sql));
    expect(sql.length).toBe(1);
    expect(sql[0]!.params.slice(1)).toEqual([1, 10]);
  });

  it('GET /api/rank/threads（day/month）：F2 新增两档也按可见 fid 过滤且时间窗参数正确', async () => {
    for (const range of ['day', 'month'] as const) {
      const { env, calls } = envFor();
      const body = await get(`/api/rank/threads?range=${range}&limit=10`, env);
      expect(body.code).toBe(Code.OK);
      expect(body.data?.list?.map((x) => x.subject)).toEqual(['公开版块标题']);
      const sql = calls.filter((c) => /create_date > \? AND fid IN/.test(c.sql));
      expect(sql.length).toBe(1);
      expect(sql[0]!.params.slice(1)).toEqual([1, 10]);
      const days = range === 'day' ? 1 : 30;
      const since = Number(sql[0]!.params[0]);
      // since = now - N*86400，允许测试执行秒级误差
      expect(Math.abs(since - (Math.floor(Date.now() / 1000) - days * 86400))).toBeLessThan(10);
    }
  });

  it('GET /api/rank/threads（未知 range）：回落全站榜，不报错', async () => {
    const { env, calls } = envFor();
    const body = await get('/api/rank/threads?range=bogus&limit=10', env);
    expect(body.code).toBe(Code.OK);
    expect(calls.some((c) => /create_date > \? AND fid IN/.test(c.sql))).toBe(false);
    expect(calls.some((c) => /FROM bbs_thread WHERE ok = 1 AND fid IN/.test(c.sql))).toBe(true);
  });

  it('GET /api/rank/forum：不可见 fid 返回空列表且不查主题', async () => {
    const { env, calls } = envFor();
    const body = await get('/api/rank/forum?fid=2&limit=10', env);
    expect(body.code).toBe(Code.OK);
    expect(body.data?.list).toEqual([]);
    expect(calls.some((c) => /FROM bbs_thread WHERE fid = \?/.test(c.sql))).toBe(false);
  });

  it('GET /api/rank/forum：可见 fid 正常返回', async () => {
    const { env } = envFor();
    const body = await get('/api/rank/forum?fid=1&limit=10', env);
    expect(body.data?.list?.map((x) => x.subject)).toEqual(['公开版块标题']);
  });

  it('可见 fid 为空集合时直接返回空列表（不查主题）', async () => {
    const { db, calls } = fakeD1Sql([
      { test: /FROM bbs_kv/, first: { v: SETTING } },
      { test: /FROM bbs_group/, rows: [{ ...GUEST_GROUP, allowread: 0 }] },
      { test: /FROM bbs_forum ORDER BY/, rows: [FORUM_PUBLIC, FORUM_PRIVATE] },
      { test: /FROM bbs_forum_access/, rows: [] },
      { test: /SELECT v FROM bbs_cache/, first: null },
      { test: /REPLACE INTO bbs_cache/, rows: [] },
    ]);
    const res = await app.request('/api/rank/threads', { headers: { 'user-agent': 'Mozilla/5.0 Chrome/120' } }, {
      DB: db, CACHE: fakeKv(), FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost',
    } as never);
    expect(((await res.json()) as { data: { list: unknown[] } }).data.list).toEqual([]);
    expect(calls.some((c) => /FROM bbs_thread WHERE ok = 1/.test(c.sql))).toBe(false);
  });
});
