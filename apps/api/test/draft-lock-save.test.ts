/** B2 云草稿乐观锁：旧基线被拒、客户端时间生效、历史按 id 确定性裁剪、旧调用兼容 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeAssets, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const nowSec = () => Math.floor(Date.now() / 1000);
const AUTHOR = { uid: 1, gid: 1, username: 'alice', avatar: 0, password: 'x', salt: '', token_version: 0, email: 'a@b.c', threads: 0, posts: 0 };
const payload = JSON.stringify({ subject: '草稿标题', html: '<p>正文</p>' });

function rules(): SqlRule[] {
  return [
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 1, last_date: nowSec() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => AUTHOR },
    { test: /FROM bbs_group/, rows: [{ gid: 1, allowattach: 1 }] },
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
  ];
}

function env(over: SqlRule[] = []) {
  const { db, calls } = fakeD1Sql([...over, ...rules()]);
  return {
    env: { DB: db, CACHE: fakeKv(), FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost' },
    calls,
  };
}

const headers: HeadersInit = { 'content-type': 'application/json', cookie: 'sid=sessA; csrf=tok123', 'x-csrf-token': 'tok123' };
const put = (body: unknown, e: never) =>
  app.request('/api/my/drafts', { method: 'PUT', headers, body: JSON.stringify(body) }, e);

beforeEach(() => l0Clear());

describe('B2 云草稿乐观锁 /api/my/drafts PUT', () => {
  it('旧 baseSavedAt 被拒：accepted=false，不写主表/历史，回传云端当前版本', async () => {
    const e = env([
      { test: /SELECT saved_at FROM bbs_user_draft WHERE/, first: { saved_at: 1_700_000_009_000 } },
      { test: /INSERT INTO bbs_user_draft \(uid, kind, target, payload, saved_at\)/, rows: [], changes: 1 },
      { test: /INSERT INTO bbs_user_draft_history/, rows: [] },
      { test: /DELETE FROM bbs_user_draft_history/, rows: [] },
    ]);
    const res = await put(
      { kind: 'compose', target: 0, payload, baseSavedAt: 1_700_000_000_000, clientSavedAt: 1_700_000_010_000 },
      e.env as never,
    );
    const body = (await res.json()) as { code: number; data: { savedAt: number; accepted: boolean } };
    expect(body.code).toBe(Code.OK);
    expect(body.data).toEqual({ savedAt: 1_700_000_009_000, accepted: false });
    expect(e.calls.some((c) => /INSERT INTO bbs_user_draft/.test(c.sql))).toBe(false);
  });

  it('客户端时间生效：clientSavedAt 作为新版本，锁条件用 baseSavedAt 兜底', async () => {
    const e = env([
      { test: /SELECT saved_at FROM bbs_user_draft WHERE/, first: { saved_at: 1000 } },
      { test: /INSERT INTO bbs_user_draft \(uid, kind, target, payload, saved_at\)/, rows: [], changes: 1 },
      { test: /INSERT INTO bbs_user_draft_history/, rows: [] },
      { test: /DELETE FROM bbs_user_draft_history/, rows: [] },
    ]);
    const res = await put(
      { kind: 'compose', target: 0, payload, baseSavedAt: 1000, clientSavedAt: 1_700_000_123_456 },
      e.env as never,
    );
    const body = (await res.json()) as { code: number; data: { savedAt: number; accepted: boolean } };
    expect(body.code).toBe(Code.OK);
    expect(body.data).toEqual({ savedAt: 1_700_000_123_456, accepted: true });
    const upsert = e.calls.find((c) => /ON CONFLICT\(uid, kind, target\)/.test(c.sql));
    expect(upsert?.sql).toContain('WHERE bbs_user_draft.saved_at <= ?');
    expect(upsert?.params).toEqual([1, 'compose', 0, payload, 1_700_000_123_456, 1000]);
  });

  it('同毫秒连续保存：历史裁剪按 id DESC 确定性保留最新 5 条', async () => {
    const e = env([
      { test: /SELECT saved_at FROM bbs_user_draft WHERE/, first: { saved_at: 1000 } },
      { test: /INSERT INTO bbs_user_draft \(uid, kind, target, payload, saved_at\)/, rows: [], changes: 1 },
      { test: /INSERT INTO bbs_user_draft_history/, rows: [] },
      { test: /DELETE FROM bbs_user_draft_history/, rows: [] },
    ]);
    for (let i = 0; i < 2; i++) {
      const res = await put(
        { kind: 'compose', target: 0, payload, baseSavedAt: 1000, clientSavedAt: 1_700_000_000_000 },
        e.env as never,
      );
      expect(((await res.json()) as { data: { accepted: boolean } }).data.accepted).toBe(true);
    }
    const insertCalls = e.calls.filter((c) => /INSERT INTO bbs_user_draft_history/.test(c.sql));
    expect(insertCalls).toHaveLength(2);
    expect(insertCalls[0]?.params[4]).toBe(insertCalls[1]?.params[4]); // 同毫秒
    const trim = e.calls.find((c) => /DELETE FROM bbs_user_draft_history/.test(c.sql));
    expect(trim?.sql).toContain('ORDER BY id DESC LIMIT 5');
    expect(trim?.sql).not.toContain('ORDER BY saved_at DESC LIMIT 5');
    /* 同毫秒下 id 单调递增才是「最新」的判据；fake-D1 不跑 SQL，故断言 SQL 口径而非行集 */
  });

  it('旧前端调用（不带 base/client 字段）保持原行为：服务端时间 + accepted=true', async () => {
    const e = env([
      { test: /INSERT INTO bbs_user_draft \(uid, kind, target, payload, saved_at\)/, rows: [], changes: 1 },
      { test: /INSERT INTO bbs_user_draft_history/, rows: [] },
      { test: /DELETE FROM bbs_user_draft_history/, rows: [] },
    ]);
    const before = Date.now();
    const res = await put({ kind: 'compose', target: 0, payload }, e.env as never);
    const body = (await res.json()) as { data: { savedAt: number; accepted: boolean } };
    expect(body.data.savedAt).toBeGreaterThanOrEqual(before);
    expect(body.data.accepted).toBe(true);
    expect(e.calls.some((c) => /SELECT saved_at FROM bbs_user_draft WHERE/.test(c.sql))).toBe(false);
  });
});
