/**
 * B1 附件关联并发防重 + B5 上传配额 TOCTOU。
 * 所有 fake-D1 规则在本文件内定义（共享 helpers/fake-d1.ts 由另一子任务独占）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeR2, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { D1b } from '../src/core/db';
import { associateAttachments } from '../src/modules/attach/routes';

const now = () => Math.floor(Date.now() / 1000);
const authHeaders: HeadersInit = { cookie: 'sid=sessA; csrf=t', 'x-csrf-token': 't', 'content-type': 'application/json' };

beforeEach(() => l0Clear());

/* ------------------------------- B1 -------------------------------- */

function assocRules(onClaim?: (n: number) => void): SqlRule[] {
  let claimCount = 0;
  return [
    {
      test: /UPDATE bbs_attach SET status = 2, tid = \?/,
      rows: [],
      // 模拟真实 D1：同一行只能被第一个关联请求抢到，后续 changes=0
      changes: () => {
        claimCount++;
        onClaim?.(claimCount);
        return claimCount === 1 ? 1 : 0;
      },
    },
    {
      test: /SELECT aid,filename,isimage FROM bbs_attach WHERE uid = \? AND status = 2/,
      rows: [{ aid: 7, filename: 'tmp/1_a.png', isimage: 1 }],
    },
    { test: /UPDATE bbs_attach SET filename = \?, status = 1 WHERE aid = \?/, rows: [], changes: 1 },
    { test: /UPDATE bbs_attach SET status = 0, tid = 0, pid = 0/, rows: [], changes: 1 },
    { test: /UPDATE bbs_post SET images = images \+ \?/, rows: [], changes: 1 },
    { test: /UPDATE bbs_thread SET images = images \+ \?/, rows: [], changes: 1 },
  ];
}

function assocEnv(rules: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rules);
  const r2 = fakeR2();
  let puts = 0;
  const origPut = r2.put.bind(r2);
  r2.put = async (key: string, value: unknown, opts?: { httpMetadata?: { contentType?: string } }) => {
    puts++;
    return origPut(key, value, opts);
  };
  return {
    db, calls, r2, puts: () => puts, resetPuts: () => { puts = 0; },
    env: { FILES: r2, DB: db, CACHE: fakeKv(), SITE_URL: 'http://localhost' } as never,
  };
}

describe('B1 附件关联并发防重', () => {
  it('同一 aid 两次关联：第二次 changes=0 直接返回，不产生第二次 R2 put 与计数累加', async () => {
    const r = assocEnv(assocRules());
    await r.r2.put('tmp/1_a.png', 'PNG');
    // 只统计关联阶段产生的 put，排除上面构造 tmp 原件的写入
    r.resetPuts();
    const args = { db: new D1b(r.db), env: r.env, uid: 1, tid: 9, pid: 100, isfirst: false, aids: [7] };
    await associateAttachments(args);
    expect(r.r2.store.has('tmp/1_a.png')).toBe(false);
    expect([...r.r2.store.keys()].some((k) => /^attach\/\d{6}\/.+\.png$/.test(k))).toBe(true);
    expect(r.puts()).toBe(1);
    const firstCount = r.calls.filter((c) => /UPDATE bbs_post SET images = images/.test(c.sql)).length;
    expect(firstCount).toBe(1);

    // 并发第二次：占位 changes=0 → 立刻返回（不再 SELECT 占位行、不碰 R2 / 计数）
    await associateAttachments(args);
    expect(r.puts()).toBe(1);
    expect(r.calls.filter((c) => /UPDATE bbs_post SET images = images/.test(c.sql)).length).toBe(firstCount);
    expect(r.calls.filter((c) => /UPDATE bbs_attach SET filename = \?, status = 1/.test(c.sql)).length).toBe(1);
  });

  it('R2 写中途失败：占位态归还 status=0、原件仍在 tmp、计数不推进', async () => {
    const rules = assocRules();
    const r = assocEnv(rules);
    await r.r2.put('tmp/1_a.png', 'PNG');
    // 第一次 put（写新 key）即失败 → moved 为空，catch 归还占位态并重抛
    r.r2.put = async () => {
      throw new Error('R2 put failed');
    };
    await expect(
      associateAttachments({ db: new D1b(r.db), env: r.env, uid: 1, tid: 9, pid: 100, isfirst: false, aids: [7] }),
    ).rejects.toThrow('R2 put failed');
    expect(r.calls.some((c) => /UPDATE bbs_attach SET status = 0, tid = 0, pid = 0/.test(c.sql))).toBe(true);
    expect(r.calls.some((c) => /UPDATE bbs_post SET images = images/.test(c.sql))).toBe(false);
  });
});

/* ------------------------------- B5 -------------------------------- */

const SETTING = JSON.stringify({ runlevel: 5, lang: 'zh-cn' });
const MEMBER = { uid: 1, gid: 10, username: 'member', avatar: 7, password: 'x', salt: '', token_version: 0, email: 'a@b.c', threads: 2, posts: 5, credits: 0, vip_expire_at: 0 };
const GROUP_MEMBER = {
  gid: 10, name: '会员', creditsfrom: 0, creditsto: 0,
  allowread: 1, allowthread: 1, allowpost: 1, allowattach: 1, allowdown: 1,
  allowtop: 1, allowupdate: 1, allowdelete: 1, allowmove: 1, allowbanuser: 1, allowdeleteuser: 1, allowviewip: 1,
};
const GROUP_GUEST = { ...GROUP_MEMBER, gid: 0, allowattach: 0 };
const PNG_B64 = btoa(String.fromCharCode(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0x0d));

/** quota 由闭包维护 used；reserve INSERT 的 RETURNING 依守卫模拟（与生产 SQL 同条件） */
function uploadRules(quota: number) {
  let used = 0;
  const rules: SqlRule[] = [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: (p: readonly unknown[]) => p[0] === 'upload_quota_bytes' ? { v: String(quota) } : { v: SETTING } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 1, last_date: now() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => MEMBER },
    { test: /FROM bbs_group/, rows: [GROUP_MEMBER, GROUP_GUEST] },
    {
      test: /INSERT INTO bbs_attach/,
      first: (p: readonly unknown[]) => {
        const size = Number(p[1]);
        if (used + size > Number(p[12])) return null; // 守卫 changes=0 → RETURNING 空
        used += size;
        return { aid: 42 };
      },
    },
    { test: /UPDATE bbs_attach SET status = 0 WHERE aid = \?/, rows: [], changes: 1 },
    { test: /DELETE FROM bbs_attach WHERE aid = \? AND status = 3/, rows: [], changes: 1 },
  ];
  return { rules, used: () => used };
}

function uploadEnv(rules: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rules);
  const r2 = fakeR2();
  let puts = 0;
  const origPut = r2.put.bind(r2);
  r2.put = async (key: string, value: unknown, opts?: { httpMetadata?: { contentType?: string } }) => {
    puts++;
    return origPut(key, value, opts);
  };
  return { env: { DB: db, CACHE: fakeKv(), FILES: r2, SITE_URL: 'http://localhost' } as never, r2, calls, puts: () => puts };
}

async function upload(r: ReturnType<typeof uploadEnv>) {
  return app.request('/api/attachments', {
    method: 'POST', headers: authHeaders,
    body: JSON.stringify({ name: 'a.png', data: PNG_B64, is_image: 1, width: 4, height: 4 }),
  }, r.env);
}

describe('B5 上传配额原子占位', () => {
  it('单次上传超出硬配额 → 拒服，绝不写 R2', async () => {
    const u = uploadRules(10);
    const r = uploadEnv(u.rules);
    const res = await upload(r);
    expect(((await res.json()) as { code: number }).code).toBe(Code.FORM_FILE_TOO_LARGE);
    expect(r.puts()).toBe(0);
    expect(r.r2.store.size).toBe(0);
  });

  it('并发两次接近上限：第一次占位成功、第二次守卫 changes=0 → 只有一次 R2 put', async () => {
    // 单文件 12 字节，配额 18：首次占位 used=12，第二次 12+12=24>18 被守卫拒绝。
    const quota = uploadRules(18);
    const r = uploadEnv(quota.rules);
    const first = await upload(r);
    expect(((await first.json()) as { code: number }).code).toBe(Code.OK);
    expect(r.puts()).toBe(1);
    const second = await upload(r);
    expect(((await second.json()) as { code: number }).code).toBe(Code.FORM_FILE_TOO_LARGE);
    expect(r.puts()).toBe(1); // 超限请求不产生任何 R2 对象
    expect(quota.used()).toBe(12);
  });
});
