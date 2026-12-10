import { htmlToMarkdown } from './editor-markdown';
import { markdownToHtml } from './markdown-to-html';

/**
 * 编辑器模式切换的纯逻辑（供 web 调用、API 测试回归）。
 * 铁律：切换只产出「预览」，未经确认绝不落盘、不重写任一侧内容。
 */

export interface SwitchPreview {
  dir: 'to-md' | 'to-rich';
  /** 预览（也是确认时唯一落盘的内容），计算一次后复用，避免二次转换漂移 */
  content: string;
}

/**
 * 计算切换预览。不修改任何输入，只返回应当展示给用户的预览结果。
 * - mdMode=true（源码→富文本）：把 mdText 渲染成 HTML；空源码预览为空（确认时必须清空富文本）
 * - mdMode=false（富文本→源码）：把编辑器 HTML 反转成 Markdown 源码
 */
export function planSwitchPreview(mdMode: boolean, editorHtml: string, mdText: string): SwitchPreview {
  if (mdMode) {
    return { dir: 'to-rich', content: mdText.trim() ? markdownToHtml(mdText) : '' };
  }
  return { dir: 'to-md', content: htmlToMarkdown(editorHtml) };
}

/**
 * 模式切换快捷键判定。
 * 必须传 e.code（物理键位 KeyT/KeyE），禁止用 e.key —— Mac 上 Option+T 会把 e.key 变成「†」，
 * 用 e.key 判断将永远失败（v2.9.51 坑）。
 *
 * 组合：
 *   主入口（无浏览器保留）：Ctrl/Cmd + Shift + Alt/Option + T
 *   兼容入口（尽力而为）：Ctrl/Cmd + Shift + T/E
 */
export function isSwitchHotkey(input: {
  code: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
}): 'primary' | 'legacy' | null {
  const hasMod = input.ctrlKey === true || input.metaKey === true;
  if (!hasMod) return null;
  const code = input.code;
  if (code !== 'KeyT' && code !== 'KeyE') return null;
  const shift = input.shiftKey === true;
  const alt = input.altKey === true;
  if (shift && alt && code === 'KeyT') return 'primary';
  if (shift && !alt && (code === 'KeyT' || code === 'KeyE')) return 'legacy';
  return null;
}
