/** D2 遮罩层键盘可达性：Esc 关闭 + Tab 焦点陷阱判定（编辑器切换预览弹窗共用 useOverlay） */
import { describe, it, expect } from 'vitest';
import { resolveOverlayKey, type OverlayKeyInput } from '@freeidx/shared';

const base: OverlayKeyInput = {
  key: 'Tab',
  shiftKey: false,
  activeIsFirst: false,
  activeIsLast: false,
  activeInside: true,
  hasFocusable: true,
};

describe('D2 遮罩层键盘判定', () => {
  it('Esc 恒关闭（无论焦点位置/是否有可聚焦元素）', () => {
    expect(resolveOverlayKey({ ...base, key: 'Escape', hasFocusable: false })).toEqual({ kind: 'close' });
    expect(resolveOverlayKey({ ...base, key: 'Escape', activeInside: false })).toEqual({ kind: 'close' });
  });

  it('非 Tab/Esc 键不处理', () => {
    expect(resolveOverlayKey({ ...base, key: 'Enter' })).toEqual({ kind: 'none' });
    expect(resolveOverlayKey({ ...base, key: 'a' })).toEqual({ kind: 'none' });
  });

  it('Tab 在末项 → 回到首项', () => {
    expect(resolveOverlayKey({ ...base, activeIsLast: true })).toEqual({ kind: 'focus-first' });
  });

  it('Shift+Tab 在首项 → 跳到末项', () => {
    expect(resolveOverlayKey({ ...base, shiftKey: true, activeIsFirst: true })).toEqual({ kind: 'focus-last' });
  });

  it('焦点在面板外 → Tab 拉回首项', () => {
    expect(resolveOverlayKey({ ...base, activeInside: false })).toEqual({ kind: 'focus-first' });
  });

  it('焦点在面板内中间项 → 不干预（浏览器默认 Tab）', () => {
    expect(resolveOverlayKey(base)).toEqual({ kind: 'none' });
  });

  it('无可聚焦元素 → Tab 不处理', () => {
    expect(resolveOverlayKey({ ...base, hasFocusable: false, activeInside: false })).toEqual({ kind: 'none' });
  });

  it('Shift+Tab 在中间项 → 不干预', () => {
    expect(resolveOverlayKey({ ...base, shiftKey: true })).toEqual({ kind: 'none' });
  });
});
