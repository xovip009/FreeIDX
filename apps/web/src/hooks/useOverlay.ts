/**
 * 遮罩层通用可访问性行为：抽屉 / 前台 Modal / 登录弹窗共用。
 *
 * 统一收口四件事（此前三处各自实现且互有缺失）：
 *  1) Escape 关闭；
 *  2) 打开时聚焦面板内首个可聚焦元素，Tab 在面板内循环（焦点陷阱）；
 *  3) 关闭时把焦点还给打开遮罩的那个 trigger；
 *  4) 进入时锁 body 滚动，退出后恢复**原值**（不写空串，避免覆盖别的锁）。
 *
 * SSR / 首帧安全：所有 document 访问都在 useEffect 内，服务端渲染不执行。
 * onClose 走 ref 转接，调用方每次渲染传新函数也不会让 effect 重跑（不会误归还焦点）。
 */
import { useEffect, useRef } from 'react';
import { resolveOverlayKey } from '@freeidx/shared';

type PanelRef = { readonly current: HTMLElement | null };

const FOCUSABLE =
  'a[href],button:not([disabled]),textarea:not([disabled]),input:not([disabled]),select:not([disabled]),[tabindex]:not([tabindex="-1"])';

export function useOverlay(open: boolean, onClose: () => void, panelRef: PanelRef): void {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    if (!open) return;

    /* 打开前的焦点即 trigger（汉堡钮 / 发消息钮 / 登录入口），关闭后原样还回去 */
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    /* 排除 hidden 子树（如登录弹窗缓存的两个 tab 表单），否则焦点循环会落到不可见控件上 */
    const focusables = (): HTMLElement[] =>
      panelRef.current
        ? Array.from(panelRef.current.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => !el.closest('[hidden]'))
        : [];

    /* 进入即聚焦首个可聚焦元素（含关闭按钮） */
    focusables()[0]?.focus();

    const onKey = (e: KeyboardEvent): void => {
      const items = focusables();
      const first = items[0] ?? null;
      const last = items[items.length - 1] ?? null;
      const active = document.activeElement;
      /* 判定收口到 shared 纯函数（测试锁死 Esc/Tab/焦点陷阱行为），此处只执行 DOM 副作用 */
      const action = resolveOverlayKey({
        key: e.key,
        shiftKey: e.shiftKey,
        activeIsFirst: first !== null && active === first,
        activeIsLast: last !== null && active === last,
        activeInside: active !== null && Boolean(panelRef.current?.contains(active)),
        hasFocusable: items.length > 0,
      });
      if (action.kind === 'close') {
        onCloseRef.current();
      } else if (action.kind === 'focus-last') {
        e.preventDefault();
        last?.focus();
      } else if (action.kind === 'focus-first') {
        e.preventDefault();
        first?.focus();
      }
    };
    document.addEventListener('keydown', onKey);

    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = prevOverflow;
      trigger?.focus();
    };
  }, [open, panelRef]);
}
