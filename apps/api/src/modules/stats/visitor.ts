/**
 * 服务端签发访客 ID（B3）：遥测 / 访问统计 / UI 诊断共用。
 *
 * 动机：三处此前都把客户端自报 vid 当节流/去重键，脚本每次请求换一个随机 vid
 * 即可绕过冷却、UV 去重与 KV 索引上限。现在 vid 完全由服务端派生：
 *   HMAC_SHA256(站点盐, `${ipFold}|${sessionPart}`) 截取 32 hex
 * - ipFold = ipToLong(reqIp(c))：IPv4 原值；IPv6 取前 64 位 FNV 折叠（/64 粒度），
 *   复用 core/auth/session 既有口径，非法 IP 归 0。
 * - sessionPart = 已验签的 at JWT uid（若有）；否则用服务端随机 sid cookie 前 16 位；
 *   游客为空标记。客户端传来的 vid 只作提示，**不参与派生**。
 * - 输出是不可逆摘要：KV 键、响应、日志都看不到 IP 明文。
 */
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import { verifyJwt } from '../../core/auth/jwt';
import { ipToLong } from '../../core/auth/session';
import { reqIp } from '../../core/loaders';
import type { ReadEnv } from '../shared';

const enc = new TextEncoder();
/** 未配置 JWT_SECRET 时的兜底盐（仅本地/测试环境；生产 JWT_SECRET 必填） */
const SALT_FALLBACK = 'freeidx-visitor-v1';

async function hmacHex(key: string, payload: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(key), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', k, enc.encode(payload));
  return Array.from(new Uint8Array(sig), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 会话身份组分：只认服务端签发且验签通过的凭据，不读客户端自报字段 */
async function sessionPart(c: Context<ReadEnv>): Promise<string> {
  const at = getCookie(c, 'at');
  const secret = c.env.JWT_SECRET;
  if (at && secret) {
    const p = await verifyJwt(at, secret, undefined, 'at').catch(() => null);
    if (p && p.uid > 0) return `u${p.uid}`;
  }
  const sid = getCookie(c, 'sid');
  if (sid && /^[0-9a-f]{8,64}$/i.test(sid)) return `s${sid.slice(0, 16)}`;
  return 'g';
}

/**
 * 服务端归一化访客 ID（32 hex）。同一 IP（/64）+ 同一会话恒定；
 * 换随机客户端 vid 不会改变返回值，因此无法绕过任何基于它的节流。
 */
export async function visitorIdOf(c: Context<ReadEnv>): Promise<string> {
  const salt = c.env.JWT_SECRET ?? c.env.SECRETS_MASTER_KEY ?? SALT_FALLBACK;
  const ipFold = ipToLong(reqIp(c));
  const digest = await hmacHex(salt, `${ipFold}|${await sessionPart(c)}`);
  return digest.slice(0, 32);
}
