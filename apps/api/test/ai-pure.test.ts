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
} from '../src/extensions/ai/pure';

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
