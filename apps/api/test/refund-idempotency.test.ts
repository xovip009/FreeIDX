/**
 * A2 退款重复扣款回归：终态幂等 + 非 paid/fulfilled 拒绝 + 在途占位 + 通道幂等头 + 本地写失败可观测。
 * 全程离线：D1 用 fakeD1Sql 脚本化，通道 REST 用 mock fetch。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PayOrder, PaymentProvider } from '@freeidx/shared';
import { app } from '../src/index';
import { Cache, l0Clear } from '../src/core/cache';
import { D1b } from '../src/core/db';
import { issueRefund } from '../src/core/payment/orchestrator';
import { getProvider, registerProvider, resetProviders } from '../src/core/payment/registry';
import { registerPaypal } from '../src/extensions/paypal';
import { stripeProvider } from '../src/extensions/stripe';
import { issueAdminToken } from '../src/core/auth/admin';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';

const CACHE_RULES: SqlRule[] = [
  { test: /FROM bbs_cache/, first: null },
  { test: /REPLACE INTO bbs_cache/, rows: [] },
  { test: /DELETE FROM bbs_cache/, rows: [] },
  { test: /SELECT v FROM bbs_kv/, first: null },
];

function orderRow(status: string, providerRef = 'REF-1'): Record<string, unknown> {
  return {
    order_no: 'FI1', uid: 7, plan_id: 3, amount_cents: 1900, currency: 'CNY', status,
    provider: 'stripe', provider_ref: providerRef, created_date: 1, paid_date: 1, fulfilled_date: 1,
  };
}
function makeCore(rules: SqlRule[]) {
  const { db, calls } = fakeD1Sql([...CACHE_RULES, ...rules]);
  const d1b = new D1b(db as never);
  const cache = new Cache({ DB: db, CACHE: fakeKv(), SITE_URL: '' } as never, d1b);
  return { core: { db: d1b, cache }, calls };
}
const orderRule = (status: string | (() => string)): SqlRule => ({
  test: /FROM bbs_order WHERE order_no = \?/,
  first: () => orderRow(typeof status === 'function' ? status() : status),
});
function refundProvider(onRefund: () => void = () => undefined): PaymentProvider {
  return {
    id: 'stripe',
    capabilities: { currencies: ['CNY'], modes: ['redirect'], refund: true },
    async createCheckout() { return { mode: 'redirect' as const, url: 'https://pay.test/' }; },
    async verifyWebhook() { return null; },
    async refund() {
      onRefund();
      return { ok: true };
    },
  };
}

let origFetch: typeof globalThis.fetch;
beforeEach(() => {
  l0Clear();
  resetProviders();
  origFetch = globalThis.fetch;
});
afterEach(() => {
  globalThis.fetch = origFetch;
  vi.restoreAllMocks();
});

describe('issueRefund 终态守卫与在途占位', () => {
  it('已退款单 → 幂等成功，绝不再次调用通道', async () => {
    let refunds = 0;
    registerProvider(refundProvider(() => refunds++), { installed: 1, enable: 1 });
    const { core } = makeCore([orderRule('refunded')]);
    const r = await issueRefund(core, undefined, 'FI1', 1);
    expect(r.ok).toBe(true);
    expect(r.order?.status).toBe('refunded');
    expect(refunds).toBe(0);
  });

  it('非 paid/fulfilled（pending）→ 拒绝，绝不调用通道', async () => {
    let refunds = 0;
    registerProvider(refundProvider(() => refunds++), { installed: 1, enable: 1 });
    const { core } = makeCore([orderRule('pending')]);
    const r = await issueRefund(core, undefined, 'FI1', 1);
    expect(r).toMatchObject({ ok: false, reason: 'order.refundDenied' });
    expect(refunds).toBe(0);
  });

  it('重复调用：provider.refund 只执行 1 次（第二次命中终态幂等）', async () => {
    let refunds = 0;
    registerProvider(refundProvider(() => refunds++), { installed: 1, enable: 1 });
    let reads = 0;
    const { core } = makeCore([orderRule(() => (reads++ === 0 ? 'paid' : 'refunded'))]);
    const first = await issueRefund(core, undefined, 'FI1', 1);
    const second = await issueRefund(core, undefined, 'FI1', 2);
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(refunds).toBe(1);
  });

  it('在途占位生效：同订单已有在途标记时直接拒绝，不重复调用通道', async () => {
    let refunds = 0;
    registerProvider(refundProvider(() => refunds++), { installed: 1, enable: 1 });
    const { core } = makeCore([orderRule('paid')]);
    // 模拟另一 isolate/并发请求在通道调用前写入的占位
    await core.cache.set('refund:claim:FI1', { token: 'other', ts: 1 }, 120);
    const r = await issueRefund(core, undefined, 'FI1', 1);
    expect(r).toMatchObject({ ok: false, reason: 'order.refundDenied' });
    expect(refunds).toBe(0);
  });

  it('通道成功但本地回写失败 → 明确错误 + 日志，不静默吞掉且保留占位', async () => {
    let refunds = 0;
    registerProvider(refundProvider(() => refunds++), { installed: 1, enable: 1 });
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { core, calls } = makeCore([
      orderRule('paid'),
      { test: /UPDATE bbs_order SET status = \? WHERE order_no = \? AND status IN/, throws: 'D1 write failed' },
    ]);
    const r = await issueRefund(core, undefined, 'FI1', 1);
    expect(r).toMatchObject({ ok: false, reason: 'order.statusUpdateFailed' });
    expect(refunds).toBe(1);
    expect(err).toHaveBeenCalledWith(expect.stringContaining('refund state write failed after provider success order=FI1'));
    expect(calls.some((c) => /DELETE FROM bbs_cache/.test(c.sql))).toBe(false); // 占位保留，TTL 内不重试
  });
});

describe('通道侧幂等头', () => {
  const ORDER: PayOrder = { orderNo: 'FI1', uid: 7, planId: 3, amountCents: 1900, currency: 'USD', status: 'paid' };

  it('Stripe /v1/refunds 携带 Idempotency-Key: refund:<orderNo>', async () => {
    const calls: { url: string; headers: Record<string, string> }[] = [];
    globalThis.fetch = (async (u: string, init?: { headers?: Record<string, string> }) => {
      calls.push({ url: String(u), headers: init?.headers ?? {} });
      return { ok: true, json: async () => ({ id: 're_1' }) };
    }) as never;
    const r = await stripeProvider.refund!({ ...ORDER, providerRef: 'pi_123' } as PayOrder, { secretKey: 'sk_test' });
    expect(r).toEqual({ ok: true });
    expect(calls[0]!.url).toContain('/v1/refunds');
    expect(calls[0]!.headers['Idempotency-Key']).toBe('refund:FI1');
  });

  it('PayPal capture refund 携带 PayPal-Request-Id: refund-<orderNo>', async () => {
    registerPaypal();
    const calls: { url: string; headers: Record<string, string> }[] = [];
    globalThis.fetch = (async (u: string, init?: { headers?: Record<string, string> }) => {
      const url = String(u);
      calls.push({ url, headers: init?.headers ?? {} });
      if (url.includes('/v1/oauth2/token')) return { ok: true, json: async () => ({ access_token: 'tok' }) };
      if (url.includes('/v2/checkout/orders/')) {
        return { ok: true, json: async () => ({ purchase_units: [{ payments: { captures: [{ id: 'CAP1' }] } }] }) };
      }
      return { ok: true, json: async () => ({}) };
    }) as never;
    const provider = getProvider('paypal')!;
    const r = await provider.refund!({ ...ORDER, providerRef: 'ORDER-1' } as PayOrder, { clientId: 'id', clientSecret: 'secret' });
    expect(r).toEqual({ ok: true });
    expect(calls.some((c) => c.url.includes('/captures/CAP1/refund'))).toBe(true);
    const refundCall = calls.find((c) => c.url.includes('/captures/CAP1/refund'))!;
    expect(refundCall.headers['PayPal-Request-Id']).toBe('refund-FI1');
  });
});

describe('后台退款路由预校验', () => {
  const SETTING = JSON.stringify({ runlevel: 5, sitename: 'S', lang: 'zh-cn' });
  function envFor(rules: SqlRule[]) {
    const { db } = fakeD1Sql([
      { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: (p: readonly unknown[]) => (p[0] === 'setting' ? { v: SETTING } : { v: '{}' }) },
      ...CACHE_RULES,
      { test: /FROM bbs_forum ORDER BY/, rows: [] },
      { test: /FROM bbs_group/, rows: [] },
      { test: /FROM bbs_session WHERE sid/, first: (p: readonly unknown[]) => (Number(p[0]) === 0 ? null : { uid: 1, last_date: Math.floor(Date.now() / 1000) }) },
      { test: /FROM bbs_user WHERE uid = \?/, first: { uid: 1, gid: 1, token_version: 0 } },
      ...rules,
    ]);
    return { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost', JWT_SECRET: 'admin-jwt-secret' };
  }
  async function adminHeaders(): Promise<Record<string, string>> {
    const at = await issueAdminToken('admin-jwt-secret', 1, 0);
    return { 'content-type': 'application/json', cookie: `admin_at=${at}; csrf=t`, 'x-csrf-token': 't' };
  }

  it('pending 订单 → VALIDATION_ERROR，不触碰通道', async () => {
    let refunds = 0;
    registerProvider(refundProvider(() => refunds++), { installed: 1, enable: 1 });
    const res = await app.request(
      '/api/admin/orders/FI1/refund',
      { method: 'POST', headers: await adminHeaders() },
      envFor([orderRule('pending')]) as never,
    );
    const body = (await res.json()) as { code: number };
    expect(body.code).not.toBe(0);
    expect(refunds).toBe(0);
  });

  it('已退款订单 → 幂等成功，不触碰通道', async () => {
    let refunds = 0;
    registerProvider(refundProvider(() => refunds++), { installed: 1, enable: 1 });
    const res = await app.request(
      '/api/admin/orders/FI1/refund',
      { method: 'POST', headers: await adminHeaders() },
      envFor([orderRule('refunded')]) as never,
    );
    const body = (await res.json()) as { code: number };
    expect(body.code).toBe(0);
    expect(refunds).toBe(0);
  });
});
