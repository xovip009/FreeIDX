/**
 * B1 安全响应头（全站统一注入）。
 *
 * 范围：所有响应（API / HTML 壳页 / 静态 / 404），挂在最外层中间件 —— 即使边缘缓存命中
 * （edgeCache/shellCache 在 next() 之后回卷），头仍会被补上，不产生「缓存命中无安全头」的不对称。
 *
 * 设计取舍（务实分层，避免破坏现有功能）：
 *  - **CSP 仅对 text/html**：HTML 是唯一能被注入脚本的文档载体；JSON/图片背 CSP 头只浪费字节。
 *  - `script-src 'unsafe-inline'` 是**架构依赖**：壳页依赖 injectShell 注入的内联脚本
 *    （window.__FI_THEME__/__FI_LANG__/语言协商/预载）+ index.html 的骨架判断 + JSON-LD，
 *    无法在不重构注入管线下移除，保留 'unsafe-inline' 是必要权衡（生产大量站点同此做法）。
 *    真正防住的是「未知外域脚本」——script-src 白名单不含任何第三方域。
 *  - 支付是**重定向式**（服务端 webhook + 网关跳转，见 core/payment/registry.ts），
 *    前端不加载 Stripe/PayPal JS、无 <form action> 外跳，故 `form-action 'self'` 安全。
 *  - `img-src / media-src / frame-src` 放行 https:：帖子可能嵌外链图/视频/iframe（内容侧），
 *    收紧会破坏既有帖子渲染；`frame-ancestors 'none'` 防他人 iframe 嵌套本站（点击劫持）。
 *  - HSTS 仅 https：明文 http 下设置会让浏览器对后续 https 强制跳转，dev/内网 http 访问不适用。
 *  - `Permissions-Policy` 禁用摄像头/麦克风/定位/支付：站点无这些能力，禁用以缩小攻击面。
 *
 * 不重复设置（!has）：让下层（如注入层或未来显式头）能覆盖，避免误伤。
 */
import type { MiddlewareHandler } from 'hono';

const CSP_POLICY = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "media-src 'self' blob: https:",
  "frame-src 'self' https:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
  "worker-src 'self' blob:",
].join('; ');

export function securityHeaders(): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const res = c.res;
    const h = new Headers(res.headers);
    if (!h.has('X-Frame-Options')) h.set('X-Frame-Options', 'DENY');
    if (!h.has('X-Content-Type-Options')) h.set('X-Content-Type-Options', 'nosniff');
    if (!h.has('Referrer-Policy')) h.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (!h.has('Permissions-Policy')) {
      h.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), interest-cohort=()');
    }
    const ct = res.headers.get('content-type') ?? '';
    if (ct.includes('text/html')) {
      if (!h.has('Content-Security-Policy')) h.set('Content-Security-Policy', CSP_POLICY);
      if (!h.has('Strict-Transport-Security') && new URL(c.req.url).protocol === 'https:') {
        h.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
      }
    }
    c.res = new Response(res.body, { status: res.status, statusText: res.statusText, headers: h });
  };
}
