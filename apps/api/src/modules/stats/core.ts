/**
 * 自建访问统计核心（替代第三方 busuanzi：该 CDN 国内不可达、官方脚本 id 不匹配、且无「今日」项）。
 * 纯函数集中在此，便于单测；DB/KV 副作用在 routes.ts。
 */

/** 北京时间（UTC+8）当日键 YYYY-MM-DD —— 访问统计的「今日」按站点本地日界切分 */
export function statDay(nowMs: number = Date.now()): string {
  return new Date(nowMs + 8 * 3600_000).toISOString().slice(0, 10);
}

/**
 * 页面 scope 规范化：去 query/hash、去尾斜杠、限长、白名单字符。
 * 防恶意 path 撑爆 KV key / D1 主键，同时把 /thread/123 与 /thread/123/ 合并计数。
 */
export function pageScope(raw: string): string {
  let p = String(raw || '/');
  const q = p.search(/[?#]/);
  if (q >= 0) p = p.slice(0, q);
  if (!p.startsWith('/')) p = '/' + p;
  p = p.replace(/\/{2,}/g, '/');
  if (p.length > 1 && p.endsWith('/')) p = p.slice(0, -1);
  p = p.replace(/[^A-Za-z0-9/_\-.]/g, '');
  return 'page:' + (p.slice(0, 160) || '/');
}

/** 访客 id 校验：前端 localStorage 生成的 32 位 hex（兼容 UUID 带横线），非法则回落匿名 */
export function normalizeVid(raw: string | undefined): string {
  const v = String(raw ?? '').replace(/-/g, '');
  return /^[0-9a-fA-F]{16,40}$/.test(v) ? v.toLowerCase() : 'anon';
}

/** 6 项统计读数（今日/累计 × PV/UV × 全站/本页） */
export interface VisitStats {
  todayPv: number;
  todayUv: number;
  sitePv: number;
  siteUv: number;
  pagePv: number;
  pageUv: number;
}

export const ZERO_STATS: VisitStats = { todayPv: 0, todayUv: 0, sitePv: 0, siteUv: 0, pagePv: 0, pageUv: 0 };

/** 已知爬虫/脚本 UA 片段（小写匹配）：命中即不计 PV，避免机器人把访问量刷虚高 */
const BOT_UA = ['bot', 'spider', 'crawler', 'scrapy', 'curl', 'wget', 'python-requests', 'headlesschrome', 'phantomjs'];

/** 异常 UA 判定：空 UA 或命中已知爬虫片段 → 不计入统计 */
export function isBotUa(ua: string | undefined): boolean {
  const s = String(ua ?? '').toLowerCase().trim();
  if (!s) return true;
  return BOT_UA.some((x) => s.includes(x));
}

/** 打点节流窗口（秒）：同一访客在此窗口内的重复打点只计首次，防止刷新/脚本刷 PV */
export const HIT_WINDOW_SEC = 10;

/**
 * 高频打点判定：KV 中存该 vid 上次计入的时间戳（秒）。
 * 距上次不足窗口 → 返回 true（跳过本次计数）；首次或已过期 → false（放行）。
 */
export function isRapidHit(lastHitSec: number | undefined, nowSec: number): boolean {
  return Number.isFinite(lastHitSec) && nowSec - (lastHitSec as number) < HIT_WINDOW_SEC;
}

/**
 * 看板窗口枚举：今日 / 近 7 日 / 近 30 日。
 * 用于后台访问统计页的窗口切换（纯常量，避免前后台魔法数字漂移）。
 */
export const STAT_WINDOWS = { today: 1, week: 7, month: 30 } as const;
export type StatWindow = keyof typeof STAT_WINDOWS;

/** 由日期键 YYYY-MM-DD 反推 UTC 毫秒（用于按日曲线补齐缺失日期） */
export function dayKeyToMs(day: string): number {
  return Date.parse(day + 'T00:00:00Z');
}

/** 生成 [startDay, ..., today] 的连续日期键（UTC+8 日界，长度 = window 天数） */
export function recentDays(today: string, windowDays: number): string[] {
  const end = dayKeyToMs(today);
  const out: string[] = [];
  for (let i = windowDays - 1; i >= 0; i--) {
    out.push(new Date(end - i * 86400_000).toISOString().slice(0, 10));
  }
  return out;
}
