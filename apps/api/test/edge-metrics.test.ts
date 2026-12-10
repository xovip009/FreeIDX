/**
 * B4 边缘缓存命中率：写侧内存聚合 + 批量 UPSERT，读侧窗口汇总。
 * 纯函数覆盖分类/键/日界/命中率；集成侧用状态化 fake D1 验证多值 UPSERT 与 fail-soft 回并。
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  EDGE_METRIC_FLUSH_AT,
  classifyEdgeKind,
  edgeDayBucket,
  edgeMetricKey,
  flushEdgeMetrics,
  noteEdge,
  pendingEdgeMetricTotal,
  readEdgeOverview,
  resetEdgeMetrics,
} from '../src/core/cache/edge-metrics';
import { D1b } from '../src/core/db';
import { fakeD1Sql, type SqlRule } from './helpers/fake-d1';

/** 状态化 bbs_edge_metric 替身：UPSERT 合并、SELECT 按窗口返回聚合行 */
function metricDb(initial: Array<{ bucket: string; kind: string; state: string; cnt: number }> = []) {
  const rows = new Map(initial.map((r) => [`${r.bucket}|${r.kind}|${r.state}`, { ...r }]));
  const rules: SqlRule[] = [
    {
      test: /INSERT INTO bbs_edge_metric/,
      apply: (params) => {
        for (let i = 0; i < params.length; i += 4) {
          const [bucket, kind, state, cnt] = params.slice(i, i + 4) as [string, string, string, number];
          const k = `${bucket}|${kind}|${state}`;
          const prev = rows.get(k);
          rows.set(k, { bucket, kind, state, cnt: (prev?.cnt ?? 0) + Number(cnt) });
        }
      },
      changes: 1,
    },
    {
      test: /SELECT kind,state,SUM\(cnt\)/,
      rows: (params) =>
        [...rows.values()]
          .filter((r) => r.bucket >= String(params[0]) && r.bucket <= String(params[1]))
          .map((r) => ({ kind: r.kind, state: r.state, cnt: r.cnt })),
    },
  ];
  const fake = fakeD1Sql(rules);
  return { db: D1b.of(fake.db), rows, calls: fake.calls };
}

const ctxWait = () => {
  const jobs: Promise<unknown>[] = [];
  return { jobs, ctx: { waitUntil: (p: Promise<unknown>) => void jobs.push(p) } };
};

beforeEach(() => resetEdgeMetrics());
afterEach(() => resetEdgeMetrics());

describe('B4 纯函数', () => {
  it('classifyEdgeKind：有限基数分类，长尾 URL 不撑爆主键', () => {
    expect(classifyEdgeKind('/api/bootstrap')).toBe('bootstrap');
    expect(classifyEdgeKind('/api/threads')).toBe('thread');
    expect(classifyEdgeKind('/api/threads/42')).toBe('thread');
    expect(classifyEdgeKind('/api/threads/42/hot-posts')).toBe('api'); // 非详情 → 通用 api
    expect(classifyEdgeKind('/files/avatar/a.png')).toBe('binary');
    expect(classifyEdgeKind('/api/attachments/7/preview')).toBe('binary');
    expect(classifyEdgeKind('/sitemap.xml')).toBe('doc');
    expect(classifyEdgeKind('/thread/999')).toBe('shell');
  });

  it('edgeDayBucket：UTC+8 日界', () => {
    expect(edgeDayBucket(Date.parse('2026-11-25T00:00:00Z'))).toBe('2026-11-25');
    expect(edgeDayBucket(Date.parse('2026-11-24T23:59:00Z'))).toBe('2026-11-25');
    expect(edgeDayBucket(Date.parse('2026-11-23T23:59:00Z'))).toBe('2026-11-24');
  });

  it('edgeMetricKey：bucket|kind|state 三段定界', () => {
    expect(edgeMetricKey('2026-11-25', 'api', 'HIT')).toBe('2026-11-25|api|HIT');
  });

  it('flush 阈值常量稳定（避免测试与实现漂移）', () => {
    expect(EDGE_METRIC_FLUSH_AT).toBeGreaterThan(0);
  });
});

describe('B4 写侧聚合', () => {
  it('未达阈值只内存聚合、不写 D1；达标触发一次多值 UPSERT', async () => {
    const { db, calls } = metricDb();
    const { jobs, ctx } = ctxWait();
    for (let i = 0; i < EDGE_METRIC_FLUSH_AT - 1; i++) noteEdge('/api/threads', 'HIT', db, ctx);
    expect(pendingEdgeMetricTotal()).toBe(EDGE_METRIC_FLUSH_AT - 1);
    expect(calls.length).toBe(0); // 未写库

    noteEdge('/api/threads', 'HIT', db, ctx);
    expect(pendingEdgeMetricTotal()).toBe(0); // 已清
    expect(jobs.length).toBe(1);
    await Promise.all(jobs);
    const ins = calls.filter((c) => /INSERT INTO bbs_edge_metric/.test(c.sql));
    expect(ins).toHaveLength(1);
    // 同一 (bucket,kind,state) 聚合为单行、cnt=阈值，而非 N 行
    expect(ins[0]!.sql).toMatch(/VALUES \(\?,\?,\?,\?\)/);
    expect(ins[0]!.params).toEqual([edgeDayBucket(), 'thread', 'HIT', EDGE_METRIC_FLUSH_AT]);
  });

  it('不同 kind/state 各自成行，一次 UPSERT 写多组值', async () => {
    const { db, calls } = metricDb();
    const { jobs, ctx } = ctxWait();
    noteEdge('/api/threads', 'HIT', db, ctx);
    noteEdge('/api/threads', 'MISS', db, ctx);
    noteEdge('/sitemap.xml', 'HIT', db, ctx);
    expect(await flushEdgeMetrics(db)).toBe(true);
    await Promise.all(jobs);
    const ins = calls.find((c) => /INSERT INTO bbs_edge_metric/.test(c.sql))!;
    expect(ins.params).toHaveLength(3 * 4);
    expect(ins.sql.match(/\(\?,\?,\?,\?\)/g)).toHaveLength(3);
  });

  it('flush 失败整批并回内存，下次重试累加不丢', async () => {
    const bad = fakeD1Sql([{ test: /INSERT INTO bbs_edge_metric/, throws: 'D1 write quota' }]);
    const db = D1b.of(bad.db);
    noteEdge('/api/threads', 'HIT', db, undefined);
    noteEdge('/api/threads', 'HIT', db, undefined);
    expect(await flushEdgeMetrics(db)).toBe(false);
    expect(pendingEdgeMetricTotal()).toBe(2); // 整批回并
    // 重试成功
    const good = metricDb();
    noteEdge('/api/threads', 'HIT', good.db, undefined); // 再加 1 → 3
    expect(await flushEdgeMetrics(good.db)).toBe(true);
    expect(good.rows.get(`${edgeDayBucket()}|thread|HIT`)?.cnt).toBe(3);
  });
});

describe('B4 读侧汇总', () => {
  it('readEdgeOverview 先 flush 再按窗口聚合，HIT-STALE 单列、命中率按 HIT 算', async () => {
    const today = edgeDayBucket();
    const { db } = metricDb([
      { bucket: today, kind: 'thread', state: 'HIT', cnt: 30 },
      { bucket: today, kind: 'thread', state: 'MISS', cnt: 10 },
      { bucket: today, kind: 'thread', state: 'HIT-STALE', cnt: 10 },
      { bucket: today, kind: 'binary', state: 'HIT', cnt: 50 },
    ]);
    const ov = await readEdgeOverview(db, 7);
    expect(ov.hit).toBe(80);
    expect(ov.miss).toBe(10);
    expect(ov.stale).toBe(10);
    expect(ov.hitRate).toBe(Math.round((80 / 100) * 1000) / 10); // 80%
    // binary 命中 50，thread 合计 50（30+10+10）——总量相等，排序稳定保留插入顺序
    expect(ov.byKind.map((k) => k.kind).sort()).toEqual(['binary', 'thread']);
    expect(ov.byKind.find((k) => k.kind === 'thread')?.stale).toBe(10);
  });

  it('空库返回全零且不抛错', async () => {
    const { db } = metricDb();
    const ov = await readEdgeOverview(db, 7);
    expect(ov).toEqual({ hit: 0, miss: 0, stale: 0, hitRate: 0, byKind: [] });
  });
});
