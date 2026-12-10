/**
 * A1 私信会话 cid 回归：
 *  1) 会话端点与旧端点发出的 type=7 通知必须带 cid（否则会话列表/unread/详情全按 cid 过滤永不命中）；
 *  2) 会话列表可见、unread 正确、详情非空；
 *  3) 0056 迁移在真实 SQLite 上按 uid 对回填历史 cid=0 通知且幂等。
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { app } from '../src/index';
import { Code } from '@freeidx/shared';
import { fakeD1Sql, fakeKv, type SqlRule } from './helpers/fake-d1';
import { l0Clear } from '../src/core/cache';

const now = Math.floor(Date.now() / 1000);
const SETTING = JSON.stringify({ runlevel: 5, lang: 'zh-cn' });
const USER = (uid: number) => ({
  uid, gid: 1, username: uid === 1 ? 'alice' : 'bob', avatar: 0, password: 'x', salt: '',
  token_version: 0, email: 'a@b.c', threads: 0, posts: 0, ok: 1,
});

interface Notice {
  nid: number; fromuid: number; recvuid: number; message: string;
  create_date: number; isread: number; type: number; cid: number;
}

function makeEnv() {
  const notices: Notice[] = [];
  let nextNid = 100;
  let viewerUid = 1;
  const insertParams: unknown[][] = [];

  const rules: SqlRule[] = [
    { test: /SELECT v FROM bbs_kv WHERE k = \?/, first: { v: SETTING } },
    { test: /SELECT v FROM bbs_cache/, first: null },
    { test: /REPLACE INTO bbs_cache/, rows: [] },
    { test: /DELETE FROM bbs_cache/, rows: [] },
    { test: /FROM bbs_session WHERE sid/, first: () => ({ uid: viewerUid, last_date: now }) },
    { test: /FROM bbs_user WHERE uid = \?/, first: (p: readonly unknown[]) => USER(Number(p[0])) },
    { test: /FROM bbs_group/, rows: [{ gid: 1, name: '管理员', allowattach: 1, allowtop: 1 }] },
    {
      test: /SELECT cid FROM bbs_pm_conversation WHERE uid_low = \? AND uid_high = \?/,
      first: { cid: 9 },
    },
    {
      test: /SELECT cid FROM bbs_pm_conversation WHERE cid = \? AND \(uid_low = \? OR uid_high = \?\)/,
      first: { cid: 9 },
    },
    {
      test: /INSERT INTO bbs_notice/,
      first: (p: readonly unknown[]) => {
        insertParams.push([...p]);
        const nid = ++nextNid;
        notices.push({
          nid, fromuid: Number(p[0]), recvuid: Number(p[1]), create_date: Number(p[2]),
          isread: 0, type: Number(p[3]), message: String(p[4]), cid: Number(p[5] ?? 0),
        });
        return { nid };
      },
    },
    { test: /UPDATE bbs_pm_conversation SET last_nid = \?, last_date = \? WHERE cid = \? AND last_nid < \?/, rows: [] },
    {
      // 会话列表聚合 SQL：末条摘要/unread 只能从 cid=9 的通知取；cid 缺失时 here 返回空。
      test: /FROM bbs_pm_conversation p/,
      rows: () => {
        const mine = notices.filter((n) => n.cid === 9);
        if (!mine.length) return [];
        const last = mine.at(-1)!;
        return [{
          cid: 9, peer: 2, last_date: last.create_date, last_message: last.message,
          last_fromuid: last.fromuid,
          unread: mine.filter((n) => n.recvuid === viewerUid && n.isread === 0).length,
        }];
      },
    },
    {
      test: /SELECT nid,fromuid,message,create_date,isread FROM bbs_notice WHERE cid = \?/,
      rows: () => notices.filter((n) => n.cid === 9),
    },
    {
      test: /UPDATE bbs_notice SET isread = 1 WHERE nid = \? AND recvuid = \?/,
      rows: [],
      apply: (p: readonly unknown[]) => {
        const n = notices.find((x) => x.nid === Number(p[0]));
        if (n && n.recvuid === Number(p[1])) n.isread = 1;
      },
    },
  ];
  const { db, calls } = fakeD1Sql(rules);
  const env = { DB: db, CACHE: fakeKv(), FILES: {}, SITE_URL: 'http://localhost' } as never;
  const post = (path: string, toUid: number) =>
    app.request(path, {
      method: 'POST',
      headers: { cookie: 'sid=sessA; csrf=t', 'x-csrf-token': 't', 'content-type': 'application/json' },
      body: JSON.stringify({ uid: toUid, message: '你好' }),
    }, env);
  return {
    env, calls, notices, insertParams,
    setViewer: (u: number) => { viewerUid = u; },
    sendThread: (uid: number) => post('/api/my/pm/conversations', uid),
    sendLegacy: (uid: number) => post('/api/my/notices/pm', uid),
    list: () => app.request('/api/my/pm/conversations', { headers: { cookie: 'sid=sessA' } }, env),
    messages: () => app.request('/api/my/pm/conversations/9/messages', { headers: { cookie: 'sid=sessA' } }, env),
  };
}

beforeEach(() => l0Clear());

describe('A1 私信会话 cid', () => {
  it('会话端点发送后：通知带 cid=9，会话列表可见且 unread=1，详情非空', async () => {
    const e = makeEnv();
    expect(((await (await e.sendThread(2)).json()) as { code: number }).code).toBe(Code.OK);
    expect(e.insertParams[0]![5]).toBe(9); // fromuid,recvuid,ts,type,message,cid,...

    e.setViewer(2);
    const list = (await (await e.list()).json()) as {
      code: number; data: { list: { cid: number; summary: string; unread: number }[] };
    };
    expect(list.code).toBe(Code.OK);
    expect(list.data.list).toMatchObject([{ cid: 9, unread: 1 }]);
    expect(list.data.list[0]!.summary).toContain('你好');

    const detail = (await (await e.messages()).json()) as {
      code: number; data: { list: { nid: number; fromuid: number; message: string }[] };
    };
    expect(detail.code).toBe(Code.OK);
    expect(detail.data.list.length).toBe(1);
    expect(detail.data.list[0]!.message).toContain('你好');

    // 读过后 unread 归零
    const after = (await (await e.list()).json()) as { data: { list: { unread: number }[] } };
    expect(after.data.list[0]!.unread).toBe(0);
  });

  it('旧端点 /api/my/notices/pm 也复用会话化发送（带 cid + 尾指针回写）', async () => {
    const e = makeEnv();
    const body = (await (await e.sendLegacy(2)).json()) as { code: number; data: { cid: number; nid: number } };
    expect(body.code).toBe(Code.OK);
    expect(body.data.cid).toBe(9);
    expect(e.insertParams[0]![5]).toBe(9);
    expect(e.calls.some((c) => /UPDATE bbs_pm_conversation SET last_nid = \?/.test(c.sql))).toBe(true);
  });

  it('0056 迁移在真实 SQLite 上按 uid 对回填历史通知并补会话尾指针，且幂等', () => {
    const db = new DatabaseSync(':memory:');
    db.exec(`
      CREATE TABLE bbs_notice (
        nid INTEGER PRIMARY KEY AUTOINCREMENT, fromuid INTEGER NOT NULL DEFAULT 0,
        recvuid INTEGER NOT NULL DEFAULT 0, create_date INTEGER NOT NULL DEFAULT 0,
        isread INTEGER NOT NULL DEFAULT 0, type INTEGER NOT NULL DEFAULT 0,
        message TEXT NOT NULL DEFAULT '', cid INTEGER NOT NULL DEFAULT 0,
        reply_to_nid INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE bbs_pm_conversation (
        cid INTEGER PRIMARY KEY AUTOINCREMENT, uid_low INTEGER NOT NULL DEFAULT 0,
        uid_high INTEGER NOT NULL DEFAULT 0, last_nid INTEGER NOT NULL DEFAULT 0,
        last_date INTEGER NOT NULL DEFAULT 0, UNIQUE (uid_low, uid_high)
      );
    `);
    const ins = db.prepare('INSERT INTO bbs_notice (fromuid,recvuid,create_date,type,message) VALUES (?,?,?,?,?)');
    ins.run(1, 2, 100, 7, 'a'); // 正向
    ins.run(2, 1, 120, 7, 'b'); // 反向，须归一到同一会话
    ins.run(3, 4, 90, 7, 'c');
    ins.run(5, 6, 80, 2, 'not pm'); // 非私信不动
    db.prepare('INSERT INTO bbs_pm_conversation (uid_low,uid_high,last_nid,last_date) VALUES (?,?,?,?)').run(1, 2, 130, 130);

    const sql = readFileSync(new URL('../migrations/0056_pm_backfill_cid.sql', import.meta.url), 'utf8');
    db.exec(sql);

    const convs = db.prepare('SELECT uid_low,uid_high,last_nid,last_date FROM bbs_pm_conversation ORDER BY cid').all() as Record<string, number>[];
    expect(convs).toEqual([
      { uid_low: 1, uid_high: 2, last_nid: 130, last_date: 130 }, // 既有尾指针不回退
      { uid_low: 3, uid_high: 4, last_nid: 3, last_date: 90 },
    ]);
    const rows = db.prepare('SELECT nid,cid FROM bbs_notice ORDER BY nid').all() as Record<string, number>[];
    expect(rows.map((r) => r.cid)).toEqual([1, 1, 3, 0]);

    db.exec(sql); // 幂等
    expect(db.prepare('SELECT nid,cid FROM bbs_notice ORDER BY nid').all()).toEqual(rows);
    expect(db.prepare('SELECT COUNT(*) AS c FROM bbs_pm_conversation').get()).toEqual({ c: 2 });
  });
});
