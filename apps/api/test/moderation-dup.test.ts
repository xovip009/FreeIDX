/**
 * B4 举报并发防重（部分唯一索引 + UNIQUE 冲突转业务错误）
 * + B6 敏感词保存单事务 / mod_words 单一写入口。
 * 规则全部在本文件内定义（共享 helpers/fake-d1.ts 由另一子任务独占）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';

const JWT_SECRET = 'test-admin-secret';
const now = Math.floor(Date.now() / 1000);
const SETTING = JSON.stringify({ runlevel: 5, lang: 'zh-cn' });
const AUTHOR = { uid: 1, gid: 10, username: 'member', avatar: 7, password: 'x', salt: '', token_version: 0, email: 'a@b.c' };
const ADMIN = { uid: 2, gid: 1, username: 'admin', avatar: 7, password: 'x', salt: '', token_version: 0, email: 'admin@b.c' };

const headers: HeadersInit = { cookie: 'sid=s1; csrf=t', 'x-csrf-token': 't', 'content-type': 'application/json' };
const adminHeaders = async (): Promise<HeadersInit> => ({
  cookie: `admin_at=${await issueAdminToken(JWT_SECRET, 2, 0)}; csrf=t`, 'x-csrf-token': 't', 'content-type': 'application/json',
});
beforeEach(() => l0Clear());

function reportRules(): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: SETTING } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 1, last_date: now }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => AUTHOR },
    { test: /FROM bbs_group/, rows: [{ gid: 1, name: '管理员' }, { gid: 10, name: '会员' }] },
    { test: /SELECT id FROM bbs_report/, first: null },
    { test: /SELECT fid FROM bbs_thread WHERE tid/, first: { fid: 1 } },
    { test: /INSERT INTO bbs_report/, rows: [], changes: 1 },
  ];
}

function envOf(rules: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rules);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost', JWT_SECRET } as never, calls, db };
}

async function jsonOf(res: Response) { return (await res.json()) as { code: number }; }

describe('B4 举报并发防重', () => {
  const body = JSON.stringify({ tid: 9, pid: 0, reason: '垃圾广告' });

  it('正常举报落库成功', async () => {
    const e = envOf(reportRules());
    const res = await app.request('/api/moderation/report', { method: 'POST', headers, body }, e.env);
    expect((await jsonOf(res)).code).toBe(Code.OK);
    expect(e.calls.some((c) => /INSERT INTO bbs_report/.test(c.sql))).toBe(true);
  });

  it('落库侧 UNIQUE 冲突（并发双通过前置查重）→ 复用 moderation.duplicate 业务错误，不泄漏 500', async () => {
    const rules = reportRules();
    rules.find((x) => /INSERT INTO bbs_report/.test(x.test.source))!.throws = 'UNIQUE constraint failed: bbs_report.uid, bbs_report.tid, bbs_report.pid';
    const e = envOf(rules);
    const res = await app.request('/api/moderation/report', { method: 'POST', headers, body }, e.env);
    expect((await jsonOf(res)).code).toBe(Code.VALIDATION_ERROR);
  });

  it('非 UNIQUE 的 DB 异常照常抛出（不被误吞成「已举报」）', async () => {
    const rules = reportRules();
    rules.find((x) => /INSERT INTO bbs_report/.test(x.test.source))!.throws = 'database is locked';
    const e = envOf(rules);
    const res = await app.request('/api/moderation/report', { method: 'POST', headers, body }, e.env);
    expect((await jsonOf(res)).code).not.toBe(Code.VALIDATION_ERROR);
  });
});

/* ------------------------------- B6 -------------------------------- */

function wordsRules(): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: SETTING } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /SELECT gid,token_version FROM bbs_user/, first: { gid: 1, token_version: 0 } },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => ADMIN },
    { test: /SELECT COUNT\(\*\) AS c FROM bbs_sensitive_word/, first: { c: 0 } },
    { test: /SELECT word FROM bbs_sensitive_word WHERE enabled = 1/, rows: [{ word: 'v2词' }] },
    { test: /DELETE FROM bbs_sensitive_word/, rows: [] },
    { test: /INSERT OR IGNORE INTO bbs_sensitive_word/, rows: [], changes: 1 },
    { test: /REPLACE INTO bbs_kv/, rows: [] },
  ];
}

/** 包装 db.batch 统计批次数与批内语句，验证「DELETE + INSERT + KV」确实同一事务 */
function wordsEnv(rules: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rules);
  const batches: { sql: string; params: readonly unknown[] }[][] = [];
  const origBatch = db.batch;
  db.batch = (async (stmts: { all?: () => Promise<unknown> }[]) => {
    // 从 fake 的 stmt 闭包无法直接取 SQL，用 prepare 调用记录反推批内语句数：
    // batch 执行期间每次 .all() 都会 resolve 一条已记录的 SQL，故在 batch 前后切片段。
    // 抛错时也要记录（B6 失败用例要断言 batch 确实被调用过），故用 try/finally。
    const from = calls.length;
    try {
      return await origBatch(stmts as never);
    } finally {
      batches.push(calls.slice(from).map((c) => ({ sql: c.sql, params: c.params })));
    }
  }) as typeof db.batch;
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost', JWT_SECRET } as never, calls, batches };
}

describe('B6 敏感词保存事务与单一写入口', () => {
  it('旧接口全量保存：DELETE + N 条 INSERT + KV REPLACE 合入单个 db.batch', async () => {
    const e = wordsEnv(wordsRules());
    const res = await app.request('/api/admin/moderation/words', {
      method: 'POST', headers: await adminHeaders(), body: JSON.stringify({ words: ['广告', '垃圾'] }),
    }, e.env);
    expect((await jsonOf(res)).code).toBe(Code.OK);
    expect(e.batches).toHaveLength(1);
    const batch = e.batches[0]!;
    expect(batch.filter((c) => /DELETE FROM bbs_sensitive_word/.test(c.sql))).toHaveLength(1);
    expect(batch.filter((c) => /INSERT OR IGNORE INTO bbs_sensitive_word/.test(c.sql))).toHaveLength(2);
    expect(batch.filter((c) => /REPLACE INTO bbs_kv/.test(c.sql))).toHaveLength(1);
    const kv = batch.find((c) => /REPLACE INTO bbs_kv/.test(c.sql))!;
    expect(kv.params[0]).toBe('mod_words');
    expect(JSON.parse(String(kv.params[1]))).toEqual(['广告', '垃圾']);
  });

  it('中途失败：batch 抛错 → 响应错误（真实 D1 下整批回滚，词库与 KV 不会分叉）', async () => {
    const rules = wordsRules();
    rules.find((x) => /INSERT OR IGNORE INTO bbs_sensitive_word/.test(x.test.source))!.throws = 'insert failed';
    const e = wordsEnv(rules);
    const res = await app.request('/api/admin/moderation/words', {
      method: 'POST', headers: await adminHeaders(), body: JSON.stringify({ words: ['广告'] }),
    }, e.env);
    expect((await jsonOf(res)).code).not.toBe(Code.OK);
    expect(e.batches).toHaveLength(1);
  });

  it('旧接口与 v2 CRUD 共用同一条 KV 写入 SQL（互斥覆盖风险消除）', async () => {
    const e1 = wordsEnv(wordsRules());
    await app.request('/api/admin/moderation/words', {
      method: 'POST', headers: await adminHeaders(), body: JSON.stringify({ words: ['旧词'] }),
    }, e1.env);
    const oldKv = e1.calls.find((c) => /REPLACE INTO bbs_kv/.test(c.sql))!;

    const e2 = wordsEnv(wordsRules());
    await app.request('/api/admin/moderation/words/v2', {
      method: 'POST', headers: await adminHeaders(), body: JSON.stringify({ word: 'v2词' }),
    }, e2.env);
    const v2Kv = e2.calls.find((c) => /REPLACE INTO bbs_kv/.test(c.sql))!;
    expect(v2Kv.sql).toBe(oldKv.sql);
    expect(JSON.parse(String(v2Kv.params[1]))).toEqual(['v2词']);
  });
});
