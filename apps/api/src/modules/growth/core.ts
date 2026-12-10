/**
 * 成长激励纯逻辑（A2 每日任务 / A4 帖子打赏）：无 I/O，单测友好。
 *
 * A2：任务定义固定 3 项（发帖/回帖/签到），每日目标数存 KV `tt_daily_tasks`（可后台调），
 *     完成态与领奖幂等复用 `bbs_point_log.biz_key = task:{uid}:{key}:{day}`，
 *     进度按当日现成数据计数：发帖/回帖取 bbs_point_log(reason=thread|reply)，签到取 bbs_checkin。
 *     三项均有现成数据源，零新增写侧打点。
 * A4：打赏金额限定档位（整数 credits），禁止自赏、禁止 <=0 或超上限。
 */

export const DAILY_TASK_KEYS = ['thread', 'reply', 'checkin'] as const;
export type DailyTaskKey = (typeof DAILY_TASK_KEYS)[number];

export interface DailyTaskDef {
  key: DailyTaskKey;
  /** 默认每日目标次数 */
  target: number;
  /** 完成奖励经验 */
  reward: number;
}

/** 出厂任务表；KV 可覆盖 target/reward（0 或负数视为关闭该项）。 */
export const DEFAULT_DAILY_TASKS: ReadonlyArray<DailyTaskDef> = [
  { key: 'thread', target: 1, reward: 10 },
  { key: 'reply', target: 3, reward: 10 },
  { key: 'checkin', target: 1, reward: 10 },
];

/** 解析 KV 中的任务配置：容错非法 JSON / 非数字 → 回落默认值；单项 target<=0 视为关闭。 */
export function parseDailyTasks(raw: string | null | undefined): DailyTaskDef[] {
  let obj: Record<string, unknown> = {};
  try {
    obj = JSON.parse(raw ?? '{}') as Record<string, unknown>;
  } catch {
    /* 非法 JSON 回落默认 */
  }
  return DEFAULT_DAILY_TASKS.map((d) => {
    const over = obj[d.key];
    if (!over || typeof over !== 'object') return { ...d };
    const o = over as Record<string, unknown>;
    const target = Number(o.target);
    const reward = Number(o.reward);
    return {
      key: d.key,
      target: Number.isFinite(target) && target > 0 ? Math.min(100, Math.floor(target)) : d.target,
      reward: Number.isFinite(reward) && reward >= 0 ? Math.min(1000, Math.floor(reward)) : d.reward,
    };
  });
}

/** 任务领奖幂等键（与 point_log.biz_key 一致，跨天自动失效）。 */
export function taskBizKey(uid: number, key: DailyTaskKey, day: number): string {
  return `task:${uid}:${key}:${day}`;
}

/** 打赏金额档位（credits）：只允许下列整数值，杜绝任意转账套利。 */
export const TIP_AMOUNTS = [1, 5, 10, 50, 100] as const;

/** 归一打赏金额：非法档位返回 null（调用方据此拒绝）。 */
export function normalizeTip(raw: unknown): number | null {
  const n = Number(raw);
  if (!Number.isInteger(n)) return null;
  return (TIP_AMOUNTS as readonly number[]).includes(n) ? n : null;
}

/** 打赏幂等键：同一人对同一主题在 60s 窗口内只记一次（防连点刷流水/刷榜）。 */
export function tipBizKey(uid: number, tid: number, minute: number): string {
  return `tip:${uid}:${tid}:${minute}`;
}
