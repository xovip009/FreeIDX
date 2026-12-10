/**
 * 用户等级（C1）：从现有经验值 credits 派生 LV，无需新增 DB 字段 / 迁移。
 * 分段采用「每级所需经验 = BASE + STEP × (lv-1)」的等差递增：
 *   LV1: 0      LV2: 100    LV3: 300    LV4: 600    LV5: 1000 …
 * 累计门槛 = BASE×n + STEP×n(n-1)/2，LV 上限 60（避免极端经验算出超大数）。
 * 该函数是唯一口径：积分面板 / 用户主页 / 帖子作者徽章共用，改动须同步测试。
 */

const BASE = 100; // LV1→LV2 所需经验
const STEP = 100; // 每升一级，下一级门槛递增
const MAX_LEVEL = 60;

/** 升到 level 所需累计经验（level 从 1 起；LV1 = 0） */
export function levelThreshold(level: number): number {
  const n = Math.max(0, Math.floor(level) - 1);
  return BASE * n + (STEP * n * (n - 1)) / 2;
}

export interface UserLevel {
  /** 当前等级（1..MAX_LEVEL） */
  level: number;
  /** 当前级起点经验 */
  current: number;
  /** 下一级所需累计经验；满级时等于 current */
  next: number;
  /** 本级进度 0..100；满级为 100 */
  progress: number;
  /** 是否满级 */
  maxed: boolean;
}

/** 由经验值计算等级信息。负数/非数按 0 处理。 */
export function levelOf(credits: number | string | null | undefined): UserLevel {
  const exp = Math.max(0, Number(credits) || 0);
  let level = 1;
  while (level < MAX_LEVEL && exp >= levelThreshold(level + 1)) level++;
  const current = levelThreshold(level);
  const next = level >= MAX_LEVEL ? current : levelThreshold(level + 1);
  const progress = next > current ? Math.min(100, Math.floor(((exp - current) / (next - current)) * 100)) : 100;
  return { level, current, next, progress, maxed: level >= MAX_LEVEL };
}

/**
 * 等级权益（A1）：把 LV 映射为具体权益，供写侧/上传侧与前台展示共用同一口径。
 * 纯函数、显式分档（无运行时推断）；每档权益随等级单调不减，避免"升级反而变差"。
 *  - attachMaxBytes：单附件上传上限（字节）；LV1 保持出厂 8MB，LV10+ 放宽到 20MB（服务端硬上限）。
 *  - dailyWriteLimit：写操作（发帖/回帖）每 60s 窗口上限，高等级更宽松。
 */
export interface LevelPerks {
  attachMaxBytes: number;
  dailyWriteLimit: number;
}

const MB = 1024 * 1024;

/** 权益分档表：{ 最低等级, 权益 }，从高到低匹配；末档兜底 LV1。 */
const PERK_TIERS: ReadonlyArray<readonly [number, LevelPerks]> = [
  [10, { attachMaxBytes: 20 * MB, dailyWriteLimit: 20 }],
  [5, { attachMaxBytes: 12 * MB, dailyWriteLimit: 16 }],
  [3, { attachMaxBytes: 10 * MB, dailyWriteLimit: 14 }],
  [1, { attachMaxBytes: 8 * MB, dailyWriteLimit: 12 }],
];

/** 按经验值派生权益（与 levelOf 同源；传入 credits 直接算，调用方无需先算 level）。 */
export function perksOf(credits: number | string | null | undefined): LevelPerks {
  const lv = levelOf(credits).level;
  for (const [min, perks] of PERK_TIERS) if (lv >= min) return perks;
  return PERK_TIERS[PERK_TIERS.length - 1]![1];
}
