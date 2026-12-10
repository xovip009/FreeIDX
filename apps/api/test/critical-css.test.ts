import { describe, expect, it } from 'vitest';
import { withStylesheetPriority } from '@freeidx/shared';

describe('withStylesheetPriority（B6 关键 CSS 提权）', () => {
  it('给主 stylesheet link 补 fetchpriority=high', () => {
    const html = '<head><link rel="stylesheet" crossorigin href="/assets/index-abc.css"></head>';
    expect(withStylesheetPriority(html)).toContain('<link rel="stylesheet" fetchpriority="high" crossorigin href="/assets/index-abc.css">');
  });

  it('幂等：已有 fetchpriority 不重复叠加', () => {
    const html = '<link rel="stylesheet" fetchpriority="low" href="/a.css">';
    expect(withStylesheetPriority(html)).toBe(html);
  });

  it('不误伤 preload / modulepreload 等其他 link', () => {
    const html = '<link rel="preload" as="font" href="/f.woff2"><link rel="modulepreload" href="/x.js">';
    expect(withStylesheetPriority(html)).toBe(html);
  });

  it('骨架屏内联 style 原样保留', () => {
    const html = '<style>#fi-boot{display:block}</style><link rel="stylesheet" href="/a.css">';
    const out = withStylesheetPriority(html);
    expect(out).toContain('#fi-boot{display:block}');
    expect(out).toContain('fetchpriority="high"');
  });

  it('多个 stylesheet 全部处理', () => {
    const html = '<link rel="stylesheet" href="/a.css"><link rel="stylesheet" href="/b.css">';
    expect(withStylesheetPriority(html).match(/fetchpriority="high"/g)?.length).toBe(2);
  });
});
