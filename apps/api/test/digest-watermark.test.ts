/**
 * C4 周报水位前置：CAS 占位防 cron 重叠重复发信；全失败归还水位保留重试机会。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { D1b } from '../src/core/db';
import { t0 } from '../src/core/i18n';

vi.mock('../src/core/email', () => ({ getEmailProvider: vi.fn() }));
import { getEmailProvider } from '../src/core/email';
import { runWeeklyDigest } from '../src/modules/digest/runner';

const NOW = 1_800_000_000;
const CAS_SQL = 'INSERT INTO bbs_kv (k,v,expiry) VALUES (?,?,0) ON CONFLICT(k) DO UPDATE SET v=excluded.v, expiry=0 WHERE bbs_kv.v=?';

function rules(last = ''): SqlRule[] {
  return [
    {
      test: /SELECT v FROM bbs_kv WHERE k = \?/,
      first: (p: readonly unknown[]) => {
        if (p[0] === 'digest:on') return { v: '1' };
        if (p[0] === 'cron:last:digest') return last ? { v: last } : null;
        return null;
      },
    },
    { test: /INSERT INTO bbs_kv \(k,v,expiry\)[\s\S]*ON CONFLICT/, rows: [], changes: 1 },
    { test: /UPDATE bbs_kv SET v=\? WHERE k=\? AND v=\?/, rows: [], changes: 1 },
    { test: /DELETE FROM bbs_kv WHERE k=\? AND v=\?/, rows: [], changes: 1 },
    { test: /SELECT tid,subject FROM bbs_thread/, rows: [] },
    { test: /SELECT tid,subject,views FROM bbs_thread/, rows: [] },
    { test: /SELECT uid,email FROM bbs_user/, rows: [{ uid: 1, email: 'a@b.c' }] },
    { test: /SELECT k FROM bbs_kv WHERE k LIKE/, rows: [{ k: 'digest:sub:1' }] },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
  ];
}

function makeDeps(rs: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rs);
  return {
    calls,
    deps: { db: new D1b(db), cache: fakeKv() as never, env: {} as never, now: NOW, t: t0 },
  };
}

beforeEach(() => vi.clearAllMocks());

describe('G2 订阅 key 枚举上限', () => {
  it('订阅枚举带 ORDER BY + LIMIT，参数为 100（MAX_SEND=40 的冗余）', async () => {
    const send = vi.fn().mockResolvedValue(true);
    vi.mocked(getEmailProvider).mockResolvedValue({ send } as never);
    const { calls, deps } = makeDeps(rules());
    await runWeeklyDigest(deps);
    const sub = calls.find((c) => /SELECT k FROM bbs_kv WHERE k LIKE/.test(c.sql));
    expect(sub).toBeTruthy();
    expect(sub!.sql).toMatch(/ORDER BY k ASC LIMIT \?/);
    expect(sub!.params).toEqual([100]);
  });
});

describe('C4 周报水位前置', () => {
  it('发信前先 CAS 占位，成功后不再写第二次水位', async () => {
    const send = vi.fn().mockResolvedValue(true);
    vi.mocked(getEmailProvider).mockResolvedValue({ send } as never);
    const { calls, deps } = makeDeps(rules());
    expect(await runWeeklyDigest(deps)).toBe(1);
    expect(send).toHaveBeenCalledTimes(1);
    const claim = calls.findIndex((c) => c.sql.replace(/\s+/g, ' ') === CAS_SQL);
    expect(claim).toBeGreaterThanOrEqual(0);
    expect(calls.some((c) => /REPLACE INTO bbs_kv \(k,v,expiry\) VALUES \(\?,cron:last:digest/.test(c.sql))).toBe(false);
  });

  it('并发占位失败时一封都不发', async () => {
    const send = vi.fn().mockResolvedValue(true);
    vi.mocked(getEmailProvider).mockResolvedValue({ send } as never);
    const rs = rules().map((r) => (/INSERT INTO bbs_kv/.test(r.test.source) ? { ...r, changes: 0 } : r));
    const { deps } = makeDeps(rs);
    expect(await runWeeklyDigest(deps)).toBe(0);
    expect(send).not.toHaveBeenCalled();
  });

  it('全部发信失败时归还水位供下次重试', async () => {
    const send = vi.fn().mockResolvedValue(false);
    vi.mocked(getEmailProvider).mockResolvedValue({ send } as never);
    const { calls, deps } = makeDeps(rules());
    expect(await runWeeklyDigest(deps)).toBe(0);
    expect(calls.some((c) => /DELETE FROM bbs_kv WHERE k=\? AND v=\?/.test(c.sql))).toBe(true);
  });

  it('已有旧水位时失败归还为旧值而非删除', async () => {
    const send = vi.fn().mockResolvedValue(false);
    vi.mocked(getEmailProvider).mockResolvedValue({ send } as never);
    const { calls, deps } = makeDeps(rules(String(NOW - 7 * 86400)));
    expect(await runWeeklyDigest(deps)).toBe(0);
    expect(calls.some((c) => /UPDATE bbs_kv SET v=\? WHERE k=\? AND v=\?/.test(c.sql))).toBe(true);
  });
});
