/**
 * AI 扩展纯逻辑单测（#15）：quota/rate 计数、system prompt、SSE 帧解析。
 * 断言全部对照 pure.ts 的实现行为（无 D1/KV/fetch 依赖）。
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  rateLimitAllow,
  dailyQuotaAllow,
  dailyQuotaIncrement,
  dailyQuotaUsed,
  resetAiCounters,
  buildSystemPrompt,
  parseUpstreamSseLine,
  RATE_LIMIT_PER_MIN,
  kvQuotaAllow,
  aiCostReserve,
  aiCostRelease,
} from '../src/extensions/ai/pure';
import { D1b } from '../src/core/db';
import { fakeD1Sql } from './helpers/fake-d1';

describe('rateLimitAllow', () => {
  beforeEach(() => resetAiCounters());

  /** 内存 mock KV（get/put 近似），rateLimitAllow 只依赖这两个方法 */
  const mockKv = (init: Record<string, string> = {}) => {
    const store = new Map(Object.entries(init));
    return {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => {
        store.set(k, v);
      },
    } as unknown as KVNamespace;
  };

  it('同分钟窗口内累计并受上限约束（KV 跨实例）', async () => {
    const kv = mockKv();
    for (let i = 0; i < RATE_LIMIT_PER_MIN; i++) {
      expect(await rateLimitAllow(kv, 1)).toBe(true);
    }
    expect(await rateLimitAllow(kv, 1)).toBe(false); // 第 21 次拒绝
  });

  it('不同 uid 独立计数（KV 键按 uid 分桶）', async () => {
    const kv = mockKv();
    for (let i = 0; i < RATE_LIMIT_PER_MIN; i++) await rateLimitAllow(kv, 1);
    expect(await rateLimitAllow(kv, 2)).toBe(true); // 未受 uid=1 影响
  });

  it('KV 读失败时放行（fail-soft，不因缓存故障误伤用户）', async () => {
    const kv = {
      get: async () => {
        throw new Error('kv down');
      },
      put: async () => {
        throw new Error('kv down');
      },
    } as unknown as KVNamespace;
    expect(await rateLimitAllow(kv, 1)).toBe(true);
  });
});

describe('dailyQuotaAllow / dailyQuotaIncrement', () => {
  beforeEach(() => resetAiCounters());

  it('quota=0 视为不限', () => {
    expect(dailyQuotaAllow(1, 0)).toBe(true);
    dailyQuotaIncrement(1);
    dailyQuotaIncrement(1);
    expect(dailyQuotaAllow(1, 0)).toBe(true);
  });

  it('达到配额上限后拒绝', () => {
    const quota = 3;
    expect(dailyQuotaAllow(1, quota)).toBe(true);
    dailyQuotaIncrement(1);
    expect(dailyQuotaAllow(1, quota)).toBe(true);
    dailyQuotaIncrement(1);
    expect(dailyQuotaAllow(1, quota)).toBe(true);
    dailyQuotaIncrement(1);
    expect(dailyQuotaAllow(1, quota)).toBe(false); // 已用 3 = 配额 → 拒绝
  });

  it('计数与配额同步（quota 上限时 allow=false 不额外递增）', () => {
    const quota = 2;
    dailyQuotaIncrement(7);
    dailyQuotaIncrement(7);
    expect(dailyQuotaUsed(7)).toBe(2);
    expect(dailyQuotaAllow(7, quota)).toBe(false);
  });
});

describe('A4 D1 原子日配额 / 成本预留', () => {
  /** 有状态 rate_counter：first() 即原子 UPSERT 的 RETURNING cnt */
  function counterDb(initial = 0) {
    let cnt = initial;
    const { db } = fakeD1Sql([
      {
        test: /INSERT INTO bbs_rate_counter/,
        first: (p: readonly unknown[]) => {
          // atomicIncr 把 +1 写在 SQL 字面量（3 个 bind）；atomicAdd 把增量作第 4 个 bind
          const amount = p[1] === 'ai_cost' ? Number(p[3] ?? 0) : 1;
          cnt = amount < 0 ? Math.max(0, cnt + amount) : cnt + amount;
          return { cnt };
        },
      },
    ]);
    return { db: new D1b(db as never), get value() { return cnt; } };
  }
  const kv = { get: async () => null, put: async () => undefined } as unknown as KVNamespace;

  it('并发两次都读到 used=0：第二次拿到权威 cnt=2 被拒', async () => {
    const { db } = counterDb();
    // quota=1：第一次 cnt=1 放行，第二次 cnt=2 拒绝；KV 快照始终为空也不影响判定
    expect(await kvQuotaAllow(kv, 7, 1, db)).toBe(true);
    expect(await kvQuotaAllow(kv, 7, 1, db)).toBe(false);
  });

  it('quota<=0 不触碰计数器（不限）', async () => {
    const { db, value } = counterDb();
    expect(await kvQuotaAllow(kv, 7, 0, db)).toBe(true);
    expect(value).toBe(0);
  });

  it('成本预留按实际账单校正，失败释放后计数归零', async () => {
    const { db, value } = counterDb();
    expect(await aiCostReserve(db, 7, 5)).toBe(5);
    expect(await aiCostReserve(db, 7, 4)).toBe(9); // token 补差
    await aiCostRelease(db, 7, 9); // 上游失败全额释放
    expect(value).toBe(0);
  });

  it('旧 KV 调用方（未传 db）行为保持兼容', async () => {
    const store = new Map<string, string>();
    const legacyKv = {
      get: async (k: string) => store.get(k) ?? null,
      put: async (k: string, v: string) => void store.set(k, v),
    } as unknown as KVNamespace;
    expect(await kvQuotaAllow(legacyKv, 7, 1)).toBe(true);
  });
});

describe('buildSystemPrompt', () => {
  it('polish 返回润色指令且不含原文', () => {
    const p = buildSystemPrompt('polish', 'en');
    expect(p).toContain('Polish');
    expect(p).toContain('Output only the polished text.');
  });

  it('summarize 返回摘要指令', () => {
    const p = buildSystemPrompt('summarize', 'en');
    expect(p).toContain('2-4 sentences');
  });

  it('translate 注入目标语言', () => {
    const p = buildSystemPrompt('translate', 'ja');
    expect(p).toContain('ja');
    expect(p).toContain('Output only the translation.');
  });

  it('continue/未知动作走续写默认', () => {
    expect(buildSystemPrompt('continue', 'en')).toContain('Continue the following text naturally.');
    expect(buildSystemPrompt('unknown', 'en')).toContain('Continue the following text naturally.');
  });
});

describe('parseUpstreamSseLine', () => {
  it('解析增量 delta', () => {
    const r = parseUpstreamSseLine('{"choices":[{"delta":{"content":"你好"}}]}');
    expect(r.delta).toBe('你好');
    expect(r.done).toBe(false);
    expect(r.error).toBeNull();
  });

  it('空 delta 帧返回空增量且非 done', () => {
    const r = parseUpstreamSseLine('{"choices":[{"delta":{}}]}');
    expect(r.delta).toBe('');
    expect(r.done).toBe(false);
    expect(r.error).toBeNull();
  });

  it('[DONE] 标记为完成', () => {
    const r = parseUpstreamSseLine('[DONE]');
    expect(r.done).toBe(true);
    expect(r.error).toBeNull();
  });

  it('上游 error 帧透传错误信息', () => {
    const r = parseUpstreamSseLine('{"error":"rate limit exceeded"}');
    expect(r.error).toBe('rate limit exceeded');
    expect(r.done).toBe(false);
  });

  it('非 JSON 噪声忽略', () => {
    const r = parseUpstreamSseLine('not-json');
    expect(r.delta).toBe('');
    expect(r.done).toBe(false);
    expect(r.error).toBeNull();
  });

  it('保留空行不产生 done', () => {
    const r = parseUpstreamSseLine('');
    expect(r.done).toBe(false);
  });
});
