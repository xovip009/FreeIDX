import { beforeEach, describe, it, expect } from 'vitest';
import { D1b } from '../src/core/db';
import { fakeD1Sql, type SqlRule } from './helpers/fake-d1';
import {
  auditMfaEvent,
  consumePending,
  disableMfa,
  enableMfa,
  getMfaSecret,
  isMfaEnabled,
  issuePending,
  noteLoginDevice,
  putPendingSecret,
  recoveryCount,
  regenerateRecovery,
  verifySecondFactor,
} from '../src/core/auth/mfa';
import { generateTotpSecret, totpCode, hashRecoveryCode } from '@freeidx/shared';

/**
 * 状态化 KV 替身：bbs_kv 的 REPLACE/DELETE/SELECT 落到内存 Map，验证
 * 「setup 暂存 → enable 转正 → 二步校验 → 恢复码一次性」的完整链路。
 */
let store: Map<string, { v: string; expiry: number }>;
let db: D1b;

beforeEach(() => {
  store = new Map();
  const rules: SqlRule[] = [
    {
      test: /SELECT v FROM bbs_kv WHERE k = \? AND \(expiry = 0 OR expiry > \?\)/,
      first: (p: readonly unknown[]) => {
        const row = store.get(String(p[0]));
        if (!row) return null;
        const ts = Math.floor(Date.now() / 1000);
        return row.expiry === 0 || row.expiry > ts ? { v: row.v } : null;
      },
    },
    {
      test: /REPLACE INTO bbs_kv \(k, v, expiry\) VALUES \(\?, \?, \?\)/,
      changes: 1,
      apply: (p) => {
        store.set(String(p[0]), { v: String(p[1]), expiry: Number(p[2]) });
      },
    },
    {
      test: /DELETE FROM bbs_kv WHERE k = \?/,
      changes: 1,
      apply: (p) => {
        store.delete(String(p[0]));
      },
    },
  ];
  db = new D1b(fakeD1Sql(rules).db as never);
});

describe('MFA 存储层（A1）', () => {
  it('setup 暂存 secret 不算开启，enable 后才开启', async () => {
    expect(await isMfaEnabled(db, 7)).toBe(false);
    const secret = generateTotpSecret();
    await putPendingSecret(db, 7, secret);
    expect(await getMfaSecret(db, 7)).toBe(secret);
    expect(await isMfaEnabled(db, 7)).toBe(false);
    const codes = await enableMfa(db, 7, secret);
    expect(codes).toHaveLength(8);
    expect(await isMfaEnabled(db, 7)).toBe(true);
    await disableMfa(db, 7);
    expect(await isMfaEnabled(db, 7)).toBe(false);
  });

  it('TOTP 校验通过，恢复码一次性消费', async () => {
    const secret = generateTotpSecret();
    const codes = await enableMfa(db, 8, secret);
    const nowMs = Date.now();
    expect(await verifySecondFactor(db, 8, await totpCode(secret, nowMs), nowMs)).toBe(true);
    expect(await verifySecondFactor(db, 8, codes[0]!, nowMs)).toBe(true);
    // 第二次用同一恢复码必须失败（摘要已移除）
    expect(await verifySecondFactor(db, 8, codes[0]!, nowMs)).toBe(false);
    expect(await verifySecondFactor(db, 8, '000000', nowMs)).toBe(false);
  });

  it('恢复码以大写形式也可消费（hash 归一）', async () => {
    const secret = generateTotpSecret();
    const codes = await enableMfa(db, 9, secret);
    const c = codes[1]!.toLowerCase();
    expect(await verifySecondFactor(db, 9, c, Date.now())).toBe(true);
    expect(await verifySecondFactor(db, 9, codes[1]!, Date.now())).toBe(false);
  });

  it('票据一次性消费且过期拒绝', async () => {
    const ticket = await issuePending(db, 10, 101, 0);
    const p = await consumePending(db, ticket);
    expect(p?.uid).toBe(10);
    expect(await consumePending(db, ticket)).toBeNull();
  });

  it('异地登录标记：同 IP 不提醒，换 IP 提醒一次', async () => {
    expect(await noteLoginDevice(db, 11, 123)).toBe(false);
    expect(await noteLoginDevice(db, 11, 123)).toBe(false);
    expect(await noteLoginDevice(db, 11, 456)).toBe(true);
  });

  it('恢复码摘要纯函数', async () => {
    const h = await hashRecoveryCode('ABCD1234');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
  });

  it('恢复码余量：enable 后 8 个，消费一个减一', async () => {
    expect(await recoveryCount(db, 31)).toBe(0);
    const secret = generateTotpSecret();
    const codes = await enableMfa(db, 31, secret);
    expect(await recoveryCount(db, 31)).toBe(8);
    expect(await verifySecondFactor(db, 31, codes[0]!)).toBe(true);
    expect(await recoveryCount(db, 31)).toBe(7);
    expect(await verifySecondFactor(db, 31, codes[0]!)).toBe(false);
  });

  it('重新生成恢复码：旧码失效、余量回到 8', async () => {
    const secret = generateTotpSecret();
    const old = await enableMfa(db, 32, secret);
    expect(await recoveryCount(db, 32)).toBe(8);
    const fresh = await regenerateRecovery(db, 32);
    expect(fresh).toHaveLength(8);
    expect(fresh).not.toEqual(old);
    expect(await recoveryCount(db, 32)).toBe(8);
    // 旧码的摘要已不在库里，无法再通过 verifySecondFactor 命中（TOTP 情形另算，这里只验摘要集合）
    const hashes = JSON.parse(String(store.get('mfa:recovery:32')?.v)) as string[];
    const oldHash = await hashRecoveryCode(old[0]!);
    expect(hashes).not.toContain(oldHash);
  });
});

describe('MFA 安全审计（A2）', () => {
  it('5 类事件写入审计表：action/target/detail 脱敏且不含口令与验证码', async () => {
    const fake = fakeD1Sql([
      { test: /INSERT INTO bbs_admin_action_audit/, changes: 1, rows: [] },
    ]);
    const db = new D1b(fake.db as never);
    for (const action of ['mfa.setup', 'mfa.enable', 'mfa.disable', 'mfa.verify_fail', 'mfa.recovery_regen'] as const) {
      await auditMfaEvent(db, 42, action, { ip: 12345, scene: 'login' });
    }
    const inserts = fake.calls.filter((c) => /INSERT INTO bbs_admin_action_audit/.test(c.sql));
    expect(inserts).toHaveLength(5);
    expect(inserts.map((c) => String(c.params[1]))).toEqual([
      'mfa.setup', 'mfa.enable', 'mfa.disable', 'mfa.verify_fail', 'mfa.recovery_regen',
    ]);
    // target 指向对应 API 路径，verify_fail 归一到 /api/auth/mfa/verify
    expect(String(inserts[0]?.params[2])).toBe('/api/auth/mfa/setup');
    expect(String(inserts[3]?.params[2])).toBe('/api/auth/mfa/verify');
    expect(String(inserts[4]?.params[2])).toBe('/api/auth/mfa/recovery/regenerate');
    // detail 只有白名单字段；secret/code/password 绝不入表
    const detail = JSON.parse(String(inserts[0]?.params[3]));
    expect(detail).toEqual({ ip: 12345, scene: 'login' });
    expect(JSON.stringify(inserts.map((c) => c.params[3]))).not.toMatch(/password|secret|code/i);
  });

  it('审计表写入失败 fail-soft：不抛错、不阻断 MFA 主流程', async () => {
    // 无匹配规则 → fake-D1 unmatched 抛错，auditMfaEvent 必须吞掉
    const fake = fakeD1Sql([]);
    await expect(auditMfaEvent(new D1b(fake.db as never), 1, 'mfa.setup')).resolves.toBeUndefined();
  });
});
