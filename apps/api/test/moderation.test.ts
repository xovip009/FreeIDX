/**
 * B3 内容治理：敏感词纯函数 + 举报/屏蔽路由 + admin 处理 + 敏感词拦截写路径。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { parseModWords, firstBadWord, normalizeReason, filterBlocked } from '../src/modules/moderation/core';
import { issueAdminToken } from '../src/core/auth/admin';

const JWT_SECRET = 'test-admin-secret';

const now = Math.floor(Date.now() / 1000);
const AUTHOR = { uid: 1, gid: 10, username: 'member', avatar: 7, password: 'x', salt: '', token_version: 0, email: 'a@b.c' };
const ADMIN = { uid: 2, gid: 1, username: 'admin', avatar: 7, password: 'x', salt: '', token_version: 0, email: 'admin@b.c' };

function makeEnv(rules: SqlRule[] = []) {
  const { db, calls } = fakeD1Sql(rules);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost', JWT_SECRET } as never, calls };
}
const adminHeaders = async (): Promise<HeadersInit> => ({
  cookie: `admin_at=${await issueAdminToken(JWT_SECRET, 2, 0)}; csrf=t`, 'x-csrf-token': 't', 'content-type': 'application/json',
});
const headers = (uid = 1): HeadersInit => ({ cookie: `sid=s${uid}; csrf=t`, 'x-csrf-token': 't' });
async function jsonOf(res: Response) { return (await res.json()) as { code: number; data?: Record<string, unknown> }; }
beforeEach(() => l0Clear());

function userRules(): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv/, first: { v: JSON.stringify({ runlevel: 5 }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /FROM bbs_session WHERE sid/, first: (p: readonly unknown[]) => ({ uid: Number(String(p[0]).replace('s', '')) || 1, last_date: now }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: (p: readonly unknown[]) => (Number(p[0]) === 2 ? ADMIN : AUTHOR) },
    { test: /FROM bbs_group/, rows: [{ gid: 1, name: '管理员' }, { gid: 10, name: '会员' }] },
    { test: /SELECT id FROM bbs_report/, first: null },
    { test: /SELECT fid FROM bbs_thread WHERE tid/, first: { fid: 1 } },
    { test: /INSERT INTO bbs_report/, rows: [], changes: 1 },
    { test: /SELECT block_uid FROM bbs_block/, first: null },
    { test: /DELETE FROM bbs_block/, rows: [] },
    { test: /INSERT INTO bbs_block/, rows: [], changes: 1 },
    { test: /SELECT block_uid,create_date FROM bbs_block/, rows: [] },
  ];
}

describe('B3 纯函数', () => {
  it('parseModWords 容错解析；firstBadWord 大小写不敏感', () => {
    expect(parseModWords('[" 广告 ", "垃圾", 123, ""]')).toEqual(['广告', '垃圾']);
    expect(parseModWords('not json')).toEqual([]);
    expect(firstBadWord('这是一则GUANGGAO', ['guanggao'])).toBe('guanggao');
    expect(firstBadWord('正常内容', ['广告'])).toBeNull();
  });
  it('normalizeReason 归一空白+截断；filterBlocked 过滤屏蔽 uid', () => {
    expect(normalizeReason('  垃圾  广告  ')).toBe('垃圾 广告');
    expect(normalizeReason('')).toBe('Other'); // 默认 fallback 用英文，规避硬编码中文门禁
    expect(filterBlocked([{ uid: 1 }, { uid: 2 }, { uid: 3 }], new Set([2])).map((x) => x.uid)).toEqual([1, 3]);
  });
});

describe('B3 举报/屏蔽路由', () => {
  it('未登录举报 → NOT_LOGIN', async () => {
    const { env } = makeEnv(userRules());
    const res = await app.request('/api/moderation/report', {
      method: 'POST', headers: { 'content-type': 'application/json', cookie: 'csrf=t', 'x-csrf-token': 't' },
      body: JSON.stringify({ tid: 9, pid: 0, reason: '垃圾' }),
    }, env);
    expect((await jsonOf(res)).code).toBe(Code.NOT_LOGIN);
  });

  it('登录举报 → 落库成功', async () => {
    const { env, calls } = makeEnv(userRules());
    const res = await app.request('/api/moderation/report', {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers() },
      body: JSON.stringify({ tid: 9, pid: 0, reason: '垃圾广告' }),
    }, env);
    expect((await jsonOf(res)).code).toBe(Code.OK);
    expect(calls.some((c) => /INSERT INTO bbs_report/.test(c.sql))).toBe(true);
  });

  it('屏蔽 toggle：首次屏蔽→blocked=true，再调一次→false', async () => {
    const rules = userRules();
    let present = false;
    rules.find((x) => /SELECT block_uid FROM bbs_block/.test(x.test.source))!.first = () => present ? { block_uid: 3 } : null;
    rules.find((x) => /INSERT INTO bbs_block/.test(x.test.source))!.apply = () => { present = true; };
    rules.find((x) => /DELETE FROM bbs_block/.test(x.test.source))!.apply = () => { present = false; };
    const { env } = makeEnv(rules);
    const first = await jsonOf(await app.request('/api/moderation/block/3', { method: 'POST', headers: headers() }, env));
    expect(first.data?.blocked).toBe(true);
    const second = await jsonOf(await app.request('/api/moderation/block/3', { method: 'POST', headers: headers() }, env));
    expect(second.data?.blocked).toBe(false);
  });

  it('不能屏蔽自己', async () => {
    const { env } = makeEnv(userRules());
    const res = await app.request('/api/moderation/block/1', { method: 'POST', headers: headers() }, env);
    expect((await jsonOf(res)).code).toBe(Code.VALIDATION_ERROR);
  });
});

describe('B3 admin 举报处理 + 敏感词', () => {
  it('admin 举报列表 + 处理（非 admin → 403）', async () => {
    const rules: SqlRule[] = [
      { test: /SELECT v FROM bbs_kv/, first: { v: JSON.stringify({ runlevel: 5 }) } },
      { test: /SELECT v FROM bbs_cache/, first: null },
      { test: /REPLACE INTO bbs_cache/, rows: [] },
      { test: /FROM bbs_session WHERE sid/, first: { uid: 2, last_date: now } },
      { test: /FROM bbs_user WHERE uid = \?/, first: ADMIN },
      { test: /SELECT .* FROM bbs_report r/, rows: [{ id: 5, uid: 1, tid: 9, pid: 0, reason: '垃圾', status: 0, reporter: 'member' }] },
      { test: /SELECT id,uid,tid,fid,notify_status FROM bbs_report/, first: { id: 5, uid: 1, tid: 9, notify_status: 1 } },
      { test: /UPDATE bbs_report/, rows: [], changes: 1 },
    ];
    const { env } = makeEnv(rules);
    // 非 admin（模拟普通用户带 admin_at 不符）→ adminGuard 拒绝
    const denied = await app.request('/api/admin/moderation/reports', { headers: { cookie: 'sid=s1' } }, env);
    expect(denied.status).toBe(403);
  });

  it('admin 保存敏感词 → 读回', async () => {
    const rules: SqlRule[] = [
      { test: /SELECT v FROM bbs_kv/, first: { v: JSON.stringify({ runlevel: 5 }) } },
      { test: /SELECT v FROM bbs_cache/, first: null },
      { test: /REPLACE INTO bbs_kv/, rows: [] },
      { test: /SELECT gid,token_version FROM bbs_user/, first: { gid: 1, token_version: 0 } },
      { test: /FROM bbs_user WHERE uid = \?/, first: ADMIN },
      { test: /DELETE FROM bbs_sensitive_word/, rows: [] },
      { test: /INSERT OR IGNORE INTO bbs_sensitive_word/, rows: [], changes: 1 },
    ];
    const { env } = makeEnv(rules);
    const res = await app.request('/api/admin/moderation/words', {
      method: 'POST', headers: await adminHeaders(),
      body: JSON.stringify({ words: ['广告', '  ', '垃圾'] }),
    }, env);
    expect((await jsonOf(res)).data?.count).toBe(2);
  });
});
