/**
 * B2 私信会话尾指针单调守卫：只有更大的 nid 才能覆盖 last_nid/last_date。
 * 规则全部在本文件内定义（共享 helpers/fake-d1.ts 由另一子任务独占）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import type { Env } from '../src/types/env';

const now = Math.floor(Date.now() / 1000);
const SETTING = JSON.stringify({ runlevel: 5, lang: 'zh-cn' });
const AUTHOR = { uid: 1, gid: 1, username: 'alice', avatar: 0, password: 'x', salt: '', token_version: 0, email: 'a@b.c', threads: 0, posts: 0 };

function rules(nidOf: () => number, onTail?: (p: readonly unknown[]) => void): SqlRule[] {
  return [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: SETTING } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 1, last_date: now }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: (p: readonly unknown[]) => (Number(p[0]) === 2 ? { uid: 2 } : AUTHOR) },
    { test: /FROM bbs_group/, rows: [{ gid: 1, name: '管理员', allowattach: 1 }] },
    { test: /SELECT cid FROM bbs_pm_conversation WHERE uid_low = \? AND uid_high = \?/, first: { cid: 9 } },
    { test: /INSERT INTO bbs_notice/, first: () => ({ nid: nidOf() }) },
    { test: /UPDATE bbs_pm_conversation SET last_nid = \?, last_date = \? WHERE cid = \? AND last_nid < \?/, rows: [], apply: (p) => onTail?.(p) },
  ];
}

function envOf(rs: SqlRule[]) {
  const { db, calls } = fakeD1Sql(rs);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' } as never, calls };
}

const headers: HeadersInit = { cookie: 'sid=sessA; csrf=t', 'x-csrf-token': 't', 'content-type': 'application/json' };
const send = (env: Env) => app.request('/api/my/pm/conversations', {
  method: 'POST', headers, body: JSON.stringify({ uid: 2, message: '你好' }),
}, env);
beforeEach(() => l0Clear());

describe('B2 私信会话尾指针单调守卫', () => {
  it('回写带 last_nid < ? 守卫，守卫值取本次 nid', async () => {
    const e = envOf(rules(() => 120));
    const res = await send(e.env);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    const upd = e.calls.find((c) => /UPDATE bbs_pm_conversation SET last_nid/.test(c.sql));
    expect(upd).toBeTruthy();
    expect(upd!.sql).toMatch(/WHERE cid = \? AND last_nid < \?/);
    expect(upd!.params[0]).toBe(120);
    expect(upd!.params[3]).toBe(120);
  });

  it('乱序送达（先大 nid 后小 nid）：守卫使 last_nid 停在最大值', async () => {
    let lastNid = 100;
    const applied: number[] = [];
    let nid = 110;
    const e = envOf(rules(() => nid, (p) => {
      const incoming = Number(p[0]);
      if (lastNid < incoming) {
        lastNid = incoming;
        applied.push(incoming);
      }
    }));
    await send(e.env); // nid=110 → 覆盖
    nid = 90;         // 乱序旧消息
    await send(e.env); // 守卫拦截 → 不覆盖
    expect(applied).toEqual([110]);
    expect(lastNid).toBe(110);
    const tails = e.calls.filter((c) => /UPDATE bbs_pm_conversation SET last_nid/.test(c.sql));
    expect(tails.map((c) => Number(c.params[0]))).toEqual([110, 90]);
  });
});
