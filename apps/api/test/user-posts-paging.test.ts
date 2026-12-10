/**
 * C3 用户回帖分页空洞：可见性必须下推 SQL，LIMIT 不能先于权限过滤。
 * 场景：私版块连续 15 条（游客不可读）+ 之后公开 16 条。
 * 旧实现先取 15 条再 JS 过滤 → 首页空、nextCursor 丢失，后续公开回帖永远取不到。
 */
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
const FORUM_PUBLIC = {
  fid: 1, name: '公开版块', rank: 1, threads: 16, todayposts: 0, todaythreads: 0,
  brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '',
};
/** accesson=1 且游客组无 accesslist 行 → 游客不可读 */
const FORUM_PRIVATE = { ...FORUM_PUBLIC, fid: 2, name: '私密版块', accesson: 1, threads: 15 };

interface Post {
  pid: number;
  tid: number;
  fid: number;
  subject: string;
}

/** 最新 15 条在私版块，其后的 16 条公开回帖按 pid 倒序排列 */
const POSTS: Post[] = [
  ...Array.from({ length: 15 }, (_, i) => ({ pid: 1030 - i, tid: 2000 + (1030 - i), fid: 2, subject: `private-${1030 - i}` })),
  ...Array.from({ length: 16 }, (_, i) => ({ pid: 1015 - i, tid: 2000 + (1015 - i), fid: 1, subject: `public-${1015 - i}` })),
];

/** 按 SQL 绑定参数模拟「WHERE mp.uid=? AND t.fid IN (...) [AND mp.pid<?] ORDER BY mp.pid DESC LIMIT ?」 */
function postRows(params: readonly unknown[]): unknown[] {
  const size = Number(params[params.length - 1]);
  const before = params.length > 3 ? Number(params[params.length - 2]) : undefined;
  const fids = params.slice(1, params.length - (before === undefined ? 1 : 2)).map(Number);
  const allowed = new Set(fids);
  return POSTS.filter((p) => allowed.has(p.fid) && (before === undefined || p.pid < before))
    .slice(0, size)
    .map((p) => ({
      pid: p.pid,
      tid: p.tid,
      fid: p.fid,
      top: 0,
      uid: 7,
      subject: p.subject,
      message_fmt: '',
      create_date: 1700000000 + p.pid,
    }));
}

function rules(): SqlRule[] {
  return [
    { test: /FROM bbs_kv/, first: { v: SETTING } },
    { test: /FROM bbs_group/, rows: [GUEST_GROUP] },
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM_PUBLIC, FORUM_PRIVATE] },
    { test: /FROM bbs_forum_access/, rows: [] },
    { test: /FROM bbs_mypost mp JOIN bbs_post p/, rows: (p) => postRows(p) },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
  ];
}

function envFor() {
  const { db, calls } = fakeD1Sql(rules());
  return {
    env: { DB: db, CACHE: fakeKv(), FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost' } as never,
    calls,
  };
}

async function getPosts(path: string, env: unknown) {
  const res = await app.request(path, { headers: { 'user-agent': 'Mozilla/5.0 Chrome/120' } }, env as never);
  return (await res.json()) as {
    code: number;
    data?: { list?: { pid?: number; subject?: string }[]; size?: number; nextCursor?: number };
  };
}

beforeEach(() => l0Clear());

describe('C3 /api/users/:uid/posts 分页无空洞', () => {
  it('首页跳过不可读私版块，返回公开回帖且 nextCursor 指向可见行', async () => {
    const { env, calls } = envFor();
    const body = await getPosts('/api/users/7/posts', env);
    expect(body.code).toBe(Code.OK);
    expect(body.data?.list?.map((x) => x.subject)).toEqual(
      Array.from({ length: 15 }, (_, i) => `public-${1015 - i}`),
    );
    expect(body.data?.nextCursor).toBe(1001);

    const sql = calls.filter((c) => /FROM bbs_mypost mp JOIN bbs_post p/.test(c.sql));
    expect(sql.length).toBe(1);
    // 可见性下推 SQL：只有可读 fid 进 IN，私版块 fid=2 不出现；LIMIT 只数可见行
    expect(sql[0]!.sql).toMatch(/t\.fid IN \(\?\)/);
    expect(sql[0]!.params).toEqual([7, 1, 15]);
  });

  it('第二页接得上：before_pid=1001 取到余下的公开回帖', async () => {
    const { env, calls } = envFor();
    const first = await getPosts('/api/users/7/posts', env);
    const cursor = first.data?.nextCursor;
    expect(cursor).toBe(1001);

    const second = await getPosts(`/api/users/7/posts?before_pid=${cursor}`, env);
    expect(second.code).toBe(Code.OK);
    expect(second.data?.list?.map((x) => x.subject)).toEqual(['public-1000']);

    const sql = calls.filter((c) => /FROM bbs_mypost mp JOIN bbs_post p/.test(c.sql));
    expect(sql.length).toBe(2);
    expect(sql[1]!.params).toEqual([7, 1, 1001, 15]);
  });
});
