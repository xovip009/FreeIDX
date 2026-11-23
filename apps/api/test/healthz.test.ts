/**
 * P3 健康检查：GET /healthz（公开、无鉴权、零 D1b 副作用）
 *  - D1/KV/R2 全通 ⇒ 200 + { status:'ok', deps:{d1,kv,r2} }
 *  - 任一失败 ⇒ 503 + status:'degraded'
 *  - 读**原生 D1Database**（绕开 per-request 的 D1b 包装），`SELECT 1` 探针不触发
 *    D1b 的 slow_query 副作用、也不受 50 条预算闸影响。
 */
import { describe, it, expect } from 'vitest';
import { app } from '../src/index';

/** 构造 env：DB/CACHE/FILES 各给一个可控的原生 binding 替身 */
function mkEnv(opts: { failD1?: boolean; failKV?: boolean; failR2?: boolean } = {}) {
  // 原生 D1Database：prepare(sql) → PreparedStatement（.first() 直接调用，无 bind）
  const db = {
    prepare: () => ({
      bind: () => ({
        first: async () => {
          if (opts.failD1) throw new Error('d1 down');
          return { ok: 1 };
        },
      }),
      first: async () => {
        if (opts.failD1) throw new Error('d1 down');
        return { ok: 1 };
      },
      all: async () => ({ results: [] }),
      raw: async () => [],
      run: async () => ({ meta: {} }),
    }),
    batch: async () => [],
  };
  const cache = {
    get: async () => {
      if (opts.failKV) throw new Error('kv down');
      return null;
    },
    put: async () => undefined,
    delete: async () => undefined,
  };
  const files = {
    head: async () => {
      if (opts.failR2) throw new Error('r2 down');
      // 对象不存在的 404 也算「桶在线」
      return { statusCode: 404 } as unknown;
    },
  };
  const env = {
    DB: db,
    CACHE: cache,
    FILES: files,
    ASSETS: { fetch: async () => new Response('', { status: 404 }) },
    SITE_URL: 'http://localhost',
  } as unknown;
  return env as Parameters<typeof app.request>[2];
}

describe('健康检查 /healthz（P3）', () => {
  it('三依赖全通：200 + status=ok', async () => {
    const res = await app.request('/healthz', {}, mkEnv());
    const body = (await res.json()) as { status: string; deps: { d1: boolean; kv: boolean; r2: boolean } };
    expect(res.status).toBe(200);
    expect(body.status).toBe('ok');
    expect(body.deps).toEqual({ d1: true, kv: true, r2: true });
  });

  it('D1 挂：503 + status=degraded（kv/r2 仍 true）', async () => {
    const res = await app.request('/healthz', {}, mkEnv({ failD1: true }));
    const body = (await res.json()) as { status: string; deps: Record<string, boolean> };
    expect(res.status).toBe(503);
    expect(body.status).toBe('degraded');
    expect(body.deps).toEqual({ d1: false, kv: true, r2: true });
  });

  it('KV + R2 同挂：503 + 仅 d1 true', async () => {
    const res = await app.request('/healthz', {}, mkEnv({ failKV: true, failR2: true }));
    const body = (await res.json()) as { status: string; deps: Record<string, boolean> };
    expect(res.status).toBe(503);
    expect(body.status).toBe('degraded');
    expect(body.deps).toEqual({ d1: true, kv: false, r2: false });
  });

  it('无需鉴权 / CSRF 即可访问（公开探针）', async () => {
    const res = await app.request('/healthz', {}, mkEnv());
    expect(res.status).toBe(200);
  });
});
