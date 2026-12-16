/**
 * C5 阅读进度条（纯前端、渐进增强）：
 *  - 固定在视口最顶部的 3px 细条，随正文阅读进度推进；不遮挡顶栏交互（pointer-events-none）。
 *  - 阅读进度计算复用 shared 纯函数 readingProgressPercent（同一口径，API 侧单测覆盖）。
 *  - rAF 节流 scroll/resize/load，只在挂载期间监听；正文元素缺失（骨架/切页）时安全归零。
 *  - 不触碰正文 HTML、不写 DOM 属性、不参与编辑器互转链路（编辑器铁律零影响）。
 */
import { useEffect, useState } from 'react';
import { readingProgressPercent } from '@freeidx/shared';
import { observeTick } from '../lib/ui-watchdog';

export function ReadingProgress({ sourceId }: { sourceId: string }) {
  const [pct, setPct] = useState(0);

  useEffect(() => {
    let raf = 0;
    const measure = (): void => {
      raf = 0;
      const root = document.getElementById(sourceId);
      if (!root) {
        setPct((prev) => (prev === 0 ? prev : 0));
        return;
      }
      const header = document.querySelector('header');
      const h = header instanceof HTMLElement ? Math.round(header.getBoundingClientRect().height) : 0;
      const rect = root.getBoundingClientRect();
      const next = readingProgressPercent({
        scrollY: window.scrollY,
        viewportH: window.innerHeight,
        docH: document.documentElement.scrollHeight,
        articleTop: rect.top + window.scrollY,
        articleH: rect.height,
        headerOffset: (h > 0 ? h : 75) + 12, // 与 ThreadToc.headerOffset 同口径
      });
      setPct((prev) => (prev === next ? prev : next));
    };
    const onScroll = (): void => {
      observeTick('readprog:scroll', 40);
      if (!raf) raf = requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll);
    window.addEventListener('load', onScroll);
    return () => {
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onScroll);
      window.removeEventListener('load', onScroll);
      if (raf) cancelAnimationFrame(raf);
    };
  }, [sourceId]);

  if (pct <= 0) return null;

  return (
    <div
      aria-hidden="true"
      className="pointer-events-none fixed inset-x-0 top-0 z-[1000] h-[3px] bg-transparent"
    >
      <div
        className="h-full bg-brand transition-[width] duration-75 ease-out"
        style={{ width: `${pct}%` }}
      />
    </div>
  );
}
