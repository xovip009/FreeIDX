/**
 * 批量内容审核（D2）：POST /api/admin/check/batch
 *  - act=0 主题 / 1 回帖 / 2 用户；opt=1 通过 / -1 驳回；单请求 ≤8 条（D1 语句预算），remaining 续传。
 *  - 批量不支持 -2 真删（需逐条 purge 级联，见 admin/check.ts truncate 说明）。
 * 覆盖：三 act 置位 / 回帖计数守卫 / 用户管理组防护 / remaining 续传 / 参数校验 / CSRF。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';

const SECRET = 'admin-secret';

function rules(opts: { postRow?: unknown | null; userGid?: number } = {}): SqlRule[] {
  // 默认回帖行：ok=0 待审（首次通过走 posts+1 / 尾贴更新分支）
  const postRow = 'postRow' in opts ? opts.postRow : { tid: 9, uid: 5, ok: 0, create_date: 1700000000 };
  const userGid = opts.userGid ?? 101;
  return [
    // adminGuard 前置：runlevel + 管理员会话
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5 }) } },
    { test: /SELECT gid,token_version FROM bbs_user/, first: { gid: 1, token_version: 0 } },
    // cache 读写兜底（act=2 cache.del 走 L2 db 分支）
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    // act=0 主题：主题置位 + 首帖同步（db.batch）
    { test: /UPDATE bbs_thread SET ok = \? WHERE tid = \?/, rows: [], changes: 1 },
    { test: /UPDATE bbs_post SET ok = \? WHERE tid = \? AND isfirst = 1/, rows: [], changes: 1 },
    // act=1 回帖：查询 + 置位 + 计数/尾贴（ok≠1 守卫幂等）
    { test: /SELECT tid,uid,ok,create_date FROM bbs_post WHERE pid = \? AND isfirst = 0/, first: postRow },
    { test: /UPDATE bbs_post SET ok = \? WHERE pid = \? AND isfirst = 0/, rows: [], changes: 1 },
    { test: /UPDATE bbs_thread SET posts = posts \+ 1 WHERE tid = \?/, rows: [], changes: 1 },
    { test: /UPDATE bbs_thread SET lastpid = \?/, rows: [], changes: 1 },
    { test: /UPDATE bbs_thread SET posts = MAX\(0, posts - 1\) WHERE tid = \?/, rows: [], changes: 1 },
    // act=2 用户：查 gid + 置位（管理组 gid<6 不改审核态，与单条同口径）
    { test: /SELECT gid FROM bbs_user WHERE uid = \?/, first: { gid: userGid } },
    { test: /UPDATE bbs_user SET ok = \? WHERE uid = \?/, rows: [], changes: 1 },
  ];
}
function makeEnv(opts: { postRow?: unknown | null; userGid?: number } = {}) {
  const { db, calls } = fakeD1Sql(rules(opts));
  return { env: { JWT_SECRET: SECRET, SITE_URL: 'http://localhost', DB: db, CACHE: fakeKv(), FILES: {} } as never, calls };
}
async function token() {
  return issueAdminToken(SECRET, 1, 0);
}
async function authHeaders(extra?: Record<string, string>) {
  return {
    cookie: `admin_at=${await token()}; csrf=t`,
    'x-csrf-token': 't',
    'content-type': 'application/json',
    ...extra,
  };
}
async function jsonOf(res: Response) {
  return (await res.json()) as { code: number; data?: Record<string, unknown> } & Record<string, unknown>;
}

beforeEach(() => l0Clear());

describe('批量内容审核（D2）', () => {
  it('act=0 主题通过：主题 + 首帖同步置位', async () => {
    const { env, calls } = makeEnv();
    const res = await app.request(
      '/api/admin/check/batch',
      { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ act: 0, ids: [1, 2], opt: 1 }) },
      env,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    expect(body.data).toMatchObject({ success: 2, failed: 0, remaining: 0 });
    expect(calls.some((c) => /UPDATE bbs_thread SET ok = \? WHERE tid = \?/.test(c.sql))).toBe(true);
    expect(calls.some((c) => /UPDATE bbs_post SET ok = \? WHERE tid = \? AND isfirst = 1/.test(c.sql))).toBe(true);
  });

  it('act=1 回帖通过：ok 0→1，posts+1 + 尾贴更新（lastpid/last_date/lastusername）', async () => {
    const { env, calls } = makeEnv({ postRow: { tid: 9, uid: 5, ok: 0, create_date: 1700000000 } });
    const res = await app.request(
      '/api/admin/check/batch',
      { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ act: 1, ids: [9], opt: 1 }) },
      env,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    expect(body.data).toMatchObject({ success: 1, failed: 0, remaining: 0 });
    expect(calls.some((c) => /UPDATE bbs_thread SET posts = posts \+ 1/.test(c.sql))).toBe(true);
    expect(calls.some((c) => /UPDATE bbs_thread SET lastpid = \?/.test(c.sql))).toBe(true);
  });

  it('act=1 回帖驳回：ok 1→-1，posts-1（不再重复扣）', async () => {
    const { env, calls } = makeEnv({ postRow: { tid: 9, uid: 5, ok: 1, create_date: 1700000000 } });
    const res = await app.request(
      '/api/admin/check/batch',
      { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ act: 1, ids: [9], opt: -1 }) },
      env,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    expect(body.data).toMatchObject({ success: 1, failed: 0, remaining: 0 });
    expect(calls.some((c) => /UPDATE bbs_thread SET posts = MAX\(0, posts - 1\)/.test(c.sql))).toBe(true);
  });

  it('act=1 回帖不存在：failed 计数', async () => {
    const { env } = makeEnv({ postRow: null });
    const res = await app.request(
      '/api/admin/check/batch',
      { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ act: 1, ids: [99], opt: 1 }) },
      env,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    expect(body.data).toMatchObject({ success: 0, failed: 1, remaining: 0 });
  });

  it('act=2 用户通过（普通会员 gid=101）', async () => {
    const { env, calls } = makeEnv({ userGid: 101 });
    const res = await app.request(
      '/api/admin/check/batch',
      { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ act: 2, ids: [5], opt: 1 }) },
      env,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    expect(body.data).toMatchObject({ success: 1, failed: 0, remaining: 0 });
    expect(calls.some((c) => /UPDATE bbs_user SET ok = \? WHERE uid = \?/.test(c.sql))).toBe(true);
  });

  it('act=2 管理组防护：gid<6 不改审核态，failed 计数且无 UPDATE', async () => {
    const { env, calls } = makeEnv({ userGid: 4 });
    const res = await app.request(
      '/api/admin/check/batch',
      { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ act: 2, ids: [40], opt: 1 }) },
      env,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    expect(body.data).toMatchObject({ success: 0, failed: 1, remaining: 0 });
    expect(calls.some((c) => /UPDATE bbs_user SET ok = \? WHERE uid = \?/.test(c.sql))).toBe(false);
  });

  it('remaining 续传：单请求只处理前 8 条（D1 预算上界）', async () => {
    const { env } = makeEnv();
    const res = await app.request(
      '/api/admin/check/batch',
      { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ act: 0, ids: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10], opt: 1 }) },
      env,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.OK);
    expect(body.data).toMatchObject({ success: 8, failed: 0, remaining: 2 });
  });

  it('参数校验：opt 非法（-2 真删不支持）', async () => {
    const { env } = makeEnv();
    const res = await app.request(
      '/api/admin/check/batch',
      { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ act: 0, ids: [1], opt: -2 }) },
      env,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.VALIDATION_ERROR);
  });

  it('参数校验：ids 为空', async () => {
    const { env } = makeEnv();
    const res = await app.request(
      '/api/admin/check/batch',
      { method: 'POST', headers: await authHeaders(), body: JSON.stringify({ act: 0, ids: [], opt: 1 }) },
      env,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.VALIDATION_ERROR);
  });

  it('CSRF 缺失：写操作拒绝', async () => {
    const { env } = makeEnv();
    const res = await app.request(
      '/api/admin/check/batch',
      { method: 'POST', headers: await authHeaders({ 'x-csrf-token': '' }), body: JSON.stringify({ act: 0, ids: [1], opt: 1 }) },
      env,
    );
    const body = await jsonOf(res);
    expect(body.code).toBe(Code.CSRF_FAILED);
  });
});
