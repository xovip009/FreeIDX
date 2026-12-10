/** B1-B4 后台治理：举报闭环通知 / 结构化词库 CRUD / 角色管理 / 统一工作台 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeR2, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';

const SECRET = 'test-admin-secret-governance';
const ADMIN = { uid: 2, gid: 1, username: 'admin', avatar: 0, password: 'x', salt: '', token_version: 0, email: 'a@b.c' };

function baseRules(): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /SELECT gid,token_version FROM bbs_user WHERE uid = \?/, first: ADMIN },
    { test: /FROM bbs_user WHERE uid = \?/, first: ADMIN },
    { test: /FROM bbs_session WHERE sid/, first: { uid: 2, last_date: Math.floor(Date.now() / 1000) } },
    { test: /FROM bbs_group/, rows: [{ gid: 1, allowattach: 1 }] },
  ];
}

function makeEnv(over: SqlRule[] = []) {
  const { db, calls } = fakeD1Sql([...over, ...baseRules()]);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost', JWT_SECRET: SECRET } as never, calls };
}
const adminHeaders = async (): Promise<HeadersInit> => ({
  cookie: `admin_at=${await issueAdminToken(SECRET, 2, 0)}; csrf=t; sid=s2`,
  'x-csrf-token': 't',
  'content-type': 'application/json',
});
async function jsonOf(res: Response) { return (await res.json()) as { code: number; data?: Record<string, unknown> }; }
beforeEach(() => l0Clear());

describe('B1 举报处理闭环', () => {
  it('受理后写 handle_* 并通知举报人', async () => {
    const { env, calls } = makeEnv([
      { test: /SELECT id,uid,tid,fid,notify_status FROM bbs_report/, first: { id: 3, uid: 7, tid: 9, notify_status: 0 } },
      { test: /UPDATE bbs_report SET status/, rows: [], changes: 1 },
      { test: /INSERT INTO bbs_notice/, first: { nid: 1 }, rows: [], changes: 1 },
    ]);
    const res = await app.request('/api/admin/moderation/reports/3/handle', {
      method: 'POST', headers: await adminHeaders(), body: JSON.stringify({ status: 1, note: 'ok' }),
    }, env);
    expect((await jsonOf(res)).code).toBe(Code.OK);
    expect(calls.some((c) => /UPDATE bbs_report SET status/.test(c.sql))).toBe(true);
    expect(calls.some((c) => /INSERT INTO bbs_notice/.test(c.sql))).toBe(true);
  });
});

describe('B2 结构化词库 CRUD + 命中日志', () => {
  it('列表/新增/启停/删除均可达，写后重建 KV 读缓存', async () => {
    const { env, calls } = makeEnv([
      { test: /COUNT\(\*\) AS c FROM bbs_sensitive_word/, first: { c: 1 } },
      { test: /SELECT id,word,level,enabled,note,operator_uid,create_date,update_date FROM bbs_sensitive_word/, rows: [{ id: 5, word: 'bad', level: 1, enabled: 1, note: '' }] },
      { test: /SELECT word FROM bbs_sensitive_word WHERE enabled = 1/, rows: [{ word: 'bad' }] },
      { test: /INSERT OR IGNORE INTO bbs_sensitive_word/, rows: [], changes: 1 },
      { test: /UPDATE bbs_sensitive_word SET/, rows: [], changes: 1 },
      { test: /DELETE FROM bbs_sensitive_word/, rows: [], changes: 1 },
      { test: /REPLACE INTO bbs_kv/, rows: [] },
      { test: /SELECT COUNT\(\*\) AS c FROM bbs_sensitive_hit/, first: { c: 0 } },
      { test: /SELECT id,word,uid,scene,tid,create_date FROM bbs_sensitive_hit/, rows: [] },
    ]);
    const h = await adminHeaders();
    const list = await jsonOf(await app.request('/api/admin/moderation/words/v2', { headers: h }, env));
    expect(list.code).toBe(Code.OK);
    expect((list.data?.list as unknown[]).length).toBe(1);

    const create = await jsonOf(await app.request('/api/admin/moderation/words/v2', {
      method: 'POST', headers: h, body: JSON.stringify({ word: ' bad ', level: 2, note: 'note' }),
    }, env));
    expect(create.code).toBe(Code.OK);
    expect(calls.some((c) => /REPLACE INTO bbs_kv/.test(c.sql))).toBe(true);

    expect((await jsonOf(await app.request('/api/admin/moderation/words/v2/5', {
      method: 'PUT', headers: h, body: JSON.stringify({ enabled: 0 }),
    }, env))).code).toBe(Code.OK);
    expect((await jsonOf(await app.request('/api/admin/moderation/words/v2/5', {
      method: 'DELETE', headers: h,
    }, env))).code).toBe(Code.OK);

    const hits = await jsonOf(await app.request('/api/admin/moderation/words/hits', { headers: h }, env));
    expect(hits.code).toBe(Code.OK);
  });
});

describe('B3 后台角色管理', () => {
  it('超管可授权/启停/撤销；列表返回角色行', async () => {
    const { env } = makeEnv([
      { test: /FROM bbs_staff_role s LEFT JOIN/, rows: [{ id: 1, uid: 9, username: 'u9', role: 'moderator', fid: 3, status: 1, operator_uid: 2, create_date: 1 }] },
      { test: /SELECT uid FROM bbs_user WHERE uid = \?/, first: { uid: 9 } },
      { test: /SELECT fid FROM bbs_forum WHERE fid = \?/, first: { fid: 3 } },
      { test: /INSERT OR IGNORE INTO bbs_staff_role/, rows: [], changes: 1 },
      { test: /UPDATE bbs_staff_role SET status/, rows: [], changes: 1 },
      { test: /DELETE FROM bbs_staff_role/, rows: [], changes: 1 },
    ]);
    const h = await adminHeaders();
    expect((await jsonOf(await app.request('/api/admin/staff', { headers: h }, env))).code).toBe(Code.OK);
    expect((await jsonOf(await app.request('/api/admin/staff', {
      method: 'POST', headers: h, body: JSON.stringify({ uid: 9, role: 'moderator', fid: 3 }),
    }, env))).code).toBe(Code.OK);
    expect((await jsonOf(await app.request('/api/admin/staff/1/status', {
      method: 'PUT', headers: h, body: JSON.stringify({ status: 0 }),
    }, env))).code).toBe(Code.OK);
    expect((await jsonOf(await app.request('/api/admin/staff/1', { method: 'DELETE', headers: h }, env))).code).toBe(Code.OK);
  });
});

describe('BUG 修复回归：RBAC 作用域', () => {
  it('全站 ops（fid=0）不得进角色管理，阻断自我提权', async () => {
    // admin_at 的 uid=2（与 baseRules 的 gid=1 用户同 uid），但 staff_role 把该 uid 识别为全站 ops。
    // 关键：adminGuard 按 role 注入 isGidAdmin=false，staff 管理只认 isGidAdmin。
    const { env } = makeEnv([
      { test: /SELECT gid,token_version FROM bbs_user WHERE uid = \?/, first: { gid: 4, token_version: 0 } },
      { test: /SELECT fid FROM bbs_staff_role WHERE uid = \?/, rows: [{ fid: 0 }] },
    ]);
    const h = await adminHeaders();
    for (const [path, init] of [
      ['/api/admin/staff', {}],
      ['/api/admin/staff', { method: 'POST', body: JSON.stringify({ uid: 2, role: 'super', fid: 0 }) }],
    ] as const) {
      const res = await app.request(path, { headers: h, ...init }, env);
      expect(res.status).toBe(403);
    }
  });

  it('版主（fid=3）查举报只返回授权版块，且不能处理非授权版块举报', async () => {
    const { env } = makeEnv([
      { test: /SELECT gid,token_version FROM bbs_user WHERE uid = \?/, first: { gid: 4, token_version: 0 } },
      { test: /SELECT fid FROM bbs_staff_role WHERE uid = \?/, rows: [{ fid: 3 }] },
      { test: /FROM bbs_report r/, rows: [] },
      { test: /SELECT id,uid,tid,fid,notify_status FROM bbs_report/, first: { id: 9, uid: 7, tid: 4, fid: 99, notify_status: 0 } },
    ]);
    const h = await adminHeaders();
    const list = await app.request('/api/admin/moderation/reports', { headers: h }, env);
    expect(list.status).toBe(200);
    const body = await jsonOf(list);
    expect(body.data?.list).toEqual([]);
    // 举报属 fid=99，版主仅授权 fid=3 → 403
    const handle = await app.request('/api/admin/moderation/reports/9/handle', {
      method: 'POST', headers: h, body: JSON.stringify({ status: 1 }),
    }, env);
    expect(handle.status).toBe(403);
  });
});

describe('B4 统一审核工作台', () => {
  it('版主（fid=3）只见授权版块，用户队列不返回（A4 作用域复查）', async () => {
    const { env, calls } = makeEnv([
      { test: /SELECT gid,token_version FROM bbs_user WHERE uid = \?/, first: { gid: 4, token_version: 0 } },
      { test: /SELECT fid FROM bbs_staff_role WHERE uid = \?/, rows: [{ fid: 3 }] },
      { test: /SELECT tid AS id,fid,subject AS summary/, rows: [{ id: 11, fid: 1, summary: 'thread', status: 0, create_date: 300 }] },
      { test: /SELECT p\.pid AS id/, rows: [{ id: 12, fid: 1, summary: 'post', status: 0, create_date: 200 }] },
      { test: /SELECT r\.id,r\.fid,r\.reason/, rows: [{ id: 14, fid: 1, reason: 'spam', status: 0, summary: 'subject', create_date: 400 }] },
    ]);
    const body = await jsonOf(await app.request('/api/admin/workbench?kind=all', { headers: await adminHeaders() }, env));
    expect(body.code).toBe(Code.OK);
    // fake-D1 的 rows 规则不执行 WHERE，不能靠返回集断言过滤；改查 SQL 与绑定参数（真实 D1 由条件收口）
    const fidScoped = calls.filter((x) => /FROM bbs_thread WHERE ok|FROM bbs_post p JOIN|FROM bbs_report r LEFT/.test(x.sql));
    expect(fidScoped.length).toBe(3);
    expect(fidScoped.every((x) => x.sql.includes('fid IN (?)') && x.params.includes(3))).toBe(true);
    expect(calls.some((x) => x.sql.includes('FROM bbs_user WHERE ok = 0'))).toBe(false);
  });

  it('聚合四队列并按时间倒序合并', async () => {
    const { env } = makeEnv([
      { test: /SELECT tid AS id,fid,subject AS summary/, rows: [{ id: 11, fid: 1, summary: 'thread', status: 0, create_date: 300 }] },
      { test: /SELECT p\.pid AS id/, rows: [{ id: 12, fid: 1, summary: 'post', status: 0, create_date: 200 }] },
      { test: /SELECT uid AS id,0 AS fid/, rows: [{ id: 13, fid: 0, summary: 'user', status: 0, create_date: 100 }] },
      { test: /SELECT r\.id,r\.fid,r\.reason/, rows: [{ id: 14, fid: 1, reason: 'spam', status: 0, summary: 'subject', create_date: 400 }] },
    ]);
    const body = await jsonOf(await app.request('/api/admin/workbench?kind=all', { headers: await adminHeaders() }, env));
    expect(body.code).toBe(Code.OK);
    const list = body.data?.list as { kind: string; create_date: number }[];
    expect(list.length).toBe(4);
    expect(list[0]!.create_date).toBe(400);
  });
});

describe('C1 存量附件中尺寸回填端点', () => {
  it('未授权访问 → -3；管理员拉取缺失列表按 aid 游标推进', async () => {
    const { env } = makeEnv();
    const denied = await jsonOf(await app.request('/api/admin/attach/wide/pending', {}, env));
    expect(denied.code).toBe(Code.NO_PERMISSION);

    const { db, calls } = fakeD1Sql([
      { test: /SELECT aid,filename FROM bbs_attach WHERE aid \> \?/, rows: [{ aid: 5 }, { aid: 6 }] },
      ...baseRules(),
    ]);
    const bucket = fakeR2();
    const e = { DB: db, CACHE: fakeKv(), FILES: bucket, SITE_URL: 'http://localhost', JWT_SECRET: SECRET } as never;
    const body = await jsonOf(await app.request('/api/admin/attach/wide/pending?cursor=4&limit=20', { headers: await adminHeaders() }, e));
    expect(body.code).toBe(Code.OK);
    expect(calls.some((x) => /SELECT aid,filename FROM bbs_attach/.test(x.sql))).toBe(true);
    expect(Array.isArray(body.data?.list)).toBe(true);
  });

  it('写入非法 WebP 或不存在附件 → ok:false，不落 R2', async () => {
    const { db } = fakeD1Sql([
      { test: /SELECT aid FROM bbs_attach WHERE aid = \? AND isimage = 1/, first: null },
      ...baseRules(),
    ]);
    const bucket = fakeR2();
    const e = { DB: db, CACHE: fakeKv(), FILES: bucket, SITE_URL: 'http://localhost', JWT_SECRET: SECRET } as never;
    const bad = await jsonOf(await app.request('/api/admin/attach/wide', {
      method: 'POST', headers: await adminHeaders(), body: JSON.stringify({ aid: 9, wide: btoa('not-webp') }),
    }, e));
    expect(bad.code).toBe(Code.OK);
    expect(bad.data?.ok).toBe(false);
    expect(bucket.store.size).toBe(0);
  });
});
