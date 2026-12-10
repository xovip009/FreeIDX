import { describe, it, expect } from 'vitest';
import {
  base32Encode,
  base32Decode,
  totpCode,
  verifyTotp,
  generateRecoveryCodes,
  hashRecoveryCode,
  matchRecoveryHash,
  otpauthUri,
  checkPasswordStrength,
  isStrongEnough,
  MIN_PASSWORD_LENGTH,
} from '@freeidx/shared';

describe('totp 纯函数', () => {
  it('base32 编解码往返一致', () => {
    const bytes = new Uint8Array([0, 1, 2, 3, 255, 128, 64, 32, 16]);
    expect(base32Decode(base32Encode(bytes))).toEqual(bytes);
  });

  it('非法 base32 返回 null', () => {
    expect(base32Decode('ABC1')).toBeNull();
    expect(base32Decode('')).toBeNull();
  });

  it('TOTP 时间步确定性 + 6 位定长', async () => {
    const secret = base32Encode(new Uint8Array(20).fill(7));
    const code = await totpCode(secret, 1_700_000_000_000);
    expect(code).toMatch(/^\d{6}$/);
    expect(await totpCode(secret, 1_700_000_000_000)).toBe(code);
  });

  it('同一步内验证码可校验，错误码拒绝', async () => {
    const secret = base32Encode(new Uint8Array(20).fill(9));
    const at = 1_700_000_000_000;
    const code = await totpCode(secret, at);
    expect(await verifyTotp(secret, code, at)).toBe(true);
    // ±1 步容差
    expect(await verifyTotp(secret, code, at + 30_000)).toBe(true);
    expect(await verifyTotp(secret, code, at - 30_000)).toBe(true);
    const wrong = code === '000000' ? '111111' : '000000';
    expect(await verifyTotp(secret, wrong, at)).toBe(false);
  });

  it('非法格式/secret 安全失败', async () => {
    expect(await verifyTotp('ABC', '123456')).toBe(false);
    expect(await verifyTotp('ABCD', '12ab56')).toBe(false);
  });

  it('恢复码摘要一次性匹配', async () => {
    const codes = generateRecoveryCodes(8);
    expect(codes).toHaveLength(8);
    const hashes = await Promise.all(codes.map((c) => hashRecoveryCode(c)));
    expect(matchRecoveryHash(hashes, await hashRecoveryCode(codes[0]!))).toBe(true);
    expect(matchRecoveryHash([], await hashRecoveryCode(codes[0]!))).toBe(false);
  });

  it('otpauth URI 含必要参数', () => {
    const uri = otpauthUri('ABCD', 'FreeIDX', 'user@example.com');
    expect(uri).toContain('otpauth://totp/');
    expect(uri).toContain('secret=ABCD');
    expect(uri).toContain('period=30');
  });
});

describe('密码强度（A3）', () => {
  it('弱口令归零', () => {
    expect(checkPasswordStrength('12345678').score).toBe(0);
    expect(checkPasswordStrength('password').score).toBe(0);
    expect(checkPasswordStrength('aaaaaaaa').score).toBe(0);
    expect(checkPasswordStrength('short').score).toBe(0);
  });

  it('长度+两类字符达最低门槛', () => {
    const r = checkPasswordStrength('abcd1234');
    expect(r.score).toBeGreaterThanOrEqual(1);
    expect(isStrongEnough('abcd1234')).toBe(true);
    expect(minLenOk('abcd1234')).toBe(true);
  });

  it('强口令含大小写数字符号', () => {
    expect(checkPasswordStrength('Abcdef123!@#').score).toBe(3);
  });

  it('纯字母无数字仍可过最低门槛（宽松档）', () => {
    expect(isStrongEnough('abcdefgh')).toBe(true);
  });
});

function minLenOk(v: string): boolean {
  return [...v].length >= MIN_PASSWORD_LENGTH;
}
