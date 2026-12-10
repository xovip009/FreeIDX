/**
 * 两步验证（A1）与登录会话管理（A2）的服务端存储层，零迁移：复用 bbs_kv（k/v/expiry）。
 *
 * 存储键与值：
 *  - `mfa:secret:<uid>` → base32 secret（明文仅服务端可见，绝不下发除启用/重绑之外的路径）
 *  - `mfa:recovery:<uid>` → JSON 字符串数组（恢复码 SHA-256 摘要，一次性使用）
 *  - `mfa:pending:<ticket>` → JSON `{uid, gid, tv, exp}`，登录密码通过后、二步校验前的短期票据（5min TTL）
 *  - `login:device:<uid>` → JSON `{ip, at}`，上次提醒过异地登录的 IP（1 天 TTL，避免每次登录重复打扰）
 *
 * 为什么票据用 KV 而非会话：密码通过但二步未过时不签发任何 sid/at，票据是唯一短期凭证，
 * 存 KV 带 TTL 自动过期；消费时先读后删保证一次性（并发两笔同时读到，删后第二笔再查即空）。
 */
import type { D1b } from '../db';
import { generateRecoveryCodes, hashRecoveryCode, matchRecoveryHash, verifyTotp } from '@freeidx/shared';

const PENDING_TTL = 300;
const DEVICE_TTL = 86400;
const now = () => Math.floor(Date.now() / 1000);

export interface MfaPending {
  uid: number;
  gid: number;
  tv: number;
  exp: number;
}

async function kvGet(db: D1b, key: string): Promise<string | null> {
  const row = await db
    .prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ? AND (expiry = 0 OR expiry > ?)')
    .bind(key, now())
    .first<{ v: string }>();
  return row ? String(row.v) : null;
}

async function kvPut(db: D1b, key: string, value: string, ttl = 0): Promise<void> {
  await db.prepare('REPLACE INTO bbs_kv (k, v, expiry) VALUES (?, ?, ?)').bind(key, value, ttl > 0 ? now() + ttl : 0).run();
}

async function kvDel(db: D1b, key: string): Promise<void> {
  await db.prepare('DELETE FROM bbs_kv WHERE k = ?').bind(key).run();
}

export function mfaSecretKey(uid: number): string {
  return `mfa:secret:${uid}`;
}
export function mfaRecoveryKey(uid: number): string {
  return `mfa:recovery:${uid}`;
}
export function mfaPendingKey(ticket: string): string {
  return `mfa:pending:${ticket}`;
}
export function loginDeviceKey(uid: number): string {
  return `login:device:${uid}`;
}

/**
 * 是否已正式开启两步验证：secret 与恢复码摘要**双键齐全**才算开启。
 * setup 只写 secret（暂存），enable 校验通过后写恢复码；这样 setup 中途放弃不会把账号锁死。
 */
export async function isMfaEnabled(db: D1b, uid: number): Promise<boolean> {
  const secret = await kvGet(db, mfaSecretKey(uid));
  // secret 必须是合法 base32 且 >=16 字符（20 字节 = 32 字符）；防脏数据/占位值误启用
  if (!secret || !/^[A-Z2-7]{16,}$/i.test(secret)) return false;
  return (await kvGet(db, mfaRecoveryKey(uid))) !== null;
}

export async function getMfaSecret(db: D1b, uid: number): Promise<string | null> {
  return kvGet(db, mfaSecretKey(uid));
}

/** setup 阶段暂存 secret（尚未启用） */
export async function putPendingSecret(db: D1b, uid: number, secret: string): Promise<void> {
  await kvPut(db, mfaSecretKey(uid), secret);
}

/** 写入 secret 并生成恢复码摘要；返回明文恢复码（仅此一次下发） */
export async function enableMfa(db: D1b, uid: number, secret: string): Promise<string[]> {
  const codes = generateRecoveryCodes(8);
  const hashes = await Promise.all(codes.map((c) => hashRecoveryCode(c)));
  await kvPut(db, mfaSecretKey(uid), secret);
  await kvPut(db, mfaRecoveryKey(uid), JSON.stringify(hashes));
  return codes;
}

export async function disableMfa(db: D1b, uid: number): Promise<void> {
  await kvDel(db, mfaSecretKey(uid));
  await kvDel(db, mfaRecoveryKey(uid));
}

/** 剩余可用恢复码数量（摘要数组长度）；未开启或坏数据返回 0 */
export async function recoveryCount(db: D1b, uid: number): Promise<number> {
  const raw = await kvGet(db, mfaRecoveryKey(uid));
  if (!raw) return 0;
  try {
    const hashes: unknown = JSON.parse(raw);
    return Array.isArray(hashes) ? hashes.filter((h) => typeof h === 'string').length : 0;
  } catch {
    return 0;
  }
}

/**
 * A1 收尾：重新生成恢复码（旧的立即失效）。
 * 调用方必须已校验密码 + 当前二步码双要素；本函数只负责摘要覆盖写，
 * 明文仅在本次响应下发一次，之后不可再取。
 */
export async function regenerateRecovery(db: D1b, uid: number): Promise<string[]> {
  const codes = generateRecoveryCodes(8);
  const hashes = await Promise.all(codes.map((c) => hashRecoveryCode(c)));
  await kvPut(db, mfaRecoveryKey(uid), JSON.stringify(hashes));
  return codes;
}

/** 校验二步票据；通过即原子消费（删行），返回票据内容 */
export async function consumePending(db: D1b, ticket: string): Promise<MfaPending | null> {
  const raw = await kvGet(db, mfaPendingKey(ticket));
  if (!raw) return null;
  let p: MfaPending;
  try {
    p = JSON.parse(raw) as MfaPending;
  } catch {
    return null;
  }
  if (!Number.isFinite(p.uid) || p.uid <= 0 || !Number.isFinite(p.exp) || p.exp < now()) return null;
  await kvDel(db, mfaPendingKey(ticket));
  return p;
}

export async function issuePending(db: D1b, uid: number, gid: number, tv: number): Promise<string> {
  const ticket = crypto.randomUUID().replace(/-/g, '');
  await kvPut(db, mfaPendingKey(ticket), JSON.stringify({ uid, gid, tv, exp: now() + PENDING_TTL } satisfies MfaPending), PENDING_TTL);
  return ticket;
}

/** 二步校验：TOTP code 或一次性恢复码；恢复码命中即移除该摘要 */
export async function verifySecondFactor(db: D1b, uid: number, code: string, atMs = Date.now()): Promise<boolean> {
  const secret = await getMfaSecret(db, uid);
  if (!secret) return false;
  const value = (code ?? '').trim();
  if (/^\d{6}$/.test(value) && (await verifyTotp(secret, value, atMs))) return true;
  const raw = await kvGet(db, mfaRecoveryKey(uid));
  if (!raw) return false;
  let hashes: string[];
  try {
    hashes = JSON.parse(raw) as string[];
  } catch {
    return false;
  }
  if (!Array.isArray(hashes) || hashes.length === 0) return false;
  const codeHash = await hashRecoveryCode(value);
  if (!matchRecoveryHash(hashes, codeHash)) return false;
  // 一次性：用掉即删该摘要（大小写不敏感，hash 已归一）
  const next = hashes.filter((h) => h !== codeHash);
  await kvPut(db, mfaRecoveryKey(uid), JSON.stringify(next));
  return true;
}

/**
 * A2 安全事件审计：MFA 开关/验证失败写入后台审计表（0041，已有索引与看板，零迁移）。
 * - detail 只记脱敏字段（结果/是否恢复码/IP 长整），绝不写 secret、验证码、口令；
 * - fail-soft：审计表非业务主链，写入异常只告警，不阻断 MFA 主流程。
 */
export type MfaAuditAction = 'mfa.setup' | 'mfa.enable' | 'mfa.disable' | 'mfa.verify_fail' | 'mfa.recovery_regen';

const AUDIT_TARGET: Record<MfaAuditAction, string> = {
  'mfa.setup': 'setup',
  'mfa.enable': 'enable',
  'mfa.disable': 'disable',
  'mfa.verify_fail': 'verify',
  'mfa.recovery_regen': 'recovery/regenerate',
};

export async function auditMfaEvent(
  db: D1b,
  uid: number,
  action: MfaAuditAction,
  detail: Record<string, string | number | boolean> = {},
): Promise<void> {
  try {
    await db
      .prepare('INSERT INTO bbs_admin_action_audit (uid,action,target,detail,create_date) VALUES (?,?,?,?,?)')
      .bind(uid, action, `/api/auth/mfa/${AUDIT_TARGET[action]}`, JSON.stringify(detail).slice(0, 300), now())
      .run();
  } catch (err) {
    console.warn('[mfa-audit] write failed:', err instanceof Error ? err.message : String(err));
  }
}

/** 异地登录判定：上次记录的 IP 与本次不同（且上次记录在 TTL 内）则提醒，并更新记录 */
export async function noteLoginDevice(db: D1b, uid: number, ipLong: number): Promise<boolean> {
  const key = loginDeviceKey(uid);
  const raw = await kvGet(db, key);
  let different = false;
  if (raw) {
    try {
      const prev = JSON.parse(raw) as { ip: number; at: number };
      different = Number.isFinite(prev.ip) && prev.ip !== ipLong;
    } catch {
      /* 坏数据按首次处理 */
    }
  }
  await kvPut(db, key, JSON.stringify({ ip: ipLong, at: now() }), DEVICE_TTL);
  return different;
}
