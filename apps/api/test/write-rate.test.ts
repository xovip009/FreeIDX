/**
 * A2 发帖/回帖频控：计数走 D1 原子 UPSERT（bbs_rate_counter），uid 与 IP 双闸；fail-open。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { fakeD1Sql } from './helpers/fake-d1';
import { ACTION_LIMITS, RATE_SCOPE_WINDOWS, actionRateAllow, rateCounterGc, writeRateAllow } from '../src/core/rate-limit';

/** 按 (bucket, scope, subject) 维护权威计数，模拟 SQLite UPSERT ... RETURNING cnt */
function makeDb() {
  const counters = new Map<string, number>();
  let lastDeleted = 0;
  const { db, calls } = fakeD1Sql([
    {
      test: /INSERT INTO bbs_rate_counter/,
      first: (p: readonly unknown[]) => {
        const key = `${p[0]}:${p[1]}:${p[2]}`;
        const next = (counters.get(key) ?? 0) + 1;
        counters.set(key, next);
        return { cnt: next };
      },
    },
    {
      test: /DELETE FROM bbs_rate_counter WHERE bucket/,
      changes: () => lastDeleted,
      apply: (p: readonly unknown[]) => {
        const cutoff = Number(p[0]);
        lastDeleted = 0;
        for (const k of [...counters.keys()]) {
          if (Number(k.split(':')[0]) < cutoff) {
            counters.delete(k);
            lastDeleted++;
          }
        }
      },
    },
  ]);
  return { db: db as never, calls, counters } as const;
}

beforeEach(() => {
  // 每个用例独立 db，无需全局缓存清理
});

describe('writeRateAllow（A2 原子计数）', () => {
  it('窗口内计数逐次递增，达上限即拒；被拒也占额度', async () => {
    const { db, calls } = makeDb();
    for (let i = 0; i < 12; i++) expect(await writeRateAllow(db, 'reply', 7, 123, 12)).toBe(true);
    expect(await writeRateAllow(db, 'reply', 7, 123, 12)).toBe(false);
    // 每次调用恰好 2 条 UPSERT（uid/IP 双闸），无额外读往返
    expect(calls.filter((x) => x.sql.includes('INSERT INTO bbs_rate_counter')).length).toBe(26);
  });

  it('uid 与 IP 分桶互不影响；thread/reply 各计各的', async () => {
    const { db } = makeDb();
    expect(await writeRateAllow(db, 'thread', 1, 100, 2)).toBe(true);
    expect(await writeRateAllow(db, 'reply', 1, 100, 2)).toBe(true);
    expect(await writeRateAllow(db, 'thread', 2, 100, 2)).toBe(true);
    expect(await writeRateAllow(db, 'thread', 1, 200, 2)).toBe(true);
  });

  it('D1 异常时 fail-open，不阻断正常发帖', async () => {
    const { db } = fakeD1Sql([
      { test: /INSERT INTO bbs_rate_counter/, throws: 'D1 unavailable' },
    ]);
    expect(await writeRateAllow(db as never, 'reply', 1, 1, 1)).toBe(true);
  });

  it('rateCounterGc 只清理过期分钟桶', async () => {
    const { db, counters } = makeDb();
    await writeRateAllow(db, 'reply', 7, 123, 12);
    const removed = await rateCounterGc(db, Math.floor(Date.now() / 1000) + 600);
    expect(removed).toBe(2);
    expect(counters.size).toBe(0);
  });
});

describe('actionRateAllow（F1 资金/社交动作闸）', () => {
  const scopes = ['transfer', 'exchange', 'tip', 'task_claim', 'order', 'pm', 'follow', 'search_ip', 'my_export'] as const;

  it('全部新 scope 已按分钟桶注册，GC 不漏清', () => {
    for (const s of scopes) expect(RATE_SCOPE_WINDOWS[s]).toBe(RATE_SCOPE_WINDOWS.reply);
    expect(Object.keys(ACTION_LIMITS).sort()).toEqual([...scopes].sort());
  });

  it('登录用户走 uid + IP 双闸：任一维度超限即拒', async () => {
    const { db, counters } = makeDb();
    // limit=2：同 uid 同 IP 第 3 次两个桶都=3 被拒；换 IP 后 uid 桶仍=3 也被拒
    expect(await actionRateAllow(db, 'transfer', 7, 100, 2)).toBe(true);
    expect(await actionRateAllow(db, 'transfer', 7, 100, 2)).toBe(true);
    expect(await actionRateAllow(db, 'transfer', 7, 100, 2)).toBe(false);
    expect(await actionRateAllow(db, 'transfer', 7, 200, 2)).toBe(false);
    expect(await actionRateAllow(db, 'transfer', 8, 200, 2)).toBe(true);
    expect(counters.size).toBeGreaterThanOrEqual(4);
  });

  it('匿名（uid<=0）只判 IP 闸，不建 uid 桶', async () => {
    const { db, counters } = makeDb();
    expect(await actionRateAllow(db, 'search_ip', 0, 9, 2)).toBe(true);
    expect(await actionRateAllow(db, 'search_ip', 0, 9, 2)).toBe(true);
    expect(await actionRateAllow(db, 'search_ip', 0, 9, 2)).toBe(false);
    expect([...counters.keys()].every((k) => k.includes('ip:9'))).toBe(true);
  });

  it('scope 之间互不占用额度', async () => {
    const { db } = makeDb();
    expect(await actionRateAllow(db, 'pm', 7, 100, 1)).toBe(true);
    expect(await actionRateAllow(db, 'follow', 7, 100, 1)).toBe(true);
    expect(await actionRateAllow(db, 'pm', 7, 100, 1)).toBe(false);
  });

  it('D1 异常 fail-open', async () => {
    const { db } = fakeD1Sql([{ test: /INSERT INTO bbs_rate_counter/, throws: 'D1 unavailable' }]);
    expect(await actionRateAllow(db as never, 'transfer', 1, 1, 1)).toBe(true);
  });
});
