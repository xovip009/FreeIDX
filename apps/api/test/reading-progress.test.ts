import { describe, expect, it } from 'vitest';
import { readingProgressPercent, type ReadingProgressInput } from '@freeidx/shared';

const base: ReadingProgressInput = {
  scrollY: 0,
  viewportH: 800,
  docH: 3000,
  articleTop: 200,
  articleH: 1600,
  headerOffset: 87,
};

describe('readingProgressPercent（C5 阅读进度纯函数）', () => {
  it('起点之前为 0：正文顶部尚未滚到顶栏下沿', () => {
    expect(readingProgressPercent({ ...base, scrollY: 0 })).toBe(0);
    expect(readingProgressPercent({ ...base, scrollY: 100 })).toBe(0);
  });

  it('起点到终点线性推进，终点为 100', () => {
    const start = base.articleTop - base.headerOffset; // 113
    const end = base.articleTop + base.articleH - base.viewportH; // 1000
    expect(readingProgressPercent({ ...base, scrollY: start })).toBe(0);
    expect(readingProgressPercent({ ...base, scrollY: (start + end) / 2 })).toBe(50);
    expect(readingProgressPercent({ ...base, scrollY: end })).toBe(100);
  });

  it('超过终点仍钳制在 100', () => {
    expect(readingProgressPercent({ ...base, scrollY: 99999 })).toBe(100);
  });

  it('正文短于一屏：以滚到文档底为 100，无除零', () => {
    const short = { ...base, articleH: 300, articleTop: 100, docH: 1200 };
    expect(readingProgressPercent({ ...short, scrollY: 0 })).toBe(0);
    expect(readingProgressPercent({ ...short, scrollY: 400 })).toBe(100); // 1200-800=400
    expect(readingProgressPercent({ ...short, scrollY: 200 })).toBe(50);
  });

  it('文档不足一屏时直接视为读完（100）', () => {
    expect(readingProgressPercent({ ...base, docH: 600, viewportH: 800, articleH: 200 })).toBe(100);
  });

  it('异常尺寸安全归零，不产生 NaN', () => {
    expect(readingProgressPercent({ ...base, viewportH: 0 })).toBe(0);
    expect(readingProgressPercent({ ...base, articleH: 0 })).toBe(0);
    expect(readingProgressPercent({ ...base, scrollY: Number.NaN })).toBe(0);
  });
});
