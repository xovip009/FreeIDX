/**
 * A3 PayPal 部分退款回归：退款类 webhook 事件必须携带 amountCents，
 * 并与 core/payment/orchestrator 串联验证「部分退款仅记录 / 全额退款回收权益」。
 * 全程离线：verify-webhook-signature 与 token 用 mock fetch。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Cache, l0Clear } from '../src/core/cache';
import { D1b } from '../src/core/db';
import { applyProviderEvent } from '../src/core/payment/orchestrator';
import { getProvider, resetProviders } from '../src/core/payment/registry';
import { registerPaypal } from '../src/extensions/paypal';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';

const CACHE_RULES: SqlRule[] = [
  { test: /FROM bbs_cache/, first: null },
  { test: /REPLACE INTO bbs_cache/, rows: [] },
  { test: /DELETE FROM bbs_cache/, rows: [] },
];

function makeCore(rules: SqlRule[]) {
  const { db, calls } = fakeD1Sql([...CACHE_RULES, ...rules]);
  const d1b = new D1b(db as never);
  const cache = new Cache({ DB: db, CACHE: fakeKv(), SITE_URL: '' } as never, d1b);
  return { core: { db: d1b, cache }, calls };
}

/** 事件 resource：capture id + 站内订单号 + 退款金额 + PayPal 订单 id */
function captureResource(value: string, eventType = 'PAYMENT.CAPTURE.REFUNDED') {
  return {
    event_type: eventType,
    resource: {
      id: 'CAP-1',
      custom_id: 'FI1',
      amount: { value, currency_code: 'USD' },
      supplementary_data: { related_ids: { order: 'ORDER-1' } },
    },
  };
}

let origFetch: typeof globalThis.fetch;
beforeEach(() => {
  l0Clear();
  resetProviders();
  registerPaypal();
  origFetch = globalThis.fetch;
  // token + verify-webhook-signature 恒成功，使测试聚焦于事件映射本身
  globalThis.fetch = (async (u: string) => {
    const url = String(u);
    if (url.includes('/v1/oauth2/token')) return { ok: true, json: async () => ({ access_token: 'tok' }) };
    if (url.includes('/v1/notifications/verify-webhook-signature')) {
      return { ok: true, json: async () => ({ verification_status: 'SUCCESS' }) };
    }
    throw new Error('unexpected fetch: ' + url);
  }) as never;
});
afterEach(() => {
  globalThis.fetch = origFetch;
});

describe('PayPal 事件映射', () => {
  const cfg = { webhookId: 'WH1', clientId: 'id', clientSecret: 'secret' };
  const call = (body: unknown) => new Request('https://api.test/paypal/webhook', { method: 'POST', body: JSON.stringify(body) });

  it('PAYMENT.CAPTURE.REFUNDED → refunded + amountCents（部分退款额）', async () => {
    const provider = getProvider('paypal')!;
    const ev = await provider.verifyWebhook!(call(captureResource('7.00')), cfg);
    expect(ev).toMatchObject({ providerRef: 'ORDER-1', orderNo: 'FI1', status: 'refunded', amountCents: 700 });
  });

  it('PAYMENT.CAPTURE.REVERSED → refunded + amountCents（全额退款额）', async () => {
    const provider = getProvider('paypal')!;
    const ev = await provider.verifyWebhook!(call(captureResource('19.00', 'PAYMENT.CAPTURE.REVERSED')), cfg);
    expect(ev).toMatchObject({ status: 'refunded', amountCents: 1900 });
  });

  it('PAYMENT.CAPTURE.COMPLETED → paid + amountCents（回归：原有正常映射不受影响）', async () => {
    const provider = getProvider('paypal')!;
    const ev = await provider.verifyWebhook!(call(captureResource('19.00', 'PAYMENT.CAPTURE.COMPLETED')), cfg);
    expect(ev).toMatchObject({ status: 'paid', amountCents: 1900 });
  });
});

describe('退款事件 → 状态机串联', () => {
  const byRef: SqlRule = {
    test: /FROM bbs_order WHERE provider_ref = \?/,
    first: () => ({
      order_no: 'FI1', uid: 7, plan_id: 3, amount_cents: 1900, currency: 'USD', status: 'fulfilled',
      provider: 'paypal', provider_ref: 'ORDER-1', created_date: 1, paid_date: 1, fulfilled_date: 1,
      plan_duration_days: 30, plan_credits: 0, plan_gid: 0,
    }),
  };
  let reads = 0;
  const byNo: SqlRule = {
    test: /FROM bbs_order WHERE order_no = \?/,
    first: () => ({
      order_no: 'FI1', uid: 7, plan_id: 3, amount_cents: 1900, currency: 'USD',
      status: reads++ === 0 ? 'fulfilled' : 'refunded', provider: 'paypal', provider_ref: 'ORDER-1',
      created_date: 1, paid_date: 1, fulfilled_date: 1, plan_duration_days: 30, plan_credits: 0, plan_gid: 0,
    }),
  };
  beforeEach(() => { reads = 0; });

  it('部分退款（7.00 < 19.00）→ ignored，不回收权益', async () => {
    const { core, calls } = makeCore([byRef, byNo]);
    const out = await applyProviderEvent(
      core,
      { providerRef: 'ORDER-1', orderNo: 'FI1', status: 'refunded', amountCents: 700 },
      1,
    );
    expect(out).toMatchObject({ handled: true, action: 'ignored', orderNo: 'FI1' });
    expect(calls.some((c) => /UPDATE bbs_order SET status = \?/.test(c.sql))).toBe(false);
  });

  it('全额退款（19.00）→ refunded，回收权益并落终态', async () => {
    const { core, calls } = makeCore([
      byRef,
      byNo,
      { test: /UPDATE bbs_order SET status = \? WHERE order_no = \? AND status IN/, rows: [], changes: 1 },
      { test: /UPDATE bbs_user SET vip_expire_at = MAX\(0, vip_expire_at - \?\)/, rows: [] },
      { test: /UPDATE bbs_user SET gid = vip_from_gid/, rows: [] },
    ]);
    const out = await applyProviderEvent(
      core,
      { providerRef: 'ORDER-1', orderNo: 'FI1', status: 'refunded', amountCents: 1900 },
      1,
    );
    expect(out).toMatchObject({ handled: true, action: 'refunded', orderNo: 'FI1' });
    expect(calls.some((c) => /UPDATE bbs_order SET status = \? WHERE order_no = \? AND status IN/.test(c.sql))).toBe(true);
    // 权益回收额度：按订单快照的 30 天等额扣回 VIP（不是全额/随意值）
    const vip = calls.find((c) => /UPDATE bbs_user SET vip_expire_at = MAX\(0, vip_expire_at - \?\)/.test(c.sql));
    expect(Number(vip?.params[0])).toBe(30 * 86400);
  });

  it('退款事件缺 amountCents（旧通道）→ 与全额同样回收（兼容既有语义）', async () => {
    const { core } = makeCore([
      byRef,
      byNo,
      { test: /UPDATE bbs_order SET status = \? WHERE order_no = \? AND status IN/, rows: [], changes: 1 },
      { test: /UPDATE bbs_user SET vip_expire_at = MAX\(0, vip_expire_at - \?\)/, rows: [] },
      { test: /UPDATE bbs_user SET gid = vip_from_gid/, rows: [] },
    ]);
    const out = await applyProviderEvent(core, { providerRef: 'ORDER-1', orderNo: 'FI1', status: 'refunded' }, 1);
    expect(out).toMatchObject({ action: 'refunded' });
  });
});
