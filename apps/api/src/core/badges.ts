/**
 * 用户徽章 / 成就（A4）：纯函数，无 D1。
 * 基于 bbs_user 的权威统计列（threads/posts/credits/logins）+ 签到天数推导徽章，
 * 不新增表、不新增计数表。阈值用「达成值」表达，前端据此显示解锁态与进度。
 *
 * 文案不在此处本地化：只回 id / 阈值 / 当前值，前端按 FrontKey 渲染多语言名称，
 * 避免后端 API_MESSAGES 再铺一套十语言词条。
 */

export interface BadgeStatInput {
  threads: number;
  posts: number;
  credits: number;
  logins: number;
  checkinDays: number;
}

export interface BadgeView {
  id: string;
  /** 达成阈值 */
  goal: number;
  /** 当前值 */
  value: number;
  unlocked: boolean;
  /** 0..100 */
  percent: number;
}

/** 徽章定义：id 与前端词条 `badge_{id}` / `badge_{id}_desc` 对应 */
const DEFS: { id: string; key: keyof BadgeStatInput; goal: number }[] = [
  { id: 'first_thread', key: 'threads', goal: 1 },
  { id: 'thread_10', key: 'threads', goal: 10 },
  { id: 'post_100', key: 'posts', goal: 100 },
  { id: 'checkin_7', key: 'checkinDays', goal: 7 },
  { id: 'checkin_30', key: 'checkinDays', goal: 30 },
  { id: 'login_100', key: 'logins', goal: 100 },
  { id: 'credit_1000', key: 'credits', goal: 1000 },
];

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
};

/** 计算徽章列表：顺序即 DEFS 顺序（前端稳定渲染） */
export function evaluateBadges(stats: Partial<BadgeStatInput>): BadgeView[] {
  const s: BadgeStatInput = {
    threads: num(stats.threads),
    posts: num(stats.posts),
    credits: num(stats.credits),
    logins: num(stats.logins),
    checkinDays: num(stats.checkinDays),
  };
  return DEFS.map((d) => {
    const value = s[d.key];
    return {
      id: d.id,
      goal: d.goal,
      value,
      unlocked: value >= d.goal,
      percent: Math.min(100, Math.floor((value / d.goal) * 100)),
    };
  });
}
