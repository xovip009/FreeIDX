/**
 * C6 email KV key 参数化：provider/from 来自后台配置，必须全部走 `?` 绑定，
 * 不能内联进 SQL；cntKey 的净化保留作纵深防御。
 * 特殊字符 from（含单引号）场景验证「SQL 里没有字面量注入 + 额度正确读写/归还」。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { sendViaHttp } = vi.hoisted(() => ({ sendViaHttp: vi.fn(async () => {}) }));
vi.mock('../src/core/email-http', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/core/email-http')>();
  return { ...actual, sendViaHttp };
});

import { getEmailProvider } from '../src/core/email';
import { HttpSendError } from '../src/core/email-http';
import { encryptSecret } from '../src/core/crypto';
import { Cache, l0Clear } from '../src/core/cache';
import { D1b } from '../src/core/db';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';

const MASTER = btoa(String.fromCharCode(7).repeat(32));
const FROM = "no'reply+tag@test.local";
/** cntKey 净化后：单引号 → 下划线，其余 @ . + - 保留 */
const SAFE_FROM = 'no_reply+tag@test.local';
const ymd = new Date().toISOString().slice(0, 10).replace(/-/g, '');
const CNT_KEY = `ext:email:cnt:${ymd}:resend:${SAFE_FROM}`;
const SECRET_TOKEN = await encryptSecret(JSON.stringify({ keys: ['test-key'] }), MASTER);

/** 状态化 bbs_kv：按 key 存值，模拟 cnt 行的 UPSERT / 归还 / 清理 */
function kvRules() {
  const kv = new Map<string, string>([
    ['ext:email:config', JSON.stringify({ pool: [{ provider: 'resend', from: FROM, url: '', dailyLimit: 2 }] })],
    ['ext:email:secret', SECRET_TOKEN],
  ]);
  let reserveChanges = 0;
  const rules: SqlRule[] = [
    { test: /^SELECT v FROM bbs_kv WHERE k = \?$/, first: (p: readonly unknown[]) => ({ v: kv.get(String(p[0])) ?? '' }) },
    {
      test: /^SELECT k, v FROM bbs_kv WHERE k IN \(/,
      rows: (p) => p.map((k) => String(k)).filter((k) => kv.has(k)).map((k) => ({ k, v: kv.get(k)! })),
    },
    {
      test: /^DELETE FROM bbs_kv WHERE k LIKE/,
      apply: (p) => {
        const before = String(p[1]);
        for (const k of [...kv.keys()]) if (k.startsWith('ext:email:cnt:') && k < before) kv.delete(k);
      },
    },
    {
      test: /^INSERT INTO bbs_kv \(k, v\) VALUES \(\?, '1'\)/,
      apply: (p) => {
        const k = String(p[0]);
        const cur = Number(kv.get(k) ?? 0);
        if (cur + 1 <= Number(p[1])) {
          kv.set(k, String(cur + 1));
          reserveChanges = 1;
        } else {
          reserveChanges = 0;
        }
      },
      changes: () => reserveChanges,
    },
    {
      test: /^UPDATE bbs_kv SET v = CAST\(CAST\(v AS INTEGER\) - 1 AS TEXT\)\s+WHERE k = \?/,
      apply: (p) => {
        const k = String(p[0]);
        const cur = Number(kv.get(k) ?? 0);
        if (cur > 0) kv.set(k, String(cur - 1));
      },
    },
    { test: /^REPLACE INTO bbs_kv \(k,v,expiry\)/, apply: (p) => void kv.set(String(p[0]), String(p[1])) },
    /* Cache 实例对默认键走 L0+L2（D1 bbs_cache）：这些规则让 loadExtConfig 的读穿/回填成立 */
    { test: /^SELECT v FROM bbs_cache/, first: null },
    { test: /^REPLACE INTO bbs_cache/, rows: [] },
    { test: /^DELETE FROM bbs_cache/, rows: [] },
  ];
  return { kv, rules };
}

function envFor() {
  const { kv, rules } = kvRules();
  const { db, calls } = fakeD1Sql(rules);
  const env = { DB: db, CACHE: fakeKv(), SECRETS_MASTER_KEY: MASTER, SITE_URL: 'http://localhost' } as never;
  return { env, db, calls, kv };
}

beforeEach(() => {
  l0Clear();
  sendViaHttp.mockReset();
  sendViaHttp.mockResolvedValue(undefined);
});

describe('C6 email 日额度计数走参数绑定', () => {
  it('特殊字符 from：SQL 不含内联字面量，读写额度均用净化后的 key 作绑定参数', async () => {
    const { env, db, calls, kv } = envFor();
    const d1b = new D1b(db);
    const cache = new Cache(env, d1b);
    const provider = await getEmailProvider(env, d1b, cache);
    expect(provider).not.toBeNull();
    expect(await provider!.send('to@test.local', 'subject', 'text')).toBe(true);

    // 所有 SQL 都不应再拼进原始 from（单引号是注入敏感字符）
    expect(calls.some((c) => c.sql.includes(FROM))).toBe(false);
    expect(calls.some((c) => c.sql.includes(SAFE_FROM))).toBe(false);
    expect(calls.some((c) => c.sql.includes(CNT_KEY))).toBe(false);

    const read = calls.find((c) => /^SELECT k, v FROM bbs_kv WHERE k IN \(/.test(c.sql));
    expect(read?.sql).toMatch(/WHERE k IN \(\?\)$/);
    expect(read?.params).toEqual([CNT_KEY]);

    const reserve = calls.find((c) => /^INSERT INTO bbs_kv \(k, v\) VALUES/.test(c.sql));
    expect(reserve?.sql).toContain('VALUES (?, \'1\')');
    expect(reserve?.sql).toContain('WHERE CAST(v AS INTEGER) < ?');
    expect(reserve?.params).toEqual([CNT_KEY, 2]);

    expect(kv.get(CNT_KEY)).toBe('1');
  });

  it('发送失败归还名额：UPDATE 走 ? 绑定，下一次仍可预约', async () => {
    const { env, db, calls, kv } = envFor();
    const d1b = new D1b(db);
    const cache = new Cache(env, d1b);
    const provider = await getEmailProvider(env, d1b, cache);
    expect(provider).not.toBeNull();

    sendViaHttp.mockRejectedValueOnce(new HttpSendError('boom', 'http'));
    expect(await provider!.send('to@test.local', 'subject', 'text')).toBe(false);
    expect(kv.get(CNT_KEY)).toBe('0');

    const release = calls.find((c) => /^UPDATE bbs_kv SET v = CAST/.test(c.sql));
    expect(release?.sql).toMatch(/WHERE k = \? AND CAST\(v AS INTEGER\) > 0$/);
    expect(release?.params).toEqual([CNT_KEY]);

    expect(await provider!.send('to@test.local', 'subject', 'text')).toBe(true);
    expect(kv.get(CNT_KEY)).toBe('1');
  });
});
