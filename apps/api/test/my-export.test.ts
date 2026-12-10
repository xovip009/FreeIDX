/** B1 个人数据自助导出：登录保护 / 四类型参数 / CSV 公式注入 / 频控 */
import { describe, it, expect, beforeEach } from 'vitest';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const now = () => Math.floor(Date.now() / 1000);
const AUTHOR = { uid: 1, gid: 1, username: 'admin', password: 'x', salt: '', token_version: 0, email: 'a@b.c', threads: 2, posts: 5 };
const GROUP_ADMIN = { gid: 1, allowread: 1 };

function rules(): SqlRule[] {
  return [
    { test: /FROM bbs_session WHERE sid/, first: (p: readonly unknown[]) => ({ uid: Number(p[0]) === 0 ? 0 : 1, last_date: now() }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: () => AUTHOR },
    { test: /FROM bbs_group/, rows: [GROUP_ADMIN] },
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: JSON.stringify({ runlevel: 5, lang: 'zh-cn' }) } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
  ];
}

function env(over: SqlRule[] = []) {
  const { db, calls } = fakeD1Sql([...over, ...rules()]);
  return { env: { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' }, calls };
}

const headers = (): HeadersInit => ({ cookie: 'sid=sessA; csrf=tok123' });

beforeEach(() => l0Clear());

describe('GET /api/my/export', () => {
  it('未登录 → NOT_LOGIN，不执行导出查询', async () => {
    const e = env([{ test: /FROM bbs_session WHERE sid/, first: () => ({ uid: 0, last_date: now() }) }]);
    const res = await app.request('/api/my/export?type=threads', { headers: headers() }, e.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.NOT_LOGIN);
    expect(e.calls.some((c) => /COUNT\(\*\) AS n FROM bbs_thread/.test(c.sql))).toBe(false);
  });

  it('threads：按 uid 过滤，JSON 信封含 total/page/list', async () => {
    const e = env([
      { test: /SELECT COUNT\(\*\) AS n FROM bbs_thread WHERE uid = \?/, first: { n: 1 } },
      { test: /SELECT tid,fid,subject,summary,tags,lang,ok,create_date,last_date FROM bbs_thread WHERE uid = \?/, rows: [{ tid: 2, subject: '我的主题', ok: 1 }] },
    ]);
    const res = await app.request('/api/my/export?type=threads', { headers: headers() }, e.env as never);
    const body = (await res.json()) as { code: number; data: { type: string; total: number; list: unknown[] } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.type).toBe('threads');
    expect(body.data.total).toBe(1);
    expect(body.data.list).toHaveLength(1);
    const cnt = e.calls.find((c) => /COUNT\(\*\) AS n FROM bbs_thread/.test(c.sql));
    expect(cnt?.params).toContain(1); // 当前 uid
  });

  it('messages：双 uid 参数（收发两侧），只导出与我相关会话', async () => {
    const e = env([
      { test: /SELECT COUNT\(\*\) AS n FROM bbs_notice n WHERE \(n\.recvuid = \? OR n\.fromuid = \?\)/, first: { n: 0 } },
      { test: /SELECT nid,cid,fromuid,recvuid,message,type,isread,create_date FROM bbs_notice n WHERE/, rows: [] },
    ]);
    const res = await app.request('/api/my/export?type=messages', { headers: headers() }, e.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.OK);
    const cnt = e.calls.find((c) => /COUNT\(\*\) AS n FROM bbs_notice/.test(c.sql));
    expect(cnt?.params).toEqual([1, 1]);
  });

  it('posts：回帖正文经付费段脱敏', async () => {
    const e = env([
      { test: /SELECT COUNT\(\*\) AS n FROM bbs_post WHERE uid = \?/, first: { n: 1 } },
      { test: /SELECT pid,tid,isfirst,message_fmt,ok,create_date FROM bbs_post WHERE uid = \?/, rows: [{ pid: 2, tid: 1, message_fmt: '<p>公开</p>[ttPay]付费[/ttPay]' }] },
    ]);
    const res = await app.request('/api/my/export?type=posts', { headers: headers() }, e.env as never);
    const body = (await res.json()) as { code: number; data: { list: { message_fmt: string }[] } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.list).toHaveLength(1);
    expect(body.data.list[0]?.message_fmt).not.toContain('付费');
  });

  it('CSV：Content-Disposition 下载头 + 公式注入前置单引号', async () => {
    const e = env([
      { test: /SELECT COUNT\(\*\) AS n FROM bbs_thread WHERE uid = \?/, first: { n: 1 } },
      { test: /SELECT tid,fid,subject,summary,tags,lang,ok,create_date,last_date FROM bbs_thread WHERE uid = \?/, rows: [{ tid: 2, subject: '=cmd|calc', ok: 1 }] },
    ]);
    const res = await app.request('/api/my/export?type=threads&format=csv', { headers: headers() }, e.env as never);
    expect(res.headers.get('content-type')).toContain('text/csv');
    expect(res.headers.get('content-disposition')).toContain('freeidx-my-threads-page1.csv');
    const text = await res.text();
    expect(text).toContain("'=cmd|calc"); // 公式注入被前置单引号中和
  });

  it('未知 type 回落 threads；size 钳到 ≤100', async () => {
    const e = env([
      { test: /SELECT COUNT\(\*\) AS n FROM bbs_thread WHERE uid = \?/, first: { n: 0 } },
      { test: /SELECT tid,fid,subject,summary,tags,lang,ok,create_date,last_date FROM bbs_thread WHERE uid = \?/, rows: [] },
    ]);
    await app.request('/api/my/export?type=bogus&size=9999', { headers: headers() }, e.env as never);
    const list = e.calls.find((c) => /FROM bbs_thread WHERE uid = \? ORDER BY/.test(c.sql));
    expect(list?.params).toContain(100);
  });

  it('频控超限 → RATE_LIMITED，不执行导出查询', async () => {
    const e = env([{ test: /INSERT INTO bbs_rate_counter/, first: { cnt: 999 } }]);
    const res = await app.request('/api/my/export?type=threads', { headers: headers() }, e.env as never);
    expect(((await res.json()) as { code: number }).code).toBe(Code.RATE_LIMITED);
    expect(e.calls.some((c) => /COUNT\(\*\) AS n FROM bbs_thread/.test(c.sql))).toBe(false);
  });
});
