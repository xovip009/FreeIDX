/**
 * C5 阅读进度：纯函数计算文章正文的阅读进度百分比（0~100）。
 *
 * 口径（与前端组件完全共用，便于单测回归）：
 *  - 起点 = 正文元素顶部进入「顶栏下沿」的滚动位置（articleTop - headerOffset）；
 *  - 终点 = 正文底部到达视口底部的滚动位置（articleBottom - viewportH）；
 *  - 进度 = (scrollY - 起点) / (终点 - 起点)，clamp 到 0~100。
 *  - 正文比视口还短（终点 <= 起点）时，用「滚到文档底部 = 100%」兜底，避免除零与进度条卡住。
 *
 * 全部为整数运算、无 DOM 依赖：Web 组件量好尺寸后传进来，测试可直接断言。
 */

export interface ReadingProgressInput {
  /** 当前滚动位置（window.scrollY） */
  scrollY: number;
  /** 视口高度（window.innerHeight） */
  viewportH: number;
  /** 文档总高度（document.documentElement.scrollHeight） */
  docH: number;
  /** 正文元素相对文档顶部的位置（getBoundingClientRect().top + scrollY） */
  articleTop: number;
  /** 正文元素高度（getBoundingClientRect().height） */
  articleH: number;
  /** 顶栏高度 + 视觉留白（扣掉后进度条不在顶栏下"假读"） */
  headerOffset: number;
}

/** 计算阅读进度百分比（整数 0~100） */
export function readingProgressPercent(input: ReadingProgressInput): number {
  const { scrollY, viewportH, docH, articleTop, articleH, headerOffset } = input;
  if (viewportH <= 0 || articleH <= 0) return 0;

  const start = Math.max(0, articleTop - headerOffset);
  const end = articleTop + articleH - viewportH;

  // 正文短于一屏：以「滚到文档底」为 100%，避免分母为负/零
  if (end <= start) {
    const maxScroll = Math.max(0, docH - viewportH);
    if (maxScroll <= 0) return 100;
    return clampPct((scrollY / maxScroll) * 100);
  }

  return clampPct(((scrollY - start) / (end - start)) * 100);
}

function clampPct(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.min(100, Math.max(0, Math.round(v)));
}
