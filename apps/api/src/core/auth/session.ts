/**
 * Session 轨（§8.1，T2-2）：D1 bbs_session 行（sid, uid, ip, url, useragent, last_date），
 * 同时是在线用户数据源（T4-2 消费）。
 * last_date 刷新节流 60s（D1 写额度下低频化；在线口径 ±60s）。
 */
import type { D1b } from '../db';

interface SessionInit {
  ip: number;
  useragent: string;
  url: string;
  fid?: number;
}

/**
 * IPv6 折叠值的基址：2^48。IPv4 最大 2^32-1，留出的高位区间不可能与真实 IPv4 冲突，
 * 且 2^48 + 32bit 哈希仍落在 Number.MAX_SAFE_INTEGER 内，SQLite INTEGER 与 D1 绑定均安全。
 */
export const IPV6_MARKER = 0x1000000000000;

/** 把 IPv6 文本展开为 8 组 16bit 整数（支持 :: 压缩与末尾 IPv4 映射）；非法返回 null */
function ipv6Groups(ip: string): number[] | null {
  const raw = ip.split('%')[0]!.toLowerCase();
  if (!raw.includes(':') || !/^[0-9a-f:.]+$/.test(raw)) return null;
  const tail = raw.match(/(\d{1,3}(?:\.\d{1,3}){3})$/)?.[1];
  let head = raw;
  let tailGroups: number[] = [];
  if (tail) {
    const p = tail.split('.').map(Number);
    if (p.some((n) => n > 255)) return null;
    tailGroups = [((p[0]! << 8) | p[1]!), ((p[2]! << 8) | p[3]!)];
    head = raw.slice(0, raw.length - tail.length);
  }
  const parts = head.split('::');
  if (parts.length > 2) return null;
  const left = parts[0] ? parts[0].split(':').filter(Boolean) : [];
  const right = parts[1] ? parts[1].split(':').filter(Boolean) : [];
  const parse = (xs: string[]): number[] | null => {
    const out: number[] = [];
    for (const x of xs) {
      if (x.length > 4 || !/^[0-9a-f]+$/.test(x)) return null;
      out.push(parseInt(x, 16));
    }
    return out;
  };
  const lg = parse(left);
  const rg = parse(right);
  if (!lg || !rg) return null;
  const missing = 8 - lg.length - rg.length - tailGroups.length;
  if (parts.length === 2 ? missing < 0 : missing !== 0) return null;
  return [...lg, ...Array(Math.max(0, missing)).fill(0), ...rg, ...tailGroups];
}

/**
 * IP → 整数：IPv4 保持 ip2long 原值；IPv6 取前 64 位（4 组）做 FNV-1a 哈希并加高位标记，
 * 非法串仍回 0。此前 IPv6 一律回 0，导致所有 IPv6 用户共用同一个限流桶/后台筛选值。
 */
export function ipToLong(ip: string): number {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip);
  if (m && [m[1], m[2], m[3], m[4]].every((x) => Number(x) <= 255)) {
    return (((+m[1]! << 24) | (+m[2]! << 16) | (+m[3]! << 8) | +m[4]!) >>> 0);
  }
  const groups = ipv6Groups(ip);
  if (!groups) return 0;
  let h = 2166136261;
  for (let i = 0; i < 4; i++) {
    h ^= groups[i]!;
    h = Math.imul(h, 16777619) >>> 0;
  }
  return IPV6_MARKER + h;
}

/** 判断整数是否由 IPv6 折叠而来（高位标记区间） */
export function isIpv6Long(long: number): boolean {
  return Number.isFinite(long) && long >= IPV6_MARKER && long < IPV6_MARKER + 0x100000000;
}

/** 整数 → 展示串：IPv4 点分；IPv6 折叠值回 `v6:<hash>`（原始文本不入库，保留可追溯桶标识） */
export function ipToStr(long: number): string {
  if (isIpv6Long(long)) return `v6:${(long - IPV6_MARKER).toString(16).padStart(8, '0')}`;
  const n = long >>> 0;
  return `${n >>> 24}.${(n >>> 16) & 255}.${(n >>> 8) & 255}.${n & 255}`;
}

function genSid(): string {
  const b = new Uint8Array(16);
  crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

/** D1 每用户并发会话上限：超出后淘汰最旧会话（相当于「最多 N 台设备同时在线」）。 */
export const MAX_SESSIONS_PER_USER = 8;

export async function createSession(db: D1b, uid: number, init: SessionInit, sid = genSid()): Promise<string> {
  await db
    .prepare('REPLACE INTO bbs_session (sid, uid, fid, url, ip, useragent, last_date) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .bind(sid, uid, init.fid ?? 0, init.url.slice(0, 255), init.ip, init.useragent.slice(0, 255), Math.floor(Date.now() / 1000))
    .run();
  /* D1 并发会话上限：按 last_date 倒序保留最近 MAX 条，删掉第 MAX+1 条及以后的（最旧的）。
   * 用 sid IN (子查询 ... LIMIT -1 OFFSET ?) 而非 DELETE ... LIMIT（SQLite 未开 DELETE_LIMIT 编译选项）。
   * LIMIT -1 = 不设上限，OFFSET MAX 跳过要保留的 MAX 条；未超限时子查询为空，零删除。
   * 新插入的 sid last_date 最大，永远排在保留侧，不会被淘汰。 */
  try {
    await db
      .prepare('DELETE FROM bbs_session WHERE sid IN (SELECT sid FROM bbs_session WHERE uid = ? ORDER BY last_date DESC LIMIT -1 OFFSET ?)')
      .bind(uid, MAX_SESSIONS_PER_USER)
      .run();
  } catch (e) {
    // fail-open：清理失败不影响登录本身（会话 GC 每 5min 也会兜底）
    console.warn('[session] concurrent limit cleanup failed:', e instanceof Error ? e.message : e);
  }
  return sid;
}

/** 活跃刷新节流：180s（B1）。在线统计口径本就由 5min GC + 30s 缓存决定，60s 写 D1 属过度刷新。 */
export const SESSION_TOUCH_INTERVAL = 180;

/**
 * 刷新活跃时间；URL 仅在发生变化时一并写入（在线列表 url 口径，避免每轮刷同一页都改列）。
 * @param prevUrl 会话行已存的 url（loaders 顺带读出，零额外往返）
 */
export async function touchSession(db: D1b, sid: string, url: string, prevUrl = ''): Promise<void> {
  const next = url.slice(0, 255);
  const changed = next !== String(prevUrl ?? '').slice(0, 255);
  await db
    .prepare(changed ? 'UPDATE bbs_session SET last_date = ?, url = ? WHERE sid = ?' : 'UPDATE bbs_session SET last_date = ? WHERE sid = ?')
    .bind(...(changed ? [Math.floor(Date.now() / 1000), next, sid] : [Math.floor(Date.now() / 1000), sid]))
    .run();
}

export async function destroySession(db: D1b, sid: string): Promise<void> {
  await db.prepare('DELETE FROM bbs_session WHERE sid = ?').bind(sid).run();
}

export async function destroyUserSessions(db: D1b, uid: number): Promise<void> {
  await db.prepare('DELETE FROM bbs_session WHERE uid = ?').bind(uid).run();
}
