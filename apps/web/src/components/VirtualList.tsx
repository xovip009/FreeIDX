/**
 * 虚拟滚动（B4）：不定高列表的窗口化渲染。
 *  - 仅当 items 数 > threshold 时启用虚拟化（否则原样渲染全部，零额外开销）；
 *  - 用估计行高（estimate）推算可视窗口与占位高度；条目高度差异大时滚动条轻微近似，
 *    但渲染内容始终正确（窗口随 scrollTop 移动）；
 *  - 滚动近底触发 onNearEnd（配合「查看所有回复」无限加载）。
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';

export function VirtualList<T>({
  items,
  itemKey,
  renderItem,
  estimate = 120,
  threshold = 20,
  overscan = 4,
  containerClass,
  className,
  onNearEnd,
  nearEndGap = 320,
}: {
  items: T[];
  itemKey: (it: T, i: number) => string | number;
  renderItem: (it: T, i: number) => ReactNode;
  estimate?: number;
  threshold?: number;
  overscan?: number;
  containerClass?: string;
  className?: string;
  onNearEnd?: () => void;
  nearEndGap?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(0);
  const active = items.length > threshold;

  useEffect(() => {
    if (!active) return;
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el);
    setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, [active]);

  /* 滚动近底：距底 < nearEndGap 触发加载更多 */
  useEffect(() => {
    if (!active || !onNearEnd) return;
    const el = ref.current;
    if (!el) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < nearEndGap) onNearEnd();
  }, [scrollTop, viewH, active, items.length, onNearEnd, nearEndGap]);

  if (!active) {
    return (
      <div ref={ref} className={containerClass}>
        {items.map((it, i) => (
          <div key={itemKey(it, i)} className={className}>
            {renderItem(it, i)}
          </div>
        ))}
      </div>
    );
  }

  const total = items.length * estimate;
  const start = Math.max(0, Math.floor(scrollTop / estimate) - overscan);
  const end = Math.min(items.length, Math.ceil((scrollTop + viewH) / estimate) + overscan);
  const padTop = start * estimate;
  const padBottom = Math.max(0, total - end * estimate);

  return (
    <div ref={ref} className={containerClass} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
      <div style={{ paddingTop: padTop, paddingBottom: padBottom }}>
        {items.slice(start, end).map((it, i) => (
          <div key={itemKey(it, start + i)} className={className}>
            {renderItem(it, start + i)}
          </div>
        ))}
      </div>
    </div>
  );
}
