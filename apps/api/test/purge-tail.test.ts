/**
 * B2 删尾楼回退守卫：postPurgeStmts 构造的 lastpid 回退 UPDATE 必须带 lastpid = ? 守卫，
 * 读+判之后有更新的回帖抢先覆盖时，回退不得把尾指针改回旧值。
 * 规则全部在本文件内定义（共享 helpers/fake-d1.ts 由另一子任务独占）。
 */
import { describe, it, expect } from 'vitest';
import { fakeD1Sql, type SqlRule } from './helpers/fake-d1';
import { postPurgeStmts } from '../src/core/purge';
import { D1b } from '../src/core/db';

const OLD = 1_000_000_000; // 非当日，避开 todayposts 回退分支

function rules(): SqlRule[] {
  return [
    {
      test: /SELECT p\.pid,p\.tid,p\.uid,p\.isfirst,p\.ok,p\.create_date,t\.fid FROM bbs_post p INNER JOIN bbs_thread/,
      first: () => ({ pid: 100, tid: 9, uid: 1, isfirst: 0, ok: 1, create_date: OLD, fid: 1 }),
    },
    { test: /SELECT lastpid FROM bbs_thread WHERE tid = \?/, first: { lastpid: 100 } },
    {
      test: /SELECT pid,uid,create_date FROM bbs_post WHERE tid = \? AND pid <> \? AND ok = 1/,
      first: { pid: 90, uid: 2, create_date: OLD - 100 },
    },
    { test: /UPDATE bbs_thread SET lastpid = \?, lastuid = \?/, rows: [], apply: () => undefined },
    { test: /UPDATE bbs_user SET posts = posts - 1/, rows: [] },
    { test: /UPDATE bbs_thread SET posts = posts - 1/, rows: [] },
    { test: /DELETE FROM bbs_mypost|DELETE FROM bbs_post_like|DELETE FROM bbs_attach|DELETE FROM bbs_post WHERE pid/, rows: [] },
  ];
}

describe('B2 删尾楼回退守卫', () => {
  it('回退 UPDATE 带 lastpid = ? 守卫，参数末位为被删 pid', async () => {
    const r = fakeD1Sql(rules());
    const d1 = new D1b(r.db);
    const built = await postPurgeStmts(d1, 100);
    expect(built).not.toBeNull();
    await d1.batch(built!.stmts);
    const tail = r.calls.find((c) => /UPDATE bbs_thread SET lastpid = \?, lastuid = \?/.test(c.sql));
    expect(tail).toBeTruthy();
    expect(tail!.sql).toMatch(/WHERE tid = \? AND lastpid = \?/);
    expect(tail!.params).toEqual([90, 2, OLD - 100, 2, 9, 100]);
  });

  it('读判之后尾指针被并发更新（101）：守卫使旧回退失效，不把 lastpid 改回 90', async () => {
    const rs = rules();
    let currentLastpid = 100;
    const applied: number[] = [];
    rs.find((x) => /UPDATE bbs_thread SET lastpid =/.test(x.test.source))!.apply = (p: readonly unknown[]) => {
      // 忠实模拟 SQL 守卫：WHERE lastpid = 被删 pid 才生效
      if (currentLastpid === Number(p[5])) applied.push(Number(p[0]));
    };
    const r = fakeD1Sql(rs);
    const d1 = new D1b(r.db);
    const built = await postPurgeStmts(d1, 100);
    // 模拟并发：读判完成后有新回帖把尾指针推到 101
    currentLastpid = 101;
    await d1.batch(built!.stmts);
    expect(applied).toEqual([]);
  });

  it('无剩余过审回帖时回退到首帖，同样带守卫', async () => {
    const rs = rules();
    rs.find((x) => /AND ok = 1/.test(x.test.source))!.first = null;
    rs.push({ test: /SELECT pid,uid,create_date FROM bbs_post WHERE tid = \? AND isfirst = 1/, first: { pid: 1, uid: 1, create_date: OLD - 200 } });
    const r = fakeD1Sql(rs);
    const d1 = new D1b(r.db);
    const built = await postPurgeStmts(d1, 100);
    await d1.batch(built!.stmts);
    const tail = r.calls.find((c) => /UPDATE bbs_thread SET lastpid = \?, lastuid = \?/.test(c.sql));
    expect(tail!.params).toEqual([1, 1, OLD - 200, 1, 9, 100]);
  });
});
