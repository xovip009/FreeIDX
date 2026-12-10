/** C3 后端错误率：纯分类/路径归一化 + 后台聚合读 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeAssets, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { AppError } from '../src/middleware/envelope';
import { errorKindOf, normalizePath, recordBackendError } from '../src/core/error-metrics';
import { issueAdminToken } from '../src/core/auth/admin';

const SECRET = 'test-secret-long-enough-for-hmac-sha256-1234567890';
const AUTHOR = { uid: 1, gid: 1, username: 'admin', avatar: 0, password: 'x', salt: '', token_version: 7, email: 'a@b.c', threads: 0, posts: 0 };

function rules(): SqlRule[] {
  return [
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 0, last_date: Math.floor(Date.now() / 1000) }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => AUTHOR },
    { test: /FROM bbs_group/, rows: [{ gid: 1, allowattach: 1 }] },
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    {
      test: /SELECT kind, SUM\(cnt\) AS cnt FROM bbs_backend_error/,
      rows: [
        { kind: 'unhandled', cnt: 2 },
        { kind: 'app', cnt: 8 },
      ],
    },
    {
      test: /SELECT bucket, SUM\(cnt\) AS cnt FROM bbs_backend_error/,
      rows: [{ bucket: Math.floor(Date.now() / 60000) - 1, cnt: 10 }],
    },
    {
      test: /SELECT path, SUM\(cnt\) AS cnt FROM bbs_backend_error/,
      rows: [
        { path: '/api/threads/:n', cnt: 5 },
        { path: '/api/admin/staff/:n/status', cnt: 5 },
      ],
    },
  ];
}

function env(over: SqlRule[] = []) {
  const cache = fakeKv();
  const { db } = fakeD1Sql([...over, ...rules()]);
  return { env: { DB: db, CACHE: cache, FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost', JWT_SECRET: SECRET } };
}

beforeEach(() => l0Clear());

describe('C3 错误指标纯函数', () => {
  it('分类：预算 / 业务 / 未捕获', () => {
    expect(errorKindOf(new Error('x'), false, true)).toBe('budget');
    expect(errorKindOf(new AppError(Code.OK, 'x'), true, false)).toBe('app');
    expect(errorKindOf(new Error('boom'), false, false)).toBe('unhandled');
  });
  it('路径归一化去掉查询串并折叠数字 ID', () => {
    expect(normalizePath('/api/threads/123?x=1')).toBe('/api/threads/:n');
    expect(normalizePath('/api/admin/staff/9/status')).toBe('/api/admin/staff/:n/status');
  });
  it('写入绑定归一化路径（D1）且失败不抛出', async () => {
    const { db, calls } = fakeD1Sql([
      { test: /INSERT INTO bbs_backend_error/, rows: [] },
    ]);
    await recordBackendError(db as never, 'app', '/api/threads/123?x=1');
    expect(calls[0]!.params[2]).toBe('/api/threads/:n');
    const { db: brokenDb } = fakeD1Sql([{ test: /INSERT INTO bbs_backend_error/, throws: 'D1 down' }]);
    await expect(recordBackendError(brokenDb as never, 'app', '/x')).resolves.toBeUndefined();
  });
});

describe('GET /api/admin/error-overview', () => {
  it('未登录后台 → 403', async () => {
    const e = env();
    const res = await app.request('/api/admin/error-overview?days=7', {}, e.env as never);
    expect(res.status).toBe(403);
  });

  it('管理员可读取汇总与曲线', async () => {
    const e = env();
    const at = await issueAdminToken(SECRET, 1, 7);
    const res = await app.request('/api/admin/error-overview?days=7', { headers: { cookie: `admin_at=${at}` } }, e.env as never);
    const body = (await res.json()) as {
      code: number;
      data: { totals: Record<string, number>; series: { errors: number }[]; topPaths: { path: string; count: number }[] };
    };
    expect(body.code).toBe(Code.OK);
    expect(body.data.totals.unhandled).toBe(2);
    expect(body.data.totals.app).toBe(8);
    expect(body.data.totals.budget).toBe(0);
    expect(body.data.series.length).toBe(1);
    expect(body.data.topPaths).toHaveLength(2);
    expect(body.data.topPaths).toContainEqual({ path: '/api/admin/staff/:n/status', count: 5 });
    expect(body.data.topPaths).toContainEqual({ path: '/api/threads/:n', count: 5 });
  });
});
