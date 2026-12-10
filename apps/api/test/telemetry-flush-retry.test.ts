/** C2 遥测：30s flush × 60s 冷却契约 + 被拒批次回滚入队（纯队列逻辑回归） */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeAssets, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { drain, pushItem, rollback } from '../../web/src/lib/telemetry-queue';

const SECRET = 'test-telemetry-flush-secret';
const nowSec = () => Math.floor(Date.now() / 1000);
const AUTHOR = { uid: 1, gid: 1, username: 'admin', avatar: 0, password: 'x', salt: '', token_version: 0, email: 'a@b.c', threads: 0, posts: 0 };
const VID = 'f'.repeat(32);

function rules(): SqlRule[] {
  return [
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 0, last_date: nowSec() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => AUTHOR },
    { test: /FROM bbs_group/, rows: [{ gid: 1, allowattach: 1 }] },
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /INSERT INTO bbs_client_metric/, rows: [] },
  ];
}

function env() {
  const cache = fakeKv();
  const { db } = fakeD1Sql(rules());
  return {
    env: {
      DB: db, CACHE: cache, FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost', JWT_SECRET: SECRET,
    },
    cache,
  };
}

const headers: HeadersInit = { 'content-type': 'application/json', 'x-csrf-token': 'tok123', cookie: 'csrf=tok123' };
const report = (vid: string, e: never) =>
  app.request(
    '/api/telemetry',
    { method: 'POST', headers, body: JSON.stringify({ vid, items: [{ kind: 'fcp', value: 900 }] }) },
    e,
  );

beforeEach(() => l0Clear());

describe('C2 遥测队列回滚', () => {
  it('flush 取出后服务端冷却拒绝，整批重新入队；下一次 flush 再取走', () => {
    const queue: { kind: string; value: number }[] = [];
    pushItem(queue, { kind: 'js_error', value: 0 }, 20);
    pushItem(queue, { kind: 'fcp', value: 900 }, 20);

    const first = drain(queue);
    expect(first).toHaveLength(2);
    expect(queue).toHaveLength(0);

    // 服务端 60s 冷却拒绝（accepted=0）⇒ 前端回滚
    rollback(queue, first, 20);
    expect(queue).toEqual(first);

    const second = drain(queue);
    expect(second).toHaveLength(2);
    expect(queue).toHaveLength(0);
  });

  it('回滚后队列有界：超出上限时裁掉队尾，不无限增长', () => {
    const queue: number[] = [];
    for (let i = 0; i < 20; i++) pushItem(queue, i, 20);
    const items = drain(queue);
    pushItem(queue, 999, 20); // 上报期间新到的一条
    rollback(queue, items, 20);
    expect(queue).toHaveLength(20);
    expect(queue[0]).toBe(0); // 被拒的批次优先留在队首
  });
});

describe('POST /api/telemetry 冷却契约', () => {
  it('间隔 30s 的第二次 flush 被冷却拒绝，回传 retryAfterMs 供前端调度', async () => {
    const e = env();
    const first = (await (await report(VID, e.env as never)).json()) as { code: number; data: { accepted: number } };
    expect(first.code).toBe(Code.OK);
    expect(first.data.accepted).toBe(1);

    const key = [...e.cache.store.keys()].find((k) => k.startsWith('tele:cooldown:'));
    expect(key).toBeTruthy();
    const stored = Number(e.cache.store.get(key!));
    e.cache.store.set(key!, String(stored - 30_000)); // 模拟 30s 后第二次定时 flush

    const second = (await (await report(VID, e.env as never)).json()) as {
      code: number;
      data: { accepted: number; retryAfterMs?: number };
    };
    expect(second.data.accepted).toBe(0);
    expect(second.data.retryAfterMs).toBeGreaterThan(0);
    expect(second.data.retryAfterMs).toBeLessThanOrEqual(30_000 + 1_000);

    /* 再过 30s（累计 60s）应恢复接收，验证「回滚的批次下次能成功上报」 */
    const stored2 = Number(e.cache.store.get(key!));
    e.cache.store.set(key!, String(stored2 - 30_000));
    const third = (await (await report(VID, e.env as never)).json()) as { data: { accepted: number } };
    expect(third.data.accepted).toBe(1);
  });
});
