/**
 * B 首图 head 预载（LCP）：纯函数口径回归。
 * 断言生成的 <link rel=preload> 与 core/fmt.ts 的 withSrcset 逐字一致 —— 不一致浏览器就无法复用缓存，
 * 会白下载两遍（比不预载更差）。
 */
import { describe, expect, it } from 'vitest';
import { threadFirstImagePreload } from '../src/core/shell-preload';

const BASE = '/api/attachments/151/preview';
const SRCSET = `${BASE}?t=1 400w, ${BASE}?w=800 800w, ${BASE} 1600w`;
const SIZES = '(max-width: 800px) 100vw, 800px';

describe('首图 head 预载', () => {
  it('首帖正文含本站附件图 → 输出 preload 标签，srcset/sizes 与正文一致', () => {
    const fmt = `<p>开场</p><img src="${BASE}" alt="封面"><p>正文</p>`;
    const out = threadFirstImagePreload(fmt);
    expect(out).toContain('rel="preload"');
    expect(out).toContain('as="image"');
    expect(out).toContain(`href="${BASE}?w=800"`);
    expect(out).toContain(`imagesrcset="${SRCSET}"`);
    expect(out).toContain(`imagesizes="${SIZES}"`);
    expect(out).toContain('fetchpriority="high"');
  });

  it('带引号/单引号的 src 均能解析', () => {
    expect(threadFirstImagePreload(`<img src='${BASE}'>`)).toContain(`href="${BASE}?w=800"`);
  });

  it('已带 query 的 src 归一到 base，避免 srcset 重复参数', () => {
    const fmt = `<img src="${BASE}?t=1">`;
    const out = threadFirstImagePreload(fmt);
    expect(out).toContain(`href="${BASE}?w=800"`);
    expect(out).toContain(`imagesrcset="${SRCSET}"`);
  });

  it('外链图 / 无图 / 空正文 → 空串，页面行为不变', () => {
    expect(threadFirstImagePreload('<img src="https://cdn.example.com/a.png">')).toBe('');
    expect(threadFirstImagePreload('<p>纯文字</p>')).toBe('');
    expect(threadFirstImagePreload('')).toBe('');
  });

  it('第一个 img 是外链但后续有本站图 → 仍取正文首图位置，不误取第二张', () => {
    // 首图（LCP 候选）按正文顺序，外链首图无法生成本站 srcset → 跳过整段预载
    const fmt = `<img src="https://cdn.example.com/a.png"><img src="${BASE}">`;
    expect(threadFirstImagePreload(fmt)).toBe('');
  });
});
