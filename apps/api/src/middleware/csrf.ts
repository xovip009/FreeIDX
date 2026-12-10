/**
 * CSRF 双提交（T2-3，§8.2）：`csrf` cookie（JS 可读，非 HttpOnly）+ 非 GET 请求头
 * `X-CSRF-Token` 必须与 cookie 一致；SameSite=Lax 阻断跨站自动携带。
 * /api/auth/* 中「游客认证链」精确豁免（无会话可依赖，爆破防护由频控承担）；
 * 登录态写端点（logout + mfa 管理）纳入双提交校验，防跨站诱导关掉两步验证/全端吊销。
 */
import { createMiddleware } from 'hono/factory';
import { getCookie, setCookie } from 'hono/cookie';
import { Code } from '@freeidx/shared';
import type { Env } from '../types/env';
import type { D1b } from '../core/db';
import type { Cache } from '../core/cache';
import type { ApiT } from '../core/i18n';
import { isHttpsRequest } from '../core/site';
import { AppError } from './envelope';

type CtxEnv = { Bindings: Env; Variables: { db: D1b; cache: Cache; runlevel: number; t: ApiT } };

function randomToken(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * A1：游客认证链白名单。这些端点在签发会话前调用，浏览器尚无登录态可依赖，
 * 且各有独立频控（login_fail/reset_fail/code_fail/admin_token_fail/mfa_fail），
 * 因此豁免双提交；除此之外的一切 /api/auth/* 写端点都必须校验 CSRF。
 * 关键：mfa/setup、mfa/enable、mfa/disable、logout 均为登录态写操作，绝不可豁免——
 * 否则跨站页面可诱导已登录用户关闭两步验证或吊销全端会话。
 */
const AUTH_CSRF_EXEMPT: ReadonlySet<string> = new Set([
  '/api/auth/email-code',
  '/api/auth/register',
  '/api/auth/login',
  '/api/auth/admin-token',
  '/api/auth/password-reset/request',
  '/api/auth/password-reset/confirm',
  '/api/auth/mfa/verify', // 二步验证换取会话：凭短期 ticket + 验证码，无登录态 Cookie 可依赖
]);

/** 恒定时间比较，防时序侧信道 */
function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export const csrf = createMiddleware<CtxEnv>(async (c, next) => {
  // D2：插件写路由 /ai/chat、/ai/pref 走 cookie 鉴权（非令牌），属真实 CSRF 面，
  // 与 /api/* 一并纳入双提交校验。/mcp 用独立令牌鉴权，不在列（外部客户端无 csrf cookie）。
  const p = c.req.path;
  if (!p.startsWith('/api/') && !p.startsWith('/ai/')) return next();

  // Secure 跟随当前请求协议（多域名/预览域下 SITE_URL 可能未配置或与实际请求域不一致）
  const secure = isHttpsRequest(c);
  const cookieOpts = { path: '/', sameSite: 'Lax' as const, secure, httpOnly: false };
  const token = getCookie(c, 'csrf');

  if (c.req.method === 'GET' || c.req.method === 'HEAD' || c.req.method === 'OPTIONS') {
    if (!token) setCookie(c, 'csrf', randomToken(), cookieOpts);
    return next();
  }

  // A1：仅游客认证链豁免；mfa 管理/登出等登录态写端点回落到下方双提交校验
  if (p.startsWith('/api/auth/') && AUTH_CSRF_EXEMPT.has(p)) return next();
  // 支付通道回调（§15.5 webhook）：公网 provider 服务器发起，无法携带本站 CSRF；安全性由各通道 verifyWebhook 验签保证
  if (c.req.path.startsWith('/api/payments/webhook/')) return next();

  const header = c.req.header('X-CSRF-Token') ?? '';
  if (!token || !header || !safeEqual(header, token)) {
    throw new AppError(Code.CSRF_FAILED, c.get('t')('csrf.failed'));
  }
  return next();
});
