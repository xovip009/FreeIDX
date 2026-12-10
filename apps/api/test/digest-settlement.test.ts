/**
 * A4 精华积分双花回归：幂等键必须确定性（tid:before:after:ts），
 * 重复/并发提交同一变更只发一次，不同变更仍能分别结算。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { Cache, l0Clear } from '../src/core/cache';
import { D1b } from '../src/core/db';
import { settleDigestChanges } from '../src/core/points';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';

const CACHE_RULES: SqlRule[] = [
  { test: /FROM bbs_cache/, first: null },
  { test: /REPLACE INTO bbs_cache/, rows: [] },
  { test: /DELETE FROM bbs_cache/, rows: [] },
];
const RULES: SqlRule[] = [
  { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: (p: readonly unknown[]) => ({ v: p[0] === 'tt_credits' ? JSON.stringify({ digest1_exp: 5, digest2_exp: 12 }) : '{}' }) },
  { test: /UPDATE bbs_user SET credits = credits \+ \?/, rows: [] },
  // 负向差额走 creditDeltaStmts 的夹零分支：MAX(0, credits + ?)
  { test: /UPDATE bbs_user SET credits = MAX\(0, credits \+ \?\) WHERE uid = \?/, rows: [] },
  { test: /INSERT INTO bbs_point_log/, rows: [] },
];
function makeCore(rules: SqlRule[] = RULES) {
  const { db, calls } = fakeD1Sql([...CACHE_RULES, ...rules]);
  const d1b = new D1b(db as never);
  const cache = new Cache({ DB: db, CACHE: fakeKv(), SITE_URL: '' } as never, d1b);
  return { core: { db: d1b, cache }, calls };
}

beforeEach(() => l0Clear());
afterEach(() => vi.restoreAllMocks());

describe('settleDigestChanges 确定性幂等键', () => {
  const item = { uid: 2, tid: 9, before: 1, after: 2 };

  it('同一操作重复结算：两次生成的 biz_key 完全相同，且不含随机数', async () => {
    const { core, calls } = makeCore();
    await settleDigestChanges(core, [item], 1700000000);
    await settleDigestChanges(core, [item], 1700000000);
    const logs = calls.filter((c) => /INSERT INTO bbs_point_log/.test(c.sql));
    expect(logs).toHaveLength(2);
    expect(String(logs[0]!.params[2])).toBe('digest:9:1:2:1700000000');
    expect(String(logs[1]!.params[2])).toBe(String(logs[0]!.params[2]));
  });

  it('不同操作（不同 ts / 不同级别区间）biz_key 不同，可分别结算', async () => {
    const { core, calls } = makeCore();
    await settleDigestChanges(core, [item], 1700000000);
    await settleDigestChanges(core, [item], 1700000001);
    await settleDigestChanges(core, [{ ...item, before: 2, after: 3 }], 1700000001);
    const keys = calls.filter((c) => /INSERT INTO bbs_point_log/.test(c.sql)).map((c) => String(c.params[2]));
    expect(new Set(keys).size).toBe(3);
    expect(keys).toContain('digest:9:2:3:1700000001');
  });

  it('重复结算撞唯一索引 → 整批幂等跳过，不抛错', async () => {
    const seen = new Set<string>();
    let accepted = 0;
    const rules = RULES.map((r) =>
      /INSERT INTO bbs_point_log/.test(r.test.source)
        ? {
            ...r,
            apply: (p: readonly unknown[]) => {
              const k = String(p[2]);
              if (seen.has(k)) throw new Error('UNIQUE constraint failed: bbs_point_log.uid, bbs_point_log.biz_key');
              seen.add(k);
              accepted++;
            },
          }
        : r,
    );
    const { core } = makeCore(rules);
    await expect(settleDigestChanges(core, [item], 1700000000)).resolves.toBeUndefined();
    await expect(settleDigestChanges(core, [item], 1700000000)).resolves.toBeUndefined();
    expect(accepted).toBe(1);
  });
});

// —— 路由级 A5：两个并发请求基于同一 before 设不同级别，CAS 只让一个成功 ——
describe('版务并发设置不同精华级别（A5）', () => {
  it('before=0 的两次请求（after=1 / after=2）只有一次发放差额', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    let dbDigest = 0; // 数据库实际值
    let accepted = 0;
    const seen = new Set<string>();
    const { db } = fakeD1Sql([
      { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: (p: readonly unknown[]) => ({ v: p[0] === 'tt_credits' ? JSON.stringify({ digest1_exp: 5, digest2_exp: 12 }) : p[0] === 'setting' ? SETTING : '{}' }) },
      ...CACHE_RULES,
      { test: /FROM bbs_forum ORDER BY/, rows: [FORUM1] },
      { test: /bbs_forum_access/, rows: [] },
      { test: /FROM bbs_group/, rows: [GROUP_ADMIN] },
      { test: /FROM bbs_session WHERE sid/, first: (p: readonly unknown[]) => ({ uid: Number(p[0]) === 0 ? 0 : 1, last_date: 1700000000 }) },
      { test: /^SELECT .* FROM bbs_user WHERE uid = \?/, first: () => AUTHOR },
      // 两个并发请求都在 CAS 前读到同一旧快照 digest=0
      { test: /FROM bbs_thread WHERE tid IN/, rows: () => [{ tid: 9, fid: 1, uid: 2, subject: 't', firstpid: 80, top: 0, closed: 0, digest: 0, ok: 0 }] },
      { test: /INSERT INTO bbs_modlog/, rows: [] },
      { test: /INSERT INTO bbs_notice/, first: { nid: 1 } },
      { test: /UPDATE bbs_user SET credits = credits \+ \?/, rows: [] },
      { test: /UPDATE bbs_user SET credits = MAX\(0, credits \+ \?\) WHERE uid = \?/, rows: [] },
      {
        test: /UPDATE bbs_thread SET digest = \? WHERE tid = \? AND digest = \?/,
        rows: [],
        changes: (p: readonly unknown[]) => {
          if (Number(p[2]) !== dbDigest) return 0;
          dbDigest = Number(p[0]);
          return 1;
        },
      },
      {
        test: /INSERT INTO bbs_point_log/,
        rows: [],
        apply: (p: readonly unknown[]) => {
          const k = String(p[2]);
          if (seen.has(k)) throw new Error('UNIQUE constraint failed: bbs_point_log.biz_key');
          seen.add(k);
          accepted++;
        },
      },
      { test: /UPDATE bbs_thread|UPDATE bbs_forum|UPDATE bbs_user/, rows: [], changes: 1 },
    ]);
    const env = { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' };
    const body1 = JSON.stringify({ tids: [9], action: 'digest', value: 1 });
    const body2 = JSON.stringify({ tids: [9], action: 'digest', value: 2 });
    const a = await app.request('/api/mod/threads', { method: 'POST', headers: authed(), body: body1 }, env as never);
    const b = await app.request('/api/mod/threads', { method: 'POST', headers: authed(), body: body2 }, env as never);
    expect(((await a.json()) as { code: number }).code).toBe(Code.OK);
    expect(((await b.json()) as { code: number }).code).toBe(Code.OK);
    expect(accepted).toBe(1);
    expect(dbDigest).toBe(1);
    expect([...seen][0]).toContain('digest:9:0:1:');
  });
});

// —— 路由级：同一秒重复提交精华变更，只有一次差额发放 ——
const SETTING = JSON.stringify({ runlevel: 5, sitename: 'FreeIDX', lang: 'zh-cn' });
const GROUP_ADMIN = {
  gid: 1, name: '管理员', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1,
  allowtop: 1, allowupdate: 1, allowdelete: 1, allowmove: 1, allowbanuser: 1, allowdeleteuser: 1, allowviewip: 1,
};
const FORUM1 = { fid: 1, name: 'f', rank: 1, threads: 2, todayposts: 0, todaythreads: 0, brief: '', announcement: '', accesson: 0, orderby: 0, icon: 0, moduids: '', seo_title: '', seo_keywords: '' };
const AUTHOR = { uid: 1, gid: 1, username: 'admin', avatar: 7, password: 'x', salt: '', token_version: 0, email: 'a@b.c', threads: 2, posts: 5 };

function routeEnv() {
  const seen = new Set<string>();
  let accepted = 0;
  const { db } = fakeD1Sql([
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: (p: readonly unknown[]) => ({ v: p[0] === 'tt_credits' ? JSON.stringify({ digest1_exp: 5, digest2_exp: 12 }) : p[0] === 'setting' ? SETTING : '{}' }) },
    ...CACHE_RULES,
    { test: /FROM bbs_forum ORDER BY/, rows: [FORUM1] },
    { test: /bbs_forum_access/, rows: [] },
    { test: /FROM bbs_group/, rows: [GROUP_ADMIN] },
    { test: /FROM bbs_session WHERE sid/, first: (p: readonly unknown[]) => ({ uid: Number(p[0]) === 0 ? 0 : 1, last_date: 1700000000 }) },
    // 必须锚定 SELECT 起点：否则会连 `INSERT INTO bbs_point_log ... SELECT ... FROM bbs_user WHERE uid = ?`
    // 一起吃掉，唯一索引冲突的 apply 永远不执行（accepted 恒为 0）。
    { test: /^SELECT .* FROM bbs_user WHERE uid = \?/, first: () => AUTHOR },
    { test: /SELECT uid,gid,credits FROM bbs_user WHERE uid IN/, rows: [] },
    { test: /FROM bbs_thread WHERE tid IN/, rows: [{ tid: 9, fid: 1, uid: 2, subject: 't', firstpid: 80, top: 0, closed: 0, digest: 1, ok: 0 }] },
    { test: /INSERT INTO bbs_modlog/, rows: [] },
    { test: /INSERT INTO bbs_notice/, first: { nid: 1 } },
    { test: /UPDATE bbs_user SET credits = credits \+ \?/, rows: [] },
    { test: /UPDATE bbs_user SET credits = MAX\(0, credits \+ \?\) WHERE uid = \?/, rows: [] },
    {
      test: /INSERT INTO bbs_point_log/,
      rows: [],
      apply: (p: readonly unknown[]) => {
        const k = String(p[2]);
        if (seen.has(k)) throw new Error('UNIQUE constraint failed: bbs_point_log.biz_key');
        seen.add(k);
        accepted++;
      },
    },
    // A5 精华 CAS 需返回 changes>0，否则差额结算会被整条放弃
    { test: /UPDATE bbs_thread|UPDATE bbs_forum|UPDATE bbs_user|UPDATE bbs_thread_top/, rows: [], changes: 1 },
  ]);
  return {
    env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' },
    get accepted() { return accepted; },
    get keys() { return [...seen]; },
  };
}
const authed = (): HeadersInit => ({ 'content-type': 'application/json', cookie: 'sid=sessA; csrf=tok', 'x-csrf-token': 'tok' });

describe('版务重复提交精华（路由级）', () => {
  it('同一秒内两次 digest 1→2：只有一次差额流水生效', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(1700000000000);
    const r = routeEnv();
    const body = JSON.stringify({ tids: [9], action: 'digest', value: 2 });
    const a = await app.request('/api/mod/threads', { method: 'POST', headers: authed(), body }, r.env as never);
    const b = await app.request('/api/mod/threads', { method: 'POST', headers: authed(), body }, r.env as never);
    expect((await a.json()) as { code: number }).toMatchObject({ code: 0 });
    expect((await b.json()) as { code: number }).toMatchObject({ code: 0 });
    expect(r.accepted).toBe(1);
    expect(r.keys).toEqual(['digest:9:1:2:1700000000']);
  });

  it('不同秒的两次 digest 1→2（升降后重复操作）：分别结算', async () => {
    const nowSpy = vi.spyOn(Date, 'now');
    nowSpy.mockReturnValue(1700000000000);
    const r = routeEnv();
    const body = JSON.stringify({ tids: [9], action: 'digest', value: 2 });
    const a = await app.request('/api/mod/threads', { method: 'POST', headers: authed(), body }, r.env as never);
    nowSpy.mockReturnValue(1700000001000);
    const b = await app.request('/api/mod/threads', { method: 'POST', headers: authed(), body }, r.env as never);
    expect((await a.json()) as { code: number }).toMatchObject({ code: 0 });
    expect((await b.json()) as { code: number }).toMatchObject({ code: 0 });
    expect(r.accepted).toBe(2);
  });
});
