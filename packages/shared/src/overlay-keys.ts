/**
 * 遮罩层键盘行为（D2）：纯函数，锁定 Esc 关闭与 Tab 焦点陷阱的判定规则。
 *
 * useOverlay 在浏览器里用 document 事件驱动，web 无单测框架；把「给一个键盘事件与焦点位置，
 * 该做什么」抽成纯函数，在 API 测试里确定性覆盖，防止后续改动破坏编辑器切换预览弹窗的
 * 键盘可达性（Esc 关闭、Tab 在面板内循环、焦点外逃拉回）。
 */

/** 键盘动作判定所需的输入（与 DOM KeyboardEvent 解耦，便于测试） */
export interface OverlayKeyInput {
  key: string;
  shiftKey: boolean;
  /** 当前焦点元素是否是面板内第一个可聚焦元素 */
  activeIsFirst: boolean;
  /** 当前焦点元素是否是面板内最后一个可聚焦元素 */
  activeIsLast: boolean;
  /** 当前焦点元素是否在面板内 */
  activeInside: boolean;
  /** 面板内是否有可聚焦元素 */
  hasFocusable: boolean;
}

/** 判定结果 */
export type OverlayKeyAction =
  | { kind: 'close' }
  | { kind: 'focus-last' }
  | { kind: 'focus-first' }
  | { kind: 'none' };

/** Esc 恒关闭；Tab 在首尾间循环；焦点外逃拉回首项；其余不处理。 */
export function resolveOverlayKey(input: OverlayKeyInput): OverlayKeyAction {
  if (input.key === 'Escape') return { kind: 'close' };
  if (input.key !== 'Tab') return { kind: 'none' };
  if (!input.hasFocusable) return { kind: 'none' };
  if (input.shiftKey && input.activeIsFirst) return { kind: 'focus-last' };
  if (!input.shiftKey && input.activeIsLast) return { kind: 'focus-first' };
  if (!input.activeInside) return { kind: 'focus-first' };
  return { kind: 'none' };
}
