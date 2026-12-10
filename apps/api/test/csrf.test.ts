/**
 * T2-3 CSRF 双提交：GET 发 cookie；非 GET 校验 X-CSRF-Token 一致性；/api/auth/* 豁免。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { l0Clear } from '../src/core/cache';
import { fakeD1Sql, fakeKv } from './helpers/fake-d1';

const SETTING = JSON.stringify({ runlevel: 5, sitename: 'S', brief: 'b', url: 'http://localhost' });

function envFor() {
  const fake = fakeD1Sql([
    { test: /FROM bbs_kv/, first: { v: SETTING } },
    { test: /bbs_cache/, first: null },
  ]);
  return { env: { DB: fake.db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' }, calls: fake.calls };
}

async function code(res: Response): Promise<number> {
  return ((await res.json()) as { code: number }).code;
}

beforeEach(() => l0Clear());

describe('csrf double-submit', () => {
  it('GET /api 下发 csrf cookie（非 HttpOnly、SameSite=Lax）', async () => {
    const res = await app.request('/api/health', {}, envFor().env as never);
    expect(res.status).toBe(200);
    const sc = res.headers.get('set-cookie') ?? '';
    expect(sc).toMatch(/csrf=[0-9a-f]{32}/);
    expect(sc).toContain('SameSite=Lax');
    expect(sc).not.toContain('HttpOnly');
  });

  it('非 GET 无凭证 → CSRF_FAILED(-6)', async () => {
    const res = await app.request('/api/threads', { method: 'POST' }, envFor().env as never);
    expect(await code(res)).toBe(-6);
  });

  it('D2 插件写路由 /ai/chat 同样纳入 CSRF（无令牌 → -6）', async () => {
    const res = await app.request('/ai/chat', { method: 'POST' }, envFor().env as never);
    expect(await code(res)).toBe(-6);
  });

  it('cookie 与头一致 → 放行（越过 CSRF，进入写路由后因未登录 -1）', async () => {
    const token = 'a'.repeat(32);
    const res = await app.request('/api/threads', {
      method: 'POST',
      headers: { cookie: `csrf=${token}`, 'X-CSRF-Token': token },
    }, envFor().env as never);
    expect(await code(res)).toBe(-1);
  });

  it('不一致 → -6', async () => {
    const res = await app.request('/api/posts/1', {
      method: 'PUT',
      headers: { cookie: 'csrf=aaaa', 'X-CSRF-Token': 'bbbb' },
    }, envFor().env as never);
    expect(await code(res)).toBe(-6);
  });

  it('有 cookie 但缺头 → -6（无头脚本请求被拒）', async () => {
    const res = await app.request('/api/posts/1', {
      method: 'DELETE',
      headers: { cookie: 'csrf=aaaa' },
    }, envFor().env as never);
    expect(await code(res)).toBe(-6);
  });

  it('/api/auth/* 游客认证链豁免（login/register/email-code/password-reset/mfa-verify）', async () => {
    // 逐端点验证：无 CSRF 凭证也应进入路由（而非 -6）；断言「不是 -6」即可，
    // 具体业务码由各路由自身参数校验决定（避免依赖下游 fake-D1 规则）。
    const cases = [
      ['/api/auth/login', {}],
      ['/api/auth/register', {}],
      ['/api/auth/email-code', { scene: 'register', email: '' }],
      ['/api/auth/password-reset/request', { email: '' }],
      ['/api/auth/password-reset/confirm', { email: '', token: '', password: '' }],
      ['/api/auth/mfa/verify', { ticket: '', code: '' }],
      ['/api/auth/admin-token', {}],
    ] as const;
    for (const [path, body] of cases) {
      const res = await app.request(
        path,
        { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) },
        envFor().env as never,
      );
      expect(await code(res), `${path} 应豁免 CSRF`).not.toBe(Code.CSRF_FAILED);
    }
  });

  it('A1：MFA 管理端点与 logout 是登录态写操作，无 CSRF 凭证 → -6', async () => {
    for (const [path, method] of [
      ['/api/auth/mfa/setup', 'POST'],
      ['/api/auth/mfa/enable', 'POST'],
      ['/api/auth/mfa/disable', 'POST'],
      ['/api/auth/logout', 'DELETE'],
    ] as const) {
      const res = await app.request(
        path,
        { method, headers: { 'content-type': 'application/json' }, body: method === 'POST' ? '{}' : undefined },
        envFor().env as never,
      );
      expect(await code(res), `${path} 必须校验 CSRF`).toBe(Code.CSRF_FAILED);
    }
  });

  it('A1：MFA 管理端点凭证一致 → 越过 CSRF 进入路由（未登录 -1）', async () => {
    const token = 'a'.repeat(32);
    const res = await app.request(
      '/api/auth/mfa/setup',
      { method: 'POST', headers: { cookie: `csrf=${token}`, 'X-CSRF-Token': token, 'content-type': 'application/json' }, body: '{}' },
      envFor().env as never,
    );
    expect(await code(res)).toBe(Code.NOT_LOGIN);
  });
});
