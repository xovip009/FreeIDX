/** C3 内容合集 / 专题：parseTids 纯函数 + 公开读 + 后台 CRUD（adminGuard） */
import { beforeEach, describe, expect, it } from 'vitest';
import { Code, PageSize } from '@freeidx/shared';
import { app } from '../src/index';
import { l0Clear } from '../src/core/cache';
import { parseTids } from '../src/modules/collection/routes';
import { issueAdminToken } from '../src/core/auth/admin';
import { fakeD1Sql, fakeKv, fakeAssets, type SqlRule } from './helpers/fake-d1';

const SECRET = 'test-secret-collection';
const HUMAN = { 'user-agent': 'Mozilla/5.0 Chrome/120' };
const SETTING = JSON.stringify({
  runlevel: 5, sitename: 'FreeIDX', brief: 'b', url: 'http://localhost', kw: '', desc: '',
  user_create_on: 1, user_create_email_on: 0, user_resetpw_on: 1,
  forum_orderby: 0, update_views_on: 1, upload_max_size: 1048576, lang: 'zh-cn',
});
const GUEST_GROUP = {
  gid: 0, name: '游客组', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 0, allowpost: 1, allowattach: 0, allowdown: 1,
  allowtop: 0, allowupdate: 0, allowdelete: 0, allowmove: 0, allowbanuser: 0, allowdeleteuser: 0, allowviewip: 0,
};
const FORUM_OPEN = {
  fid: 1, name: '默认版块', rank: 1, threads: 2, todayposts: 0, todaythreads: 0,
  brief: '介绍', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '',
};
const COL = {
  id: 1, name: '新手指南', slug: 'starter', intro: '从零开始', tids: '[2, 3, 2, -1, 0]',
  sort: 5, enabled: 1, create_date: 1700000000, update_date: 1700000000,
};

function rules(): SqlRule[] {
  return [
    { test: /FROM bbs_kv/, first: (p: readonly unknown[]) => p[0] === 'setting' ? { v: SETTING } : null },
    { test: /SELECT gid,token_version FROM bbs_user/, first: { gid: 1, token_version: 0 } },
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: (p: readonly unknown[]) => p[0] === 'setting' ? { v: SETTING } : null },
    { test: /FROM bbs_group/, rows: [GUEST_GROUP] },
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM_OPEN] },
    { test: /FROM bbs_forum WHERE fid/, first: FORUM_OPEN },
    { test: /bbs_forum_access/, rows: [] },
    { test: /SELECT \* FROM bbs_collection WHERE enabled = 1/, rows: [COL] },
    { test: /SELECT \* FROM bbs_collection ORDER BY/, rows: [COL] },
    { test: /SELECT \* FROM bbs_collection WHERE slug = \?/, first: COL },
    { test: /SELECT id FROM bbs_collection WHERE id = \?/, first: { id: 1 } },
    { test: /SELECT id FROM bbs_collection WHERE slug = \? AND id <> \?/, first: null },
    { test: /SELECT id FROM bbs_collection WHERE slug = \?/, first: null },
    { test: /INSERT INTO bbs_backend_error/, rows: [] },
    { test: /FROM bbs_thread t\s+LEFT JOIN bbs_user u/, rows: [
      { tid: 2, subject: '主题二', summary: '摘要二', last_date: 1700000002, username: 'alice' },
    ] },
    { test: /INSERT INTO bbs_collection/, rows: [], changes: 1 },
    { test: /UPDATE bbs_collection/, rows: [], changes: 1 },
    { test: /DELETE FROM bbs_collection/, rows: [], changes: 1 },
    { test: /bbs_cache/, first: null },
  ];
}
function makeEnv(customRules = rules()) {
  const { db, calls } = fakeD1Sql(customRules);
  return { env: { JWT_SECRET: SECRET, SITE_URL: 'http://localhost', DB: db, CACHE: fakeKv(), FILES: fakeAssets(), ASSETS: fakeAssets() } as never, calls };
}
const adminHeaders = async () => ({
  cookie: `admin_at=${await issueAdminToken(SECRET, 1, 0)}; csrf=t`,
  'x-csrf-token': 't',
  'content-type': 'application/json',
});

beforeEach(() => l0Clear());

describe('parseTids（主题 ID 列表规范化）', () => {
  it('去重复/非正数/非数字，保序且上限 200', () => {
    expect(parseTids('[2, 3, 2, -1, 0]')).toEqual([2, 3]);
    expect(parseTids('not json')).toEqual([]);
    expect(parseTids('null')).toEqual([]);
    expect(parseTids(JSON.stringify(Array.from({ length: 300 }, (_, i) => i + 1)))).toHaveLength(200);
  });
});

describe('公开读 /api/collections', () => {
  it('列表返回启用专题，tids 已规范化', async () => {
    const { env } = makeEnv();
    const res = await app.request('/api/collections', { headers: HUMAN }, env);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { code: number; data: { list: { slug: string; tids: number[] }[] } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.list[0]?.slug).toBe('starter');
    expect(body.data.list[0]?.tids).toEqual([2, 3]);
  });

  it('详情只返回可见已过审主题', async () => {
    const { env } = makeEnv();
    const res = await app.request('/api/collections/starter', { headers: HUMAN }, env);
    const body = (await res.json()) as { code: number; data: { threads: { tid: number }[]; page: number; size: number; total: number; totalPage: number } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.threads.map((x) => x.tid)).toEqual([2]);
    expect(body.data.page).toBe(1);
    expect(body.data.size).toBe(PageSize.THREAD_LIST);
    expect(body.data.total).toBe(1);
    expect(body.data.totalPage).toBe(1);
  });

  it('详情按 PageSize 分页，第 2 页返回剩余主题', async () => {
    const total = PageSize.THREAD_LIST + 3;
    const rs = rules().map((r) =>
      String(r.test).includes('FROM bbs_thread t')
        ? { ...r, rows: Array.from({ length: total }, (_, i) => ({
            tid: i + 1, subject: `主题${i + 1}`, summary: '', last_date: 1700000000 + i, username: 'alice',
          })) }
        : r,
    );
    const { env } = makeEnv(rs);
    const p1 = (await (await app.request('/api/collections/starter?page=1', { headers: HUMAN }, env)).json()) as {
      data: { threads: { tid: number }[]; total: number; totalPage: number };
    };
    expect(p1.data.threads).toHaveLength(PageSize.THREAD_LIST);
    expect(p1.data.total).toBe(total);
    expect(p1.data.totalPage).toBe(2);

    const p2 = (await (await app.request('/api/collections/starter?page=2', { headers: HUMAN }, env)).json()) as {
      data: { threads: { tid: number }[]; page: number };
    };
    expect(p2.data.page).toBe(2);
    expect(p2.data.threads.map((x) => x.tid)).toEqual([PageSize.THREAD_LIST + 1, PageSize.THREAD_LIST + 2, PageSize.THREAD_LIST + 3]);
  });
});

describe('后台 CRUD /api/admin/collections', () => {
  it('未登录 401', async () => {
    const { env } = makeEnv();
    const res = await app.request('/api/admin/collections', { headers: HUMAN }, env);
    expect(res.status).toBe(403);
  });

  it('管理员可新增/改/删', async () => {
    const { env } = makeEnv();
    const h = await adminHeaders();
    const post = await app.request('/api/admin/collections', {
      method: 'POST', headers: { ...h, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '测试', slug: 'test-c', tids: [2], sort: 1, enabled: true }),
    }, env);
    expect(((await post.json()) as { code: number }).code).toBe(Code.OK);

    const put = await app.request('/api/admin/collections/1', {
      method: 'PUT', headers: { ...h, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '改后', slug: 'test-c', tids: [2, 3], sort: 2, enabled: false }),
    }, env);
    expect(((await put.json()) as { code: number }).code).toBe(Code.OK);

    const del = await app.request('/api/admin/collections/1', { method: 'DELETE', headers: h }, env);
    expect(((await del.json()) as { code: number }).code).toBe(Code.OK);
  });

  it('重复 slug：第二次 POST 返回 422 业务错误，不写库、不产生未捕获错误指标', async () => {
    const rs = rules();
    rs.find((r) => r.test.test('SELECT id FROM bbs_collection WHERE slug = ?'))!.first = { id: 2 };
    const { env, calls } = makeEnv(rs);
    const h = await adminHeaders();
    const res = await app.request('/api/admin/collections', {
      method: 'POST', headers: { ...h, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '重名', slug: 'starter' }),
    }, env);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { code: number }).code).toBe(Code.VALIDATION_ERROR);
    expect(calls.some((c) => /INSERT INTO bbs_collection/.test(c.sql))).toBe(false);
    expect(calls.some((c) => /INSERT INTO bbs_backend_error/.test(c.sql) && c.params[1] === 'unhandled')).toBe(false);
  });

  it('PUT 改 slug 命中他人 → 422；排除自身 → 正常保存', async () => {
    const rs = rules();
    rs.find((r) => r.test.test('SELECT id FROM bbs_collection WHERE slug = ? AND id <> ?'))!.first = { id: 2 };
    const { env } = makeEnv(rs);
    const h = await adminHeaders();
    const conflict = await app.request('/api/admin/collections/1', {
      method: 'PUT', headers: { ...h, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '改后', slug: 'starter' }),
    }, env);
    expect(conflict.status).toBe(422);
    expect(((await conflict.json()) as { code: number }).code).toBe(Code.VALIDATION_ERROR);

    const self = makeEnv(rules());
    const ok = await app.request('/api/admin/collections/1', {
      method: 'PUT', headers: { ...h, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '改后', slug: 'my-own' }),
    }, self.env);
    expect(((await ok.json()) as { code: number }).code).toBe(Code.OK);
  });

  it('D1 UNIQUE 竞态（预检通过后并发写）→ 同一 422 业务错误', async () => {
    const rs = rules();
    rs.find((r) => /INSERT INTO bbs_collection/.test(r.test.source))!.throws = 'UNIQUE constraint failed: bbs_collection.slug';
    const { env } = makeEnv(rs);
    const h = await adminHeaders();
    const res = await app.request('/api/admin/collections', {
      method: 'POST', headers: { ...h, 'content-type': 'application/json' },
      body: JSON.stringify({ name: '竞态', slug: 'race' }),
    }, env);
    expect(res.status).toBe(422);
    expect(((await res.json()) as { code: number }).code).toBe(Code.VALIDATION_ERROR);
  });

  it('非法 slug 被拒', async () => {
    const { env } = makeEnv();
    const h = await adminHeaders();
    const res = await app.request('/api/admin/collections', {
      method: 'POST', headers: { ...h, 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'x', slug: 'Bad_Slug!' }),
    }, env);
    const body = (await res.json()) as { code: number };
    expect(body.code).toBe(Code.VALIDATION_ERROR);
  });
});
