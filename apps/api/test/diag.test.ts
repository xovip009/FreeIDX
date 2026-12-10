/** UI 自检诊断：纯函数 + 公开上报冷却 + admin 只读 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, fakeAssets, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';
import { issueAdminToken } from '../src/core/auth/admin';
import {
  appendIndex,
  appendVid,
  clampDuration,
  diagObjectsKey,
  DIAG_MAX_EVENTS,
  DIAG_MAX_OBJECTS_PER_DAY,
  isDiagKind,
  parseList,
  sanitizeDetail,
} from '../src/modules/diag/core';
import { statDay } from '../src/modules/stats/core';

const SECRET = 'test-secret-long-enough-for-hmac-sha256-1234567890';
const nowSec = () => Math.floor(Date.now() / 1000);
const AUTHOR = { uid: 1, gid: 1, username: 'admin', avatar: 0, password: 'x', salt: '', token_version: 7, email: 'a@b.c', threads: 0, posts: 0 };

function rules(): SqlRule[] {
  return [
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 0, last_date: nowSec() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => AUTHOR },
    { test: /FROM bbs_group/, rows: [{ gid: 1, allowattach: 1 }] },
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
  ];
}

function env() {
  const cache = fakeKv();
  const { db } = fakeD1Sql(rules());
  return { env: { DB: db, CACHE: cache, FILES: fakeAssets(), ASSETS: fakeAssets(), SITE_URL: 'http://localhost', JWT_SECRET: SECRET }, cache };
}

const headers = (): HeadersInit => ({ 'content-type': 'application/json', 'x-csrf-token': 'tok123', cookie: 'csrf=tok123' });
const VID = 'a'.repeat(32);

beforeEach(() => l0Clear());

describe('UI 自检诊断纯函数', () => {
  it('类型白名单与时长裁剪', () => {
    expect(isDiagKind('ui_freeze')).toBe(true);
    expect(isDiagKind('drop_table')).toBe(false);
    expect(clampDuration(1234)).toBe(1234);
    expect(clampDuration(999999)).toBe(180000);
    expect(clampDuration(-1)).toBe(0);
    expect(clampDuration('x')).toBe(0);
  });

  it('detail 去控制字符并限长', () => {
    expect(sanitizeDetail('a\u0000b\u0007c')).toBe('abc');
    expect(sanitizeDetail(undefined)).toBe('');
    expect(sanitizeDetail('x'.repeat(2000)).length).toBe(1500);
  });

  it('索引按上限裁剪、vid 去重', () => {
    const item = (i: number) => ({ key: 'k' + i, t: i, k: 'ui_freeze' as const, d: i });
    let raw: string | null = null;
    for (let i = 0; i < DIAG_MAX_EVENTS + 3; i++) raw = JSON.stringify(appendIndex(raw, item(i)));
    const list = parseList<{ key: string }>(raw);
    expect(list.length).toBe(DIAG_MAX_EVENTS);
    expect(list[0]?.key).toBe('k3');
    expect(appendVid(JSON.stringify(['a', 'b']), 'a')).toEqual(['b', 'a']);
    expect(parseList('not json')).toEqual([]);
  });
});

describe('POST /api/diag', () => {
  it('合法上报写入 KV，非法类型被拒', async () => {
    const e = env();
    const res = await app.request(
      '/api/diag',
      {
        method: 'POST',
        headers: headers(),
        body: JSON.stringify({ vid: VID, kind: 'ui_freeze', durationMs: 9800, detail: JSON.stringify({ path: '/forum/8/new', bc: ['a'] }) }),
      },
      e.env as never,
    );
    const body = (await res.json()) as { code: number; data: { accepted: number; vid: string } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.accepted).toBe(1);
    // 服务端签发 vid（32 hex），不再是客户端自报的 VID
    expect(body.data.vid).toMatch(/^[0-9a-f]{32}$/);
    expect(body.data.vid).not.toBe(VID);
    const evKey = [...e.cache.store.keys()].find((k) => k.startsWith(`diag:ev:${body.data.vid}:`));
    expect(evKey).toBeTruthy();
    expect(JSON.parse(e.cache.store.get(evKey!)!).k).toBe('ui_freeze');
    expect(JSON.parse(e.cache.store.get(`diag:ix:${body.data.vid}`)!).length).toBe(1);
  });

  it('同 vid 30 秒内二次上报被冷却', async () => {
    const e = env();
    const req = () =>
      app.request(
        '/api/diag',
        { method: 'POST', headers: headers(), body: JSON.stringify({ vid: VID, kind: 'long_task', durationMs: 1200 }) },
        e.env as never,
      );
    const first = (await (await req()).json()) as { data: { accepted: number } };
    const second = (await (await req()).json()) as { data: { accepted: number } };
    expect(first.data.accepted).toBe(1);
    expect(second.data.accepted).toBe(0);
  });

  it('B3：随机自报 vid 同 IP 仍冷却，不同 IP 各自独立', async () => {
    const e = env();
    const req = (vid: string, ip: string) =>
      app.request(
        '/api/diag',
        {
          method: 'POST',
          headers: { ...headers(), 'cf-connecting-ip': ip },
          body: JSON.stringify({ vid, kind: 'ui_freeze', durationMs: 9000 }),
        },
        e.env as never,
      );
    const first = (await (await req('a'.repeat(32), '203.0.113.9')).json()) as { data: { accepted: number; vid: string } };
    expect(first.data.accepted).toBe(1);
    expect([...e.cache.store.keys()].some((k) => k.startsWith('diag:cd:'))).toBe(true);
    // 同 IP 换随机 vid：同一服务端签发 vid，仍被冷却
    const second = (await (await req('b'.repeat(32), '203.0.113.9')).json()) as { data: { accepted: number } };
    expect(second.data.accepted).toBe(0);
    // 不同 IP：独立桶
    const other = (await (await req('c'.repeat(32), '203.0.113.10')).json()) as { data: { accepted: number } };
    expect(other.data.accepted).toBe(1);
  });

  it('B3：全局 KV 对象数达上限后拒收，不再无限建 key', async () => {
    const e = env();
    e.cache.store.set(diagObjectsKey(statDay()), String(DIAG_MAX_OBJECTS_PER_DAY));
    const res = await app.request(
      '/api/diag',
      { method: 'POST', headers: { ...headers(), 'cf-connecting-ip': '198.51.100.77' }, body: JSON.stringify({ vid: 'd'.repeat(32), kind: 'ui_freeze', durationMs: 1234 }) },
      e.env as never,
    );
    expect(((await res.json()) as { data: { accepted: number } }).data.accepted).toBe(0);
    expect([...e.cache.store.keys()].some((k) => k.startsWith('diag:ev:'))).toBe(false);
  });

  it('非法类型不写事件', async () => {
    const e = env();
    await app.request(
      '/api/diag',
      { method: 'POST', headers: headers(), body: JSON.stringify({ vid: VID, kind: 'evil', durationMs: 1 }) },
      e.env as never,
    );
    expect([...e.cache.store.keys()].some((k) => k.startsWith('diag:ev:'))).toBe(false);
  });
});

describe('GET /api/admin/diag', () => {
  it('未登录后台 → 403', async () => {
    const e = env();
    const res = await app.request('/api/admin/diag', {}, e.env as never);
    expect(res.status).toBe(403);
  });

  it('管理员可读 vid 列表与事件详情', async () => {
    const e = env();
    const posted = (await (
      await app.request(
        '/api/diag',
        { method: 'POST', headers: headers(), body: JSON.stringify({ vid: VID, kind: 'ui_freeze', durationMs: 12345, detail: '{"path":"/new"}' }) },
        e.env as never,
      )
    ).json()) as { data: { vid: string } };
    const at = await issueAdminToken(SECRET, 1, 7);
    const res = await app.request('/api/admin/diag?vid=' + posted.data.vid, { headers: { cookie: `admin_at=${at}` } }, e.env as never);
    const body = (await res.json()) as { code: number; data: { vids: string[]; events: Array<{ d: number; x: string }> } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.vids).toContain(posted.data.vid);
    expect(body.data.events.length).toBe(1);
    expect(body.data.events[0]?.d).toBe(12345);
    expect(body.data.events[0]?.x).toBe('{"path":"/new"}');
  });
});
