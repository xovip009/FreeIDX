/**
 * F3 后台高危写审计：破坏性 + 改积分/配置/封禁/改组等非删除写均须落 bbs_admin_action_audit；
 * 普通查询类 POST 不记；敏感 query 参数脱敏；审计写失败不阻断主流程。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';

const SECRET = 'test-secret';
const SETTING = JSON.stringify({ runlevel: 5, sitename: 'F', url: 'http://localhost', forum_orderby: 0, update_views_on: 1, upload_max_size: 1048576, lang: 'zh-cn' });

interface Env { JWT_SECRET: string; ADMIN_JWT_SECRET: string; SITE_URL: string; DB: unknown; CACHE: unknown; FILES: unknown }

function makeEnv(rules: SqlRule[], auditRule: SqlRule = { test: /INSERT INTO bbs_admin_action_audit/, rows: [] }): { env: Env; calls: { sql: string; params: readonly unknown[] }[] } {
  const base: SqlRule[] = [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: SETTING } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /SELECT gid,token_version FROM bbs_user WHERE uid = \?/, first: { gid: 1, token_version: 0 } },
    auditRule,
  ];
  const { db, calls } = fakeD1Sql([...base, ...rules]);
  return { env: { JWT_SECRET: SECRET, ADMIN_JWT_SECRET: SECRET, SITE_URL: 'http://localhost', DB: db, CACHE: fakeKv(), FILES: {} }, calls };
}

async function postAudit(e: Env, path: string): Promise<void> {
  const tok = await issueAdminToken(SECRET, 1, 0);
  await app.request(path, {
    method: 'POST',
    headers: { cookie: `admin_at=${tok}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' },
    body: '{}',
  }, e as never);
}

const auditCalls = (calls: { sql: string }[]): { sql: string; params: readonly unknown[] }[] =>
  calls.filter((x) => /INSERT INTO bbs_admin_action_audit/.test(x.sql)) as { sql: string; params: readonly unknown[] }[];

beforeEach(() => l0Clear());

describe('adminActionAudit（F3 高危非删除写）', () => {
  it.each([
    '/api/admin/points/adjust',
    '/api/admin/setting',
    '/api/admin/email-setting',
    '/api/admin/users/7/ban',
    '/api/admin/users/7',
    '/api/admin/groups/2',
    '/api/admin/staff/3',
    '/api/admin/v/setting',
    '/api/admin/vip/plans/4',
    '/api/admin/mcp/tokens/5',
    '/api/admin/check/batch',
    '/api/admin/forums/1/icon',
    '/api/admin/cache/clear',
  ])('高危写 %s 落审计', async (path) => {
    const { env, calls } = makeEnv([]);
    await postAudit(env, path);
    const rows = auditCalls(calls);
    expect(rows.length).toBe(1);
    expect(String(rows[0]!.params[2])).toBe(path);
  });

  it('订单结算（高危非删除写）落审计', async () => {
    const order = { order_no: 'NO1', uid: 1, status: 'paid', provider: 'card' };
    const { env, calls } = makeEnv([
      { test: /FROM bbs_order WHERE order_no = \?/, first: order },
      { test: /FROM bbs_vip_plan WHERE id = \?/, first: null },
    ]);
    await postAudit(env, '/api/admin/orders/NO1/settle');
    expect(auditCalls(calls).length).toBe(1);
  });

  it('普通查询类 POST 不落审计', async () => {
    const { env, calls } = makeEnv([]);
    await postAudit(env, '/api/admin/ai/test');
    expect(auditCalls(calls).length).toBe(0);
  });

  it('敏感 query 参数脱敏后再入库', async () => {
    const { env, calls } = makeEnv([]);
    await postAudit(env, '/api/admin/points/adjust?token=abc123&uid=7');
    const rows = auditCalls(calls);
    expect(rows.length).toBe(1);
    expect(String(rows[0]!.params[3])).not.toContain('abc123');
    expect(String(rows[0]!.params[3])).toContain('[redacted]');
  });

  it('审计写失败不阻断主流程', async () => {
    const { env } = makeEnv([], { test: /INSERT INTO bbs_admin_action_audit/, throws: 'audit down' });
    const tok = await issueAdminToken(SECRET, 1, 0);
    const res = await app.request('/api/admin/ai/test', {
      method: 'POST',
      headers: { cookie: `admin_at=${tok}; csrf=t`, 'content-type': 'application/json', 'x-csrf-token': 't' },
      body: '{}',
    }, env as never);
    expect(res.status).not.toBe(500);
  });
});
