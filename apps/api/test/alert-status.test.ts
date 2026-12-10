/** C2 告警状态自查端点：通道判定、secret 掩码、最近告警摘要 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';

const SECRET = 'test-admin-secret-alert-status';
const ADMIN = { uid: 2, gid: 1, username: 'admin', avatar: 0, password: 'x', salt: '', token_version: 0, email: 'a@b.c' };

function baseRules(): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv/, first: null },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /SELECT gid,token_version FROM bbs_user WHERE uid = \?/, first: ADMIN },
    { test: /FROM bbs_user WHERE uid = \?/, first: ADMIN },
    { test: /FROM bbs_session WHERE sid/, first: { uid: 2, last_date: Math.floor(Date.now() / 1000) } },
    { test: /FROM bbs_group/, rows: [{ gid: 1 }] },
    // 邮件池配置与 secret：默认空池
    { test: /FROM bbs_kv WHERE k IN \(/, rows: [] },
  ];
}

function makeEnv(extra: SqlRule[] = [], secrets: Record<string, string> = {}) {
  const { db } = fakeD1Sql([...extra, ...baseRules()]);
  return {
    env: {
      DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost', JWT_SECRET: SECRET, ...secrets,
    } as never,
  };
}
const adminHeaders = async (): Promise<HeadersInit> => ({
  cookie: `admin_at=${await issueAdminToken(SECRET, 2, 0)}; csrf=t; sid=s2`,
  'x-csrf-token': 't',
});
async function jsonOf(res: Response) {
  return (await res.json()) as { code: number; data?: Record<string, unknown> };
}
beforeEach(() => l0Clear());

describe('/api/admin/alert-status', () => {
  it('未配置任何通道 → channel=kv-only，不回显任何 secret', async () => {
    const { env } = makeEnv();
    const res = await app.request('/api/admin/alert-status', { headers: await adminHeaders() }, env);
    const text = await res.text();
    const body = JSON.parse(text) as { code: number; data?: Record<string, unknown> };
    expect(body.code).toBe(0);
    expect(body.data?.channel).toBe('kv-only');
    expect(body.data?.recipients).toBe(0);
    expect(body.data?.webhookConfigured).toBe(false);
    expect(body.data?.mailAccounts).toBe(0);
    expect(text).not.toContain('ALERT_EMAIL_TO');
  });

  it('配置收件人但无邮件账号 → 仍 kv-only，收件人只回掩码', async () => {
    const { env } = makeEnv([], { ALERT_EMAIL_TO: 'admin@example.com' });
    const res = await app.request('/api/admin/alert-status', { headers: await adminHeaders() }, env);
    const body = await jsonOf(res);
    expect(body.data?.channel).toBe('kv-only');
    expect(body.data?.recipients).toBe(1);
    expect(body.data?.maskedRecipient).toBe('a***@example.com');
    const text = JSON.stringify(body);
    expect(text).not.toContain('admin@example.com'); // 原文不回显
  });

  it('webhook 配置 → channel=webhook（无邮件账号时）', async () => {
    const { env } = makeEnv([], { ALERT_WEBHOOK_URL: 'https://hooks.example.com/x' });
    const res = await app.request('/api/admin/alert-status', { headers: await adminHeaders() }, env);
    const body = await jsonOf(res);
    expect(body.data?.channel).toBe('webhook');
    expect(body.data?.webhookConfigured).toBe(true);
    expect(JSON.stringify(body)).not.toContain('hooks.example.com'); // URL 不回显
  });

  it('最近告警只回摘要字段，不回整段 body', async () => {
    const record = {
      at: 1234, window: '5m', channel: 'email', sent: 2, breaches: [{ kind: 'unhandled', value: 30, threshold: 20 }],
      metrics: { unhandled: 30, slow: 0 }, subject: '告警标题', text: '很长的正文',
    };
    const { env } = makeEnv([
      {
        test: /SELECT v FROM bbs_kv WHERE k = \?/,
        first: (p: readonly unknown[]) =>
          String(p[0]) === 'alert:last:5m' ? { v: JSON.stringify(record) } : null,
      },
    ]);
    const res = await app.request('/api/admin/alert-status', { headers: await adminHeaders() }, env);
    const body = await jsonOf(res);
    const last = body.data?.last5m as Record<string, unknown>;
    expect(last).toMatchObject({ at: 1234, window: '5m', channel: 'email', sent: 2, breaches: 1 });
    expect(JSON.stringify(body)).not.toContain('很长的正文');
    expect(JSON.stringify(body)).not.toContain('告警标题');
  });

  it('未登录 / 非管理员无法访问（adminGuard 覆盖）', async () => {
    const { env } = makeEnv();
    const res = await app.request('/api/admin/alert-status', {}, env);
    expect(res.status).not.toBe(200);
  });
});
