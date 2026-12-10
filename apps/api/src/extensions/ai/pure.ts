/**
 * AI 扩展纯逻辑子模块（单测友好）：quota/rate 计数、system prompt 构建、SSE 帧解析。
 * 全部无 D1/KV/fetch 依赖，可直接在 vitest 中构造断言。
 */
import { dayNo } from '../../core/points';
import type { D1b } from '../../core/db';
import { atomicAdd, atomicIncr } from '../../core/rate-limit';

/** A4：AI 日配额/日成本预留的计数桶（须与 RATE_SCOPE_WINDOWS 注册一致） */
export const AI_QUOTA_SCOPE = 'ai_quota';
export const AI_COST_SCOPE = 'ai_cost';
export const AI_DAY_WINDOW = 86400;

/* ---------------- per-uid 每分钟限流（KV 跨实例，#16 同口径） ----------------
 * 原实现为 per-isolate 内存 Map，多实例/冷启动下每个 isolate 各自 20 次可绕过。
 * 改为 KV 计数（键 airate:{uid}:{minute}，TTL 至窗口结束），多实例读到权威值。
 * 免费层 KV 写额度有限：仅对已启用场景写（调用方在入口调用即写，量级为每分钟每用户 1 次写，
 * 远低于 1000/天；fail-soft：读/写失败放行，绝不因缓存故障误伤用户）。
 */
export const RATE_LIMIT_PER_MIN = 20;

const KV_RATE_PREFIX = 'airate:';

function kvRateKey(uid: number, minute: number): string {
  return `${KV_RATE_PREFIX}${uid}:${minute}`;
}

/** KV 每分钟窗口限流：超上限拒绝；get+put 非原子（KV 无 INCR），与 kvQuota 同口径近似 */
export async function rateLimitAllow(kv: KVNamespace, uid: number, perMin = RATE_LIMIT_PER_MIN): Promise<boolean> {
  const minute = Math.floor(Date.now() / 60000);
  const key = kvRateKey(uid, minute);
  try {
    const v = await kv.get(key);
    const n = v === null ? 0 : Number(v);
    const used = Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
    if (used >= perMin) return false;
    // 窗口剩余秒数 + 60 秒余量
    const ttl = 120 - ((Math.floor(Date.now() / 1000) % 60)) + 60;
    await kv.put(key, String(used + 1), { expirationTtl: Math.max(60, ttl) });
    return true;
  } catch (e) {
    console.warn('[ai] KV rate get/put failed:', e instanceof Error ? e.message : e);
    return true; // fail-soft
  }
}

/** 每用户每日（UTC 日）调用计数桶：配额上限来自 ext config aiDailyQuota（0=不限）。超额即拒。 */
const dailyBuckets = new Map<number, { day: number; count: number }>();

export function dailyQuotaAllow(uid: number, quota: number): boolean {
  if (quota <= 0) return true; // 0/未配置 = 不限
  const day = dayNo(Math.floor(Date.now() / 1000));
  let b = dailyBuckets.get(uid);
  if (!b || b.day !== day) {
    b = { day, count: 0 };
    dailyBuckets.set(uid, b);
  }
  return b.count < quota;
}

export function dailyQuotaIncrement(uid: number): void {
  if (dailyBuckets.size > 2048) dailyBuckets.clear(); // 防止无界增长（per-isolate）
  const day = dayNo(Math.floor(Date.now() / 1000));
  let b = dailyBuckets.get(uid);
  if (!b || b.day !== day) {
    b = { day, count: 0 };
    dailyBuckets.set(uid, b);
  }
  b.count += 1;
}

/** 当前日内已用次数（测试断言用） */
export function dailyQuotaUsed(uid: number): number {
  return dailyBuckets.get(uid)?.count ?? 0;
}

/** 重置计数（测试隔离用） */
export function resetAiCounters(): void {
  dailyBuckets.clear();
}

/* ---------------- KV 日配额（#16：per-isolate → 持久化，多实例/冷启动一致） ----------------
 * 免费层 KV 有写 1000/天硬限，故仅对「已启用配额」的用户写 KV（quota<=0 不触碰）；
 * 读失败按放行（fail-soft：绝不因缓存故障误伤用户），写失败只告警。 */

const KV_QUOTA_PREFIX = 'aiq:';

function kvQuotaKey(uid: number, day: number): string {
  return `${KV_QUOTA_PREFIX}${uid}:${day}`;
}

/** 读取当日已用次数（KV；失败/缺失 → 0） */
async function kvQuotaCount(kv: KVNamespace, uid: number, day: number): Promise<number> {
  try {
    const v = await kv.get(kvQuotaKey(uid, day));
    const n = v === null ? 0 : Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
  } catch (e) {
    console.warn('[ai] KV quota get failed:', e instanceof Error ? e.message : e);
    return 0;
  }
}

/**
 * 日配额闸门（A4）：
 * - 传入 db 时改用 D1 原子 UPSERT（ai_quota 按 uid+UTC 日分桶），返回权威 cnt 判定放行；
 *   两个 isolate 同时读到 used=0 也会在数据库侧串行自增，第二个拿到 cnt=2 被拒。
 * - 未传 db 时保留原 KV 读判（兼容外部调用方/旧测试）；新调用方一律传 db。
 * fail-open：D1/KV 异常视为放行，绝不因基础设施抖动误伤用户。
 */
export async function kvQuotaAllow(kv: KVNamespace, uid: number, quota: number, db?: D1b): Promise<boolean> {
  if (quota <= 0) return true;
  if (db) {
    const cnt = await atomicIncr(db, AI_QUOTA_SCOPE, `u:${uid}`, AI_DAY_WINDOW);
    return cnt === 0 || cnt <= quota; // cnt=0 为 fail-open
  }
  const day = dayNo(Math.floor(Date.now() / 1000));
  const used = await kvQuotaCount(kv, uid, day);
  return used < quota;
}

/**
 * 日配额递增。D1 路径在 kvQuotaAllow 的 UPSERT 处已原子占位，这里是 no-op（保留签名兼容）；
 * KV 路径仍按原逻辑写回，避免外部调用方行为变化。
 */
export async function kvQuotaIncrement(kv: KVNamespace, uid: number, db?: D1b): Promise<void> {
  if (db) return;
  const day = dayNo(Math.floor(Date.now() / 1000));
  const key = kvQuotaKey(uid, day);
  try {
    const used = await kvQuotaCount(kv, uid, day);
    const ttl = Math.max(60, 86400 - (Math.floor(Date.now() / 1000) - day * 86400) + 60);
    await kv.put(key, String(used + 1), { expirationTtl: ttl });
  } catch (e) {
    console.warn('[ai] KV quota put failed:', e instanceof Error ? e.message : e);
  }
}

/** A4 成本预留：按 uid+UTC 日原子累加，返回累加后的权威成本；0 = 计数不可用（fail-open） */
export async function aiCostReserve(db: D1b, uid: number, amount: number): Promise<number> {
  if (amount <= 0) return 0;
  return atomicAdd(db, AI_COST_SCOPE, `u:${uid}`, AI_DAY_WINDOW, amount);
}

/** A4 释放/校正成本预留：扣减并夹到 0，失败静默（加固层不阻断主流程） */
export async function aiCostRelease(db: D1b, uid: number, amount: number): Promise<void> {
  if (amount <= 0) return;
  await atomicAdd(db, AI_COST_SCOPE, `u:${uid}`, AI_DAY_WINDOW, -amount, true);
}

export function buildSystemPrompt(action: string, targetLang: string): string {
  switch (action) {
    case 'polish':
      return 'You are a writing assistant. Polish the following text to improve clarity, grammar, and style while preserving the original meaning and tone. Output only the polished text.';
    case 'summarize':
      return 'Summarize the following text concisely in 2-4 sentences. Output only the summary.';
    case 'translate':
      return `Translate the following text to ${targetLang}. Output only the translation.`;
    case 'continue':
    default:
      return 'Continue the following text naturally. Maintain the same style, tone, and language. Output only the continuation.';
  }
}

/** 本站 SSE 帧事件：d=增量文本 / done=正常收尾 / error=上游失败 */
export type AiSseFrame =
  | { d?: string; done?: boolean; charged?: number }
  | { error: string };

/** 解析一条上游 `data:` 载荷 → 本站 SSE 帧（[DONE]/噪声返回 null） */
export function parseUpstreamSseLine(payload: string): { delta: string; done: boolean; error: string | null } {
  const p = payload.trim();
  if (!p) return { delta: '', done: false, error: null }; // 空行忽略
  if (p === '[DONE]') return { delta: '', done: true, error: null };
  let j: { choices?: { delta?: { content?: string } }[]; error?: unknown };
  try {
    j = JSON.parse(p);
  } catch {
    return { delta: '', done: false, error: null }; // 半帧/噪声丢弃
  }
  if (j.error) return { delta: '', done: false, error: String(j.error) };
  return { delta: j.choices?.[0]?.delta?.content ?? '', done: false, error: null };
}
