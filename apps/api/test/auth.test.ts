/**
 * T2-1 单测：md5 正确性（RFC 1321 向量）、PBKDF2 新旧格式校验、待升级标记、成本量级回归（A6(a)）。
 */
import { describe, expect, it } from 'vitest';
import { md5Hex } from '@freeidx/shared';
import {
  PBKDF2_ITERATIONS,
  hashPassword,
  isLegacyMd5,
  verifyClientPassword,
  Pbkdf2Sha256Hasher,
} from '../src/core/auth';

describe('md5Hex（RFC 1321 测试向量）', () => {
  it('经典向量', () => {
    expect(md5Hex('')).toBe('d41d8cd98f00b204e9800998ecf8427e');
    expect(md5Hex('a')).toBe('0cc175b9c0f1b6a831c399e269772661');
    expect(md5Hex('abc')).toBe('900150983cd24fb0d6963f7d28e17f72');
    expect(md5Hex('message digest')).toBe('f96b697d7cb7938d525a2f31aaf161d0');
    expect(md5Hex('password')).toBe('5f4dcc3b5aa765d61d8327deb882cf99');
    expect(md5Hex('abcdefghijklmnopqrstuvwxyz')).toBe('c3fcd3d76192e4007dfb496cca67e13b');
  });
  it('跨块边界（padding 进第二块）', () => {
    expect(md5Hex('ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789')).toBe(
      'd174ab98d277d9f5a5611c2c9f419d9f',
    );
    expect(md5Hex('1'.repeat(88))).toBe('05af37920329f073cebb4ab4d28a1f1f');
  });
  it('UTF-8 多字节', () => {
    expect(md5Hex('☃')).toBe('48856faf4534a876adeadc72aec53cb2');
    expect(md5Hex('☃')).toBe(md5Hex('\u2603'));
  });
});

describe('PBKDF2-SHA256 主实现', () => {
  it('hash → verify 往返；错口令拒绝', async () => {
    const h = new Pbkdf2Sha256Hasher(1000); // 单测降迭代提速
    const stored = await h.hash('frontHash123');
    expect(stored).toMatch(/^pbkdf2\$sha256\$1000\$/);
    expect(await h.verify('frontHash123', stored)).toBe(true);
    expect(await h.verify('frontHash124', stored)).toBe(false);
  });
  it('编码被篡改 → 拒绝（不抛错）', async () => {
    const h = new Pbkdf2Sha256Hasher(1000);
    expect(await h.verify('x', 'pbkdf2$sha256$abc$s$hh')).toBe(false);
    expect(await h.verify('x', 'md5$nope')).toBe(false);
    expect(await h.verify('x', '')).toBe(false);
  });
  it('iterations 编进串内，调参不旧串失效', async () => {
    const old = await new Pbkdf2Sha256Hasher(1000).hash('pw');
    expect(await new Pbkdf2Sha256Hasher(PBKDF2_ITERATIONS).verify('pw', old)).toBe(true);
  });
});

describe('存量 md5(前端md5(明文)+salt) 兼容链路（§8.4 迁移轨）', () => {
  const salt = 'abcd1234abcd1234';
  const clientHash = md5Hex('plain-pw-123'); // 前端预哈希（迁移期保留既有行为）
  const stored = md5Hex(clientHash + salt);

  it('旧格式命中：ok 且待升级（不在本请求内重算）', async () => {
    expect(isLegacyMd5(stored)).toBe(true);
    const r = await verifyClientPassword(clientHash, stored, salt);
    expect(r).toEqual({ ok: true, upgradeNeeded: true });
  });
  it('旧格式错口令：拒绝且无升级标记', async () => {
    const r = await verifyClientPassword(md5Hex('wrong'), stored, salt);
    expect(r).toEqual({ ok: false, upgradeNeeded: false });
  });
  it('新格式：ok 且 upgradeNeeded=false', async () => {
    const s = await hashPassword(clientHash, 1000);
    const r = await verifyClientPassword(clientHash, s, salt);
    expect(r.ok).toBe(true);
    expect(r.upgradeNeeded).toBe(false);
  });
});

describe('S1 预算 DoD：PBKDF2 成本量级回归', () => {
  it('迭代数 ≥210k，hash 与 verify 中位数均 <1000ms', async () => {
    // A6(a)：迭代数从 20k 上调到 210k（本机实测：20k≈8ms / 210k≈92ms / 600k≈237ms）。
    // 多次采样取**中位数**：单次冷调用含 WebCrypto importKey / JIT 预热，并行 turbo 下易被调度停顿污染。
    // 上限放宽到 1000ms 是为了容纳 CI 并行噪声（20k 时实测独占 8ms→并行 48ms，约 6×）；
    // 真正守住「不得把迭代数悄悄降回去」的是下面的常量断言——量级回归（如 210k→2k）仍会被捕获。
    expect(PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(210_000);
    const samples = 5;
    const median = (arr: number[]) => arr.slice().sort((a, b) => a - b)[Math.floor(arr.length / 2)]!;
    // 预热一次（不计入），排除一次性初始化
    await hashPassword('clientHashValue');
    const hashTimes: number[] = [];
    for (let i = 0; i < samples; i++) {
      const t = performance.now();
      await hashPassword('clientHashValue');
      hashTimes.push(performance.now() - t);
    }
    const stored = await hashPassword('clientHashValue');
    await verifyClientPassword('clientHashValue', stored, 'salt');
    const verifyTimes: number[] = [];
    for (let i = 0; i < samples; i++) {
      const t = performance.now();
      await verifyClientPassword('clientHashValue', stored, 'salt');
      verifyTimes.push(performance.now() - t);
    }
    const hashMs = median(hashTimes);
    const verifyMs = median(verifyTimes);
    console.log(`PBKDF2@${PBKDF2_ITERATIONS}: hash=${hashMs.toFixed(2)}ms verify=${verifyMs.toFixed(2)}ms (median-of-${samples})`);
    expect(hashMs).toBeLessThan(1000);
    expect(verifyMs).toBeLessThan(1000);
  });
});
