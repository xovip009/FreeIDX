/** B1 角色授权：空/非正整数 uid 必须被拒；重复授权不得静默报成功 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';

const SECRET = 'test-staff-grant-secret';
const ADMIN = { uid: 2, gid: 1, username: 'admin', avatar: 0, password: 'x', salt: '', token_version: 0, email: 'a@b.c' };

function rules(): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /SELECT gid,token_version FROM bbs_user WHERE uid = \?/, first: ADMIN },
    { test: /FROM bbs_user WHERE uid = \?/, first: { uid: 9 } },
    { test: /FROM bbs_session WHERE sid/, first: { uid: 2, last_date: Math.floor(Date.now() / 1000) } },
    { test: /FROM bbs_group/, rows: [{ gid: 1, allowattach: 1 }] },
    { test: /SELECT fid FROM bbs_forum WHERE fid = \?/, first: { fid: 3 } },
  ];
}

function makeEnv(over: SqlRule[] = []) {
  const { db, calls } = fakeD1Sql([...over, ...rules()]);
  return {
    env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost', JWT_SECRET: SECRET } as never,
    calls,
  };
}

const headers = async (): Promise<HeadersInit> => ({
  cookie: `admin_at=${await issueAdminToken(SECRET, 2, 0)}; csrf=t; sid=s2`,
  'x-csrf-token': 't',
  'content-type': 'application/json',
});

const grant = (body: unknown, env: ReturnType<typeof makeEnv>['env'], h: HeadersInit) =>
  app.request('/api/admin/staff', { method: 'POST', headers: h, body: JSON.stringify(body) }, env);

beforeEach(() => l0Clear());

describe('B1 角色授权 uid 校验与重复提示', () => {
  it('空 uid / 非正整数 uid 被拒，且不会写库（不再被抬成 uid=1）', async () => {
    for (const uid of ['', undefined, 0, -1, 1.5, 'abc']) {
      const { env, calls } = makeEnv([
        { test: /INSERT OR IGNORE INTO bbs_staff_role/, rows: [], changes: 1 },
      ]);
      const res = await grant({ uid, role: 'moderator', fid: 3 }, env, await headers());
      const body = (await res.json()) as { code: number };
      expect(body.code, `uid=${String(uid)}`).toBe(Code.VALIDATION_ERROR);
      expect(calls.some((c) => /INSERT OR IGNORE INTO bbs_staff_role/.test(c.sql)), `uid=${String(uid)}`).toBe(false);
    }
  });

  it('合法 uid 正常授权；重复授权（changes=0）明确回 duplicate=true', async () => {
    const h = await headers();
    const fresh = makeEnv([{ test: /INSERT OR IGNORE INTO bbs_staff_role/, rows: [], changes: 1 }]);
    const first = (await (await grant({ uid: 9, role: 'moderator', fid: 3 }, fresh.env, h)).json()) as {
      code: number;
      message: string;
      data: { ok: boolean; created: boolean; duplicate: boolean };
    };
    expect(first.code).toBe(Code.OK);
    expect(first.data).toMatchObject({ ok: true, created: true, duplicate: false });

    const dup = makeEnv([{ test: /INSERT OR IGNORE INTO bbs_staff_role/, rows: [], changes: 0 }]);
    const second = (await (await grant({ uid: 9, role: 'moderator', fid: 3 }, dup.env, h)).json()) as {
      code: number;
      message: string;
      data: { ok: boolean; created: boolean; duplicate: boolean };
    };
    expect(second.code).toBe(Code.OK);
    expect(second.data).toMatchObject({ ok: true, created: false, duplicate: true });
    /* 文案随 adminLang 变化，不断言具体语种；只要求与「授权成功」不同 + duplicate 标志明确 */
    expect(second.message).not.toBe(first.message);
  });
});
