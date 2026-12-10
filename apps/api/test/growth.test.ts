/** A2 每日任务 / A4 帖子打赏：纯函数确定性 + 登录校验 + 任务进度/领取态 + 打赏档位 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeAssets, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { parseDailyTasks, normalizeTip, taskBizKey, tipBizKey, TIP_AMOUNTS } from '../src/modules/growth/core';

const nowSec = () => Math.floor(Date.now() / 1000);
const AUTHOR = { uid: 1, gid: 1, username: 'alice', avatar: 0, password: 'x', salt: '', token_version: 0, email: 'a@b.c', threads: 0, posts: 0 };

const day = Math.floor(nowSec() / 86400);

function baseRules(): SqlRule[] {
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
  const { db, calls } = fakeD1Sql([...over, ...baseRules()]);
  return { env: { DB: db, CACHE: fakeKv(), FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost' }, calls };
}

const headers = (): HeadersInit => ({ 'content-type': 'application/json', cookie: 'sid=sessA; csrf=tok123', 'x-csrf-token': 'tok123' });

beforeEach(() => l0Clear());

describe('成长激励纯函数', () => {
  it('parseDailyTasks：非法 JSON 回落默认，配置覆盖生效且夹取范围', () => {
    expect(parseDailyTasks(null).map((x) => x.key)).toEqual(['thread', 'reply', 'checkin']);
    const custom = parseDailyTasks(JSON.stringify({ reply: { target: 2, reward: 50 }, thread: { target: -1 } }));
    expect(custom.find((x) => x.key === 'reply')).toMatchObject({ target: 2, reward: 50 });
    expect(custom.find((x) => x.key === 'thread')?.target).toBe(1); // 非法回落默认
  });

  it('打赏档位只接受白名单整数', () => {
    expect(normalizeTip('5')).toBe(5);
    expect(normalizeTip(100)).toBe(100);
    expect(normalizeTip(3)).toBeNull();
    expect(normalizeTip(5.5)).toBeNull();
    expect(normalizeTip('abc')).toBeNull();
    expect([...TIP_AMOUNTS]).toEqual([1, 5, 10, 50, 100]);
  });

  it('幂等键含 uid/目标/日或分钟，互不碰撞', () => {
    expect(taskBizKey(1, 'thread', day)).not.toBe(taskBizKey(2, 'thread', day));
    expect(taskBizKey(1, 'thread', day)).not.toBe(taskBizKey(1, 'reply', day));
    expect(tipBizKey(1, 9, 100)).not.toBe(tipBizKey(1, 10, 100));
  });
});

describe('A2 /api/my/tasks', () => {
  it('未登录 → NOT_LOGIN', async () => {
    const e = env([{ test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 0, last_date: nowSec() }) }]);
    const res = await app.request('/api/my/tasks', { headers: headers() }, e.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NOT_LOGIN);
  });

  it('登录返回三项任务与进度，领取态按 biz_key 判定', async () => {
    const e = env([
      { test: /SELECT COUNT\(\*\) AS c FROM bbs_thread WHERE uid = \?/, first: { c: 2 } },
      { test: /SELECT COUNT\(\*\) AS c FROM bbs_post WHERE uid = \?/, first: { c: 1 } },
      { test: /SELECT COUNT\(\*\) AS c FROM bbs_checkin WHERE uid = \?/, first: { c: 1 } },
      { test: /SELECT biz_key FROM bbs_point_log WHERE/, rows: [{ biz_key: taskBizKey(1, 'thread', day) }] },
      { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: '{"tt_daily_tasks":{"reply":{"target":2}}}' } },
    ]);
    const res = await app.request('/api/my/tasks', { headers: headers() }, e.env as never);
    const body = (await res.json()) as { code: number; data: { day: number; list: { key: string; done: boolean; claimed: boolean }[] } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.day).toBe(day);
    const thread = body.data.list.find((x) => x.key === 'thread')!;
    const reply = body.data.list.find((x) => x.key === 'reply')!;
    expect(thread.done).toBe(true);
    expect(thread.claimed).toBe(true);
    expect(reply.done).toBe(false); // 进度 1 < 自定义 target 2
  });
});

describe('A4 /api/threads/:tid/tip', () => {
  it('未登录 → NOT_LOGIN', async () => {
    const e = env([{ test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 0, last_date: nowSec() }) }]);
    const res = await app.request('/api/threads/9/tip', {
      method: 'POST', headers: headers(), body: JSON.stringify({ amount: 10 }),
    }, e.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NOT_LOGIN);
  });

  it('非法档位 → 参数错误，不产生扣费', async () => {
    const e = env();
    const res = await app.request('/api/threads/9/tip', {
      method: 'POST', headers: headers(), body: JSON.stringify({ amount: 3 }),
    }, e.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.VALIDATION_ERROR);
    expect(e.calls.some((x) => /UPDATE bbs_user SET credits/.test(x.sql))).toBe(false);
  });
});
