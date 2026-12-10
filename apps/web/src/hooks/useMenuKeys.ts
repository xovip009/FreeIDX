/**
 * 下拉菜单键盘导航（C3）：打开时聚焦首项、↑↓ 循环、Esc 关闭并把焦点还给触发按钮。
 * 与 Modal 的焦点陷阱互补：菜单用 role="menu"/"menuitem"，Tab 保持浏览器默认行为。
 */
import { useEffect, type RefObject } from 'react';

const ITEM_SEL = '[role="menuitem"]';

export function useMenuKeys(open: boolean, containerRef: RefObject<HTMLElement | null>, triggerRef: RefObject<HTMLElement | null>, onClose: () => void): void {
  useEffect(() => {
    if (!open) return;
    const items = () => Array.from(containerRef.current?.querySelectorAll<HTMLElement>(ITEM_SEL) ?? []);
    // 打开即聚焦第一项（用 rAF 等 DOM 挂载完成）
    const raf = requestAnimationFrame(() => items()[0]?.focus());
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onClose();
        triggerRef.current?.focus();
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      const list = items();
      if (!list.length) return;
      e.preventDefault();
      const cur = list.indexOf(document.activeElement as HTMLElement);
      const next = e.key === 'ArrowDown'
        ? (cur + 1) % list.length
        : (cur <= 0 ? list.length - 1 : cur - 1);
      list[next]?.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => {
      cancelAnimationFrame(raf);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, containerRef, triggerRef, onClose]);
}
