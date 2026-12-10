/**
 * A6 卡密悬挂单回归：redeemDirect 建单后必须先写 claim: 占位，
 * markPaid 失败时订单仍可由 reconcileCardOrders 按卡表记录补发。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Cache, l0Clear } from '../src/core/cache';
import { D1b } from '../src/core/db';
import { reconcileCardOrders } from '../src/core/payment/orchestrator';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';

const SETTING = JSON.stringify({ runlevel: 5, sitename: 'S', lang: 'zh-cn' });
const GROUP = { gid: 1, name: 'a', creditsfrom: 0, creditsto: 0, allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1, allowtop: 1, allowupdate: 1, allowdelete: 1, allowmove: 1, allowbanuser: 1, allowdeleteuser: 1, allowviewip: 1 };
const PLAN = { id: 3, name: '年费', duration_days: 365, price_cents: 1900, currency: 'CNY', perks: '{}', enabled: 1, sort: 0 };
const FORUM1 = { fid: 1, name: 'f', rank: 1, threads: 0, todayposts: 0, todaythreads: 0, brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '' };
const CACHE_RULES: SqlRule[] = [
  { test: /FROM bbs_cache/, first: null },
  { test: /REPLACE INTO bbs_cache/, rows: [] },
  { test: /DELETE FROM bbs_cache/, rows: [] },
];

function orderRow(status: string, providerRef = ''): Record<string, unknown> {
  return {
    order_no: 'FI1', uid: 7, plan_id: 3, amount_cents: 1900, currency: 'CNY', status,
    provider: 'card', provider_ref: providerRef, created_date: 1, paid_date: 0, fulfilled_date: 0,
    plan_duration_days: 0, plan_credits: 0, plan_gid: 0,
  };
}
function scriptedOrder(statuses: string[]): SqlRule {
  let i = 0;
  return { test: /FROM bbs_order WHERE order_no = \?/, first: () => orderRow(statuses[Math.min(i++, statuses.length - 1)]!) };
}
function envFor(rules: SqlRule[]) {
  const { db, calls } = fakeD1Sql([
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: (p: readonly unknown[]) => (p[0] === 'setting' ? { v: SETTING } : { v: '{}' }) },
    ...CACHE_RULES,
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM1] },
    { test: /bbs_forum_access/, rows: [] },
    { test: /FROM bbs_group/, rows: [GROUP] },
    { test: /FROM bbs_session WHERE sid/, first: (p: readonly unknown[]) => (Number(p[0]) === 0 ? null : { uid: 7, last_date: Math.floor(Date.now() / 1000) }) },
    { test: /token_version FROM bbs_user WHERE uid = \?/, first: { uid: 7, gid: 1, username: 'u7', token_version: 0 } },
    ...rules,
  ]);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' }, calls };
}
const authed = (): Record<string, string> => ({
  'content-type': 'application/json', cookie: 'sid=sessA; csrf=tok123', 'x-csrf-token': 'tok123',
});

beforeEach(() => l0Clear());

describe('redeemDirect 订单级占位', () => {
  it('建单后先写 claim: 占位，成功 markPaid 时由 card:CODE 覆盖', async () => {
    const { env, calls } = envFor([
      { test: /SELECT plan_id FROM bbs_card WHERE code = \?/, first: { plan_id: 3 } },
      { test: /FROM bbs_vip_plan WHERE id = \?/, first: PLAN },
      { test: /INSERT INTO bbs_order/, rows: [], changes: 1 },
      { test: /UPDATE bbs_card SET status = 1/, rows: [], changes: 1 },
      scriptedOrder(['pending', 'paid', 'paid', 'fulfilled']),
      { test: /UPDATE bbs_order SET provider_ref = \?/, rows: [], changes: 1 },
      { test: /UPDATE bbs_order SET status = \?, paid_date = \?/, rows: [], changes: 1 },
      { test: /UPDATE bbs_order SET status = \?, fulfilled_date = \?/, rows: [], changes: 1 },
      // A1 权益批次末尾的完成标记
      { test: /UPDATE bbs_order SET fulfilled_date = \?/, rows: [], changes: 1 },
    ]);
    const res = await app.request('/api/card/redeem', { method: 'POST', headers: authed(), body: JSON.stringify({ code: 'ab-cd' }) }, env as never);
    expect(((await res.json()) as { code: number }).code).toBe(0);
    const claim = calls.find((c) => /UPDATE bbs_order SET provider_ref = \?/.test(c.sql));
    expect(claim).toBeDefined();
    expect(String(claim!.params[0])).toMatch(/^claim:/);
    // claimPendingOrder 真实 bind 顺序：(token, order_no, status 守卫, 原 provider_ref)。
    // order_no 由 newOrderNo 运行时生成，从建单 INSERT 的 params[0] 取回，而非硬编码 'FI1'。
    const createdOrderNo = calls.find((c) => /INSERT INTO bbs_order/.test(c.sql))!.params[0];
    expect(claim!.params).toEqual([claim!.params[0], createdOrderNo, 'pending', '']);
    const markPaid = calls.find((c) => /UPDATE bbs_order SET status = \?, paid_date = \?/.test(c.sql));
    // normalizeCardCode 去空白 + 转大写，但保留连字符：ab-cd → AB-CD
    expect(String(markPaid!.params[2])).toBe('card:AB-CD');
  });

  it('markPaid 失败：占位保留（只认领过卡、订单仍 pending），不误开通', async () => {
    const { env, calls } = envFor([
      { test: /SELECT plan_id FROM bbs_card WHERE code = \?/, first: { plan_id: 3 } },
      { test: /FROM bbs_vip_plan WHERE id = \?/, first: PLAN },
      { test: /INSERT INTO bbs_order/, rows: [], changes: 1 },
      { test: /UPDATE bbs_card SET status = 1/, rows: [], changes: 1 },
      scriptedOrder(['pending']),
      { test: /UPDATE bbs_order SET provider_ref = \?/, rows: [], changes: 1 },
      { test: /UPDATE bbs_order SET status = \?, paid_date = \?/, throws: 'markPaid D1 write failed' },
    ]);
    await app.request('/api/card/redeem', { method: 'POST', headers: authed(), body: JSON.stringify({ code: 'AB-CD' }) }, env as never);
    const claim = calls.find((c) => /UPDATE bbs_order SET provider_ref = \?/.test(c.sql));
    expect(String(claim!.params[0])).toMatch(/^claim:/);
    // 失败的 markPaid 未覆盖占位，且没有 fulfilled 翻转
    expect(calls.some((c) => /UPDATE bbs_order SET status = \?, fulfilled_date = \?/.test(c.sql))).toBe(false);
  });
});

describe('悬挂单对账补发', () => {
  it('卡已核销 + provider_ref=claim: → reconcileCardOrders 补 markPaid + 履约', async () => {
    let i = 0;
    const { db, calls } = fakeD1Sql([
      ...CACHE_RULES,
      {
        test: /SELECT o\.order_no AS order_no, c\.code AS code\s+FROM bbs_card c INNER JOIN bbs_order o/,
        rows: [{ order_no: 'FI1', code: 'AB-CD' }],
      },
      {
        test: /FROM bbs_order WHERE order_no = \?/,
        first: () => orderRow(['pending', 'paid', 'paid', 'fulfilled'][Math.min(i++, 3)]!, 'claim:tok'),
      },
      { test: /UPDATE bbs_order SET status = \?, paid_date = \?/, rows: [], changes: 1 },
      { test: /UPDATE bbs_order SET status = \?, fulfilled_date = \?/, rows: [], changes: 1 },
      // A1 权益批次末尾的完成标记
      { test: /UPDATE bbs_order SET fulfilled_date = \?/, rows: [], changes: 1 },
    ]);
    const d1b = new D1b(db as never);
    const cache = new Cache({ DB: db, CACHE: fakeKv(), SITE_URL: '' } as never, d1b);
    const report = await reconcileCardOrders({ db: d1b, cache }, 1700000000);
    expect(report).toMatchObject({ scanned: 1, recovered: 1, failed: 0 });
    expect(calls.some((c) => /UPDATE bbs_order SET status = \?, paid_date = \?/.test(c.sql))).toBe(true);
    expect(calls.some((c) => /UPDATE bbs_order SET status = \?, fulfilled_date = \?/.test(c.sql))).toBe(true);
  });

  it('未核销卡（无 redeemed_order_no）→ 对账扫描不到，不补发', async () => {
    const { db, calls } = fakeD1Sql([
      ...CACHE_RULES,
      {
        test: /SELECT o\.order_no AS order_no, c\.code AS code\s+FROM bbs_card c INNER JOIN bbs_order o/,
        rows: [],
      },
    ]);
    const d1b = new D1b(db as never);
    const cache = new Cache({ DB: db, CACHE: fakeKv(), SITE_URL: '' } as never, d1b);
    const report = await reconcileCardOrders({ db: d1b, cache }, 1700000000);
    expect(report).toMatchObject({ scanned: 0, recovered: 0 });
    expect(calls.some((c) => /UPDATE bbs_order/.test(c.sql))).toBe(false);
  });
});
