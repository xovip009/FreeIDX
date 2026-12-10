/** B2 前端遥测：纯函数校验 + 公开上报限流 + 后台聚合 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeAssets, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { isMetricKind, minuteBucket, normalizeValue } from '../src/modules/telemetry/core';
import { issueAdminToken } from '../src/core/auth/admin';

const SECRET = 'test-secret-long-enough-for-hmac-sha256-1234567890';
const nowSec = () => Math.floor(Date.now() / 1000);
const AUTHOR = { uid: 1, gid: 1, username: 'admin', avatar: 0, password: 'x', salt: '', token_version: 7, email: 'a@b.c', threads: 0, posts: 0 };

function rules(): SqlRule[] {
  return [
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 0, last_date: nowSec() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => AUTHOR },
    { test: /FROM bbs_group/, rows: [{ gid: 1, allowattach: 1 }] },
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /INSERT INTO bbs_client_metric/, rows: [] },
    {
      test: /SELECT kind, SUM\(cnt\) AS cnt, SUM\(sum_ms\) AS sum_ms FROM bbs_client_metric/,
      rows: [
        { kind: 'js_error', cnt: 3, sum_ms: 0 },
        { kind: 'lcp', cnt: 2, sum_ms: 4000 },
      ],
    },
    {
      test: /SELECT bucket, SUM\(cnt\) AS cnt FROM bbs_client_metric/,
      rows: [{ bucket: minuteBucket() - 1, cnt: 3 }],
    },
  ];
}

function env(over: SqlRule[] = []) {
  const cache = fakeKv();
  const { db, calls } = fakeD1Sql([...over, ...rules()]);
  return {
    env: { DB: db, CACHE: cache, FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost', JWT_SECRET: SECRET },
    calls,
    cache,
  };
}

beforeEach(() => l0Clear());

describe('B2 遥测纯函数', () => {
  it('类型白名单与数值范围', () => {
    expect(isMetricKind('js_error')).toBe(true);
    expect(isMetricKind('drop_table')).toBe(false);
    expect(normalizeValue('lcp', 1234)).toBe(1234);
    expect(normalizeValue('lcp', 999999)).toBe(60000);
    expect(normalizeValue('cls', 0.12)).toBe(12);
    expect(normalizeValue('fcp', -1)).toBe(-1);
    expect(minuteBucket(120_000)).toBe(2);
  });

  it('D2：INP 在白名单内，按毫秒上限归一（与 LCP/FCP 同口径）', () => {
    expect(isMetricKind('inp')).toBe(true);
    expect(normalizeValue('inp', 248)).toBe(248);
    expect(normalizeValue('inp', 999999)).toBe(60000);
    expect(normalizeValue('inp', -5)).toBe(-1);
  });
});

describe('POST /api/telemetry', () => {
  const headers = (): HeadersInit => ({ 'content-type': 'application/json', 'x-csrf-token': 'tok123', cookie: 'csrf=tok123' });

  it('合法批次写入聚合表，非法类型被过滤', async () => {
    const e = env();
    const res = await app.request(
      '/api/telemetry',
      {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ vid: 'a'.repeat(32), items: [{ kind: 'js_error', value: 0 }, { kind: 'evil', value: 1 }] }),
      },
      e.env as never,
    );
    const body = (await res.json()) as { code: number; data: { accepted: number } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.accepted).toBe(1);
    expect(e.calls.some((x) => /INSERT INTO bbs_client_metric/.test(x.sql))).toBe(true);
  });

  it('同 vid 60 秒内二次上报被冷却丢弃', async () => {
    const e = env();
    const req = () =>
      app.request(
        '/api/telemetry',
        { method: 'POST', headers: headers(), body: JSON.stringify({ vid: 'b'.repeat(32), items: [{ kind: 'fcp', value: 900 }] }) },
        e.env as never,
      );
    await req();
    const second = (await (await req()).json()) as { data: { accepted: number } };
    expect(second.data.accepted).toBe(0);
  });

  it('B3：冷却键含 IP（服务端签 vid），随机自报 vid 无法绕过同 IP 冷却', async () => {
    const e = env();
    const req = (vid: string, ip: string) =>
      app.request(
        '/api/telemetry',
        {
          method: 'POST',
          headers: { ...headers(), 'cf-connecting-ip': ip },
          body: JSON.stringify({ vid, items: [{ kind: 'fcp', value: 900 }] }),
        },
        e.env as never,
      );
    const first = (await (await req('a'.repeat(32), '203.0.113.9')).json()) as { data: { accepted: number; vid: string } };
    expect(first.data.accepted).toBe(1);
    expect(first.data.vid).toMatch(/^[0-9a-f]{32}$/);
    expect([...e.cache.store.keys()].some((k) => k.startsWith('tele:cooldown:'))).toBe(true);
    // 同 IP 换一个随机 vid —— 服务端签发值不变，仍落同一个冷却桶
    const second = (await (await req('b'.repeat(32), '203.0.113.9')).json()) as { data: { accepted: number } };
    expect(second.data.accepted).toBe(0);
    // 不同 IP 各自独立
    const other = (await (await req('c'.repeat(32), '203.0.113.10')).json()) as { data: { accepted: number } };
    expect(other.data.accepted).toBe(1);
    // IP 明文不进响应/摘要
    expect(JSON.stringify(first.data)).not.toContain('203.0.113.9');
  });
});

describe('GET /api/admin/telemetry', () => {
  it('未登录后台 → 403', async () => {
    const e = env();
    const res = await app.request('/api/admin/telemetry?days=7', {}, e.env as never);
    expect(res.status).toBe(403);
  });

  it('管理员可读取汇总与错误曲线', async () => {
    const e = env();
    const at = await issueAdminToken(SECRET, 1, 7);
    const res = await app.request('/api/admin/telemetry?days=7', { headers: { cookie: `admin_at=${at}` } }, e.env as never);
    const body = (await res.json()) as { code: number; data: { totals: Record<string, { count: number; avg: number }>; series: unknown[] } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.totals.js_error?.count).toBe(3);
    expect(body.data.totals.lcp?.avg).toBe(2000); // D2：SUM/COUNT 直接算，不用四舍五入的旧均值反推
    expect(body.data.series.length).toBe(1);
  });
});
