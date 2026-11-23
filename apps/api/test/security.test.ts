/**
 * B1 安全响应头（middleware/security.ts）：
 *  - 全站响应统一注入 X-Frame-Options / X-Content-Type-Options / Referrer-Policy / Permissions-Policy；
 *  - CSP 仅对 text/html（JSON/图片不背 CSP 头，省字节）；
 *  - 404 / 错误响应同样带安全头（最外层挂载，next() 回卷后补头）；
 *  - 不覆盖下层已有头（!has）。
 * 纯单元测：最小 Hono app，不依赖 DB/KV/R2。
 */
import { describe, it, expect } from 'vitest';
import { Hono } from 'hono';
import { securityHeaders } from '../src/middleware/security';

function mkApp() {
  const app = new Hono();
  app.use('*', securityHeaders());
  app.get('/ok', (c) => c.json({ ok: true }));
  app.get('/page', (c) => c.html('<!doctype html><html><head></head><body>hi</body></html>'));
  app.get('/noop', (c) => c.text('plain'));
  return app;
}

describe('B1 安全响应头', () => {
  const app = mkApp();

  it('JSON 响应：带基础防护头，不背 CSP（仅 HTML 有 CSP）', async () => {
    const res = await app.request('/ok');
    expect(res.headers.get('X-Frame-Options')).toBe('DENY');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Referrer-Policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('Permissions-Policy')).toContain('camera=()');
    expect(res.headers.get('Content-Security-Policy')).toBeNull();
  });

  it('HTML 响应：带完整 CSP（default-src self + 关键指令）', async () => {
    const res = await app.request('/page');
    const csp = res.headers.get('Content-Security-Policy') ?? '';
    expect(csp).toContain("default-src 'self'");
    expect(csp).toContain("frame-ancestors 'none'");
    expect(csp).toContain("object-src 'none'");
    expect(csp).toContain("base-uri 'self'");
    expect(csp).toContain("script-src 'self' 'unsafe-inline'");
  });

  it('404 响应：同样带安全头（最外层兜底）', async () => {
    const res = await app.request('/missing');
    expect(res.status).toBe(404);
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
  });

  it('不覆盖下层显式设置的头（!has 语义）', async () => {
    const a = new Hono();
    a.use('*', securityHeaders());
    a.get('/x', (c) => c.text('ok', 200, { 'X-Frame-Options': 'SAMEORIGIN' }));
    const res = await a.request('/x');
    expect(res.headers.get('X-Frame-Options')).toBe('SAMEORIGIN');
  });
});
