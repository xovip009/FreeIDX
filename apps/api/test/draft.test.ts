/** A1 草稿云同步：登录校验、主表 UPSERT、历史版本读取、删除清库 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeAssets, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const nowSec = () => Math.floor(Date.now() / 1000);
const AUTHOR = { uid: 1, gid: 1, username: 'alice', avatar: 0, password: 'x', salt: '', token_version: 0, email: 'a@b.c', threads: 0, posts: 0 };

function rules(): SqlRule[] {
  return [
    { test: /FROM bbs_session WHERE sid/, first: (p: readonly unknown[]) => ({ uid: Number(p[0]) === 0 ? 0 : 1, last_date: nowSec() }) },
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
  return { env: { DB: db, CACHE: fakeKv(), FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost' }, calls };
}

const headers = (): HeadersInit => ({ 'content-type': 'application/json', cookie: 'sid=sessA; csrf=tok123', 'x-csrf-token': 'tok123' });
const payload = JSON.stringify({ subject: '草稿标题', html: '<p>正文</p>', savedAt: 0 });

beforeEach(() => l0Clear());

describe('A1 草稿云同步 /api/my/drafts', () => {
  it('未登录 → NOT_LOGIN', async () => {
    const e = env([{ test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 0, last_date: nowSec() }) }]);
    const res = await app.request('/api/my/drafts?kind=compose', { headers: headers() }, e.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NOT_LOGIN);
  });

  it('PUT 写主表 + 历史，payload 超限拒绝', async () => {
    const e = env([
      { test: /INSERT INTO bbs_user_draft \(uid, kind, target, payload, saved_at\)/, rows: [] },
      { test: /INSERT INTO bbs_user_draft_history/, rows: [] },
      { test: /DELETE FROM bbs_user_draft_history/, rows: [] },
    ]);
    const res = await app.request(
      '/api/my/drafts',
      { method: 'PUT', headers: headers(), body: JSON.stringify({ kind: 'compose', target: 0, payload }) },
      e.env as never,
    );
    const body = (await res.json()) as { code: number; data: { savedAt: number } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.savedAt).toBeGreaterThan(0);
    expect(e.calls.some((x) => /INSERT INTO bbs_user_draft_history/.test(x.sql))).toBe(true);
    expect(e.calls.some((x) => /DELETE FROM bbs_user_draft_history/.test(x.sql))).toBe(true);

    const bad = await app.request(
      '/api/my/drafts',
      { method: 'PUT', headers: headers(), body: JSON.stringify({ kind: 'compose', payload: 'x'.repeat(200_001) }) },
      e.env as never,
    );
    expect(((await bad.json()) as { code: number }).code).toBe(Code.VALIDATION_ERROR);
  });

  it('GET 读回主表快照与历史列表', async () => {
    const e = env([
      { test: /SELECT payload, saved_at FROM bbs_user_draft WHERE/, first: { payload, saved_at: 1700000000000 } },
      {
        test: /SELECT id, payload, saved_at FROM bbs_user_draft_history/,
        rows: [{ id: 7, payload, saved_at: 1699990000000 }],
      },
    ]);
    const res = await app.request('/api/my/drafts?kind=reply&target=9', { headers: headers() }, e.env as never);
    const body = (await res.json()) as { code: number; data: { draft: { payload: string }; history: { id: number }[] } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.draft.payload).toBe(payload);
    expect(body.data.history[0]?.id).toBe(7);
  });

  it('DELETE 主表与历史一并清空', async () => {
    const e = env([
      { test: /DELETE FROM bbs_user_draft WHERE/, rows: [] },
      { test: /DELETE FROM bbs_user_draft_history/, rows: [] },
    ]);
    const res = await app.request('/api/my/drafts?kind=compose', { method: 'DELETE', headers: headers() }, e.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    expect(e.calls.filter((x) => /DELETE FROM bbs_user_draft/.test(x.sql)).length).toBe(2);
  });
});
