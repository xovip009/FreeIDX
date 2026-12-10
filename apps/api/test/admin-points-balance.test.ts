/** A3 后台改积分：只写编辑过的列 + 相对增量 CAS；并发基数变化返回冲突 */
import { beforeEach, describe, expect, it } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';

const SECRET = 'admin-secret';
const USER = { uid: 9, username: 'target', credits: 100, golds: 50, rmbs: 20 };

function rules(over: Partial<typeof USER> = {}): SqlRule[] {
  const u = { ...USER, ...over };
  return [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5 }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /SELECT gid,token_version FROM bbs_user/, first: { gid: 1, token_version: 0 } },
    { test: /SELECT uid,credits,golds,rmbs FROM bbs_user WHERE username = \?/, first: u },
    { test: /UPDATE bbs_user SET golds = MAX\(0, golds \+ \?\)/, rows: [], changes: 1 },
    { test: /UPDATE bbs_user SET rmbs = MAX\(0, rmbs \+ \?\)/, rows: [], changes: 1 },
    { test: /UPDATE bbs_user SET credits = credits \+ \?/, rows: [], changes: 1 },
    { test: /INSERT INTO bbs_point_log/, rows: [], changes: 1 },
  ];
}
function env(rs: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rs);
  return { env: { JWT_SECRET: SECRET, SITE_URL: 'http://localhost', DB: db, CACHE: fakeKv(), FILES: {} } as never, calls };
}
const headers = async (): Promise<HeadersInit> => ({
  cookie: `admin_at=${await issueAdminToken(SECRET, 1, 0)}; csrf=t`,
  'content-type': 'application/json',
  'x-csrf-token': 't',
});
beforeEach(() => l0Clear());

describe('PUT /api/admin/points/balance（A3 并发安全）', () => {
  it('只写编辑过的列：未编辑的 golds/rmbs 不产生 UPDATE', async () => {
    const rs = rules();
    const { env: e, calls } = env(rs);
    const res = await app.request(
      '/api/admin/points/balance',
      {
        method: 'PUT',
        headers: await headers(),
        body: JSON.stringify({ username: 'target', exp: 120, golds: 50, rmbs: 20, baseCredits: 100, baseGolds: 50, baseRmbs: 20 }),
      },
      e,
    );
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    expect(calls.some((c) => /UPDATE bbs_user SET golds|UPDATE bbs_user SET rmbs/.test(c.sql))).toBe(false);
    const upd = calls.find((c) => /UPDATE bbs_user SET credits/.test(c.sql));
    expect(upd?.params).toEqual([20, 9, 50, 20, 100]);
    expect(upd?.sql).not.toMatch(/SET golds|SET rmbs/);
  });

  it('并发基数变化 → CAS changes=0 返回冲突，不写其它列', async () => {
    const rs = rules();
    const cs = rs.find((r) => /UPDATE bbs_user SET credits/.test(r.test.source))!;
    cs.changes = 0;
    const { env: e, calls } = env(rs);
    const res = await app.request(
      '/api/admin/points/balance',
      {
        method: 'PUT',
        headers: await headers(),
        body: JSON.stringify({ username: 'target', exp: 120, golds: 50, rmbs: 20, baseCredits: 100, baseGolds: 50, baseRmbs: 20 }),
      },
      e,
    );
    expect(((await res.json()) as { code: number }).code).toBe(Code.VALIDATION_ERROR);
    // 流水 INSERT 的 CAS 守卫绑定「更新后」的 credits（120）；CAS 失败时 credits 仍为 100，不会插入
    const log = calls.find((c) => /INSERT INTO bbs_point_log/.test(c.sql));
    expect(log?.params).toEqual([20, 'admin', expect.any(String), expect.any(Number), 9, 120]);
  });

  it('只编辑 golds：相对增量 + CAS 期望值', async () => {
    const rs = rules();
    const { env: e, calls } = env(rs);
    const res = await app.request(
      '/api/admin/points/balance',
      {
        method: 'PUT',
        headers: await headers(),
        body: JSON.stringify({ username: 'target', exp: 100, golds: 80, rmbs: 20, baseCredits: 100, baseGolds: 50, baseRmbs: 20 }),
      },
      e,
    );
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    const upd = calls.find((c) => /UPDATE bbs_user SET golds/.test(c.sql));
    expect(upd?.params).toEqual([30, 9, 50, 20, 100]);
    expect(upd?.sql).not.toMatch(/SET credits/);
    expect(calls.some((c) => /INSERT INTO bbs_point_log/.test(c.sql))).toBe(false);
  });
});
