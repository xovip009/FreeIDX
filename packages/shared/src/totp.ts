/**
 * TOTP（RFC 6238）纯函数：无 DOM 依赖之外的框架依赖，浏览器与 Workers 通用。
 * 用于两步验证（A1）：secret 为 base32 编码的 20 字节随机密钥，HMAC-SHA1 / 30s / 6 位。
 *
 * 设计约束：
 *  - 只用 WebCrypto（Workers 与浏览器均原生），不引第三方库；
 *  - 校验带 ±1 时间步容差（手机时钟漂移），且全程恒定时间比较（时序侧信道）；
 *  - 恢复码为 CSPRNG 生成的一次性串，库中只存 SHA-256 摘要，明文仅下发一次。
 */

const B32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const STEP_SECONDS = 30;
const DIGITS = 6;
const MOD = 10 ** DIGITS;

const encoder = new TextEncoder();

/** base32 编码（RFC 4648，无 padding）：字节 → 大写 A-Z2-7 */
export function base32Encode(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32_ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** base32 解码：非法字符/长度返回 null（调用侧按 secret 损坏处理） */
export function base32Decode(input: string): Uint8Array | null {
  const s = input.trim().toUpperCase().replace(/=+$/, '').replace(/\s+/g, '');
  if (!s) return null;
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of s) {
    const idx = B32_ALPHABET.indexOf(ch);
    if (idx < 0) return null;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return new Uint8Array(out);
}

/** 生成 20 字节密钥的 base32 串（CSPRNG） */
export function generateTotpSecret(): string {
  const bytes = new Uint8Array(20);
  crypto.getRandomValues(bytes);
  return base32Encode(bytes);
}

/** 8 字节大端 counter（RFC 4226） */
function counterBytes(counter: number): Uint8Array {
  const buf = new ArrayBuffer(8);
  const dv = new DataView(buf);
  // 用 BigInt 避免 32 位溢出；当前时间步 ~5.7e8，远未触界，但写法保持规范。
  dv.setBigUint64(0, BigInt(counter), false);
  return new Uint8Array(buf);
}

async function hmacSha1(key: Uint8Array, data: Uint8Array): Promise<Uint8Array> {
  const cryptoKey = await crypto.subtle.importKey('raw', key as unknown as ArrayBuffer, { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', cryptoKey, data as unknown as ArrayBuffer);
  return new Uint8Array(sig);
}

/** HOTP（RFC 4226）：动态截断 → 6 位数字串（定长补零） */
export async function hotp(secret: Uint8Array, counter: number): Promise<string> {
  const mac = await hmacSha1(secret, counterBytes(counter));
  const offset = mac[mac.length - 1]! & 0x0f;
  const bin = ((mac[offset]! & 0x7f) << 24) | (mac[offset + 1]! << 16) | (mac[offset + 2]! << 8) | mac[offset + 3]!;
  return String(bin % MOD).padStart(DIGITS, '0');
}

/** 当前时间步的 TOTP 码；atMs 可注入以便确定性单测 */
export async function totpCode(secretB32: string, atMs = Date.now()): Promise<string> {
  const secret = base32Decode(secretB32);
  if (!secret) throw new Error('invalid totp secret');
  return hotp(secret, Math.floor(atMs / 1000 / STEP_SECONDS));
}

/** 恒定时间比较（先比长度再逐字节异或，避免 early-return 泄露位置） */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * 校验 TOTP（±1 步窗口）：窗口内任一步命中即通过。
 * secret 非法或 code 非 6 位数字直接返回 false，不抛（安全失败）。
 */
export async function verifyTotp(secretB32: string, code: string, atMs = Date.now()): Promise<boolean> {
  if (!/^\d{6}$/.test(code)) return false;
  const secret = base32Decode(secretB32);
  if (!secret) return false;
  const step = Math.floor(atMs / 1000 / STEP_SECONDS);
  for (const delta of [0, -1, 1]) {
    const candidate = await hotp(secret, step + delta);
    if (constantTimeEqual(candidate, code)) return true;
  }
  return false;
}

/** otpauth:// URI，供前端生成二维码（issuer 与账号按 RFC 3986 编码） */
export function otpauthUri(secretB32: string, issuer: string, account: string): string {
  const label = `${encodeURIComponent(issuer)}:${encodeURIComponent(account)}`;
  const params = new URLSearchParams({ secret: secretB32, issuer, algorithm: 'SHA1', digits: String(DIGITS), period: String(STEP_SECONDS) });
  return `otpauth://totp/${label}?${params.toString()}`;
}

/** 生成 N 个一次性恢复码（base32 20 位，去掉易混字符由 base32 字母表天然保证） */
export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const bytes = new Uint8Array(12);
    crypto.getRandomValues(bytes);
    codes.push(base32Encode(bytes));
  }
  return codes;
}

/** 恢复码摘要（SHA-256 hex）：库中只存摘要，明文仅在启用时下发一次 */
export async function hashRecoveryCode(code: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(code.trim().toUpperCase()));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/** 恢复码常量时间比对（按摘要比对，长度固定 64） */
export function matchRecoveryHash(hashes: string[], codeHash: string): boolean {
  let matched = false;
  for (const h of hashes) {
    if (constantTimeEqual(h, codeHash)) matched = true;
  }
  return matched;
}
