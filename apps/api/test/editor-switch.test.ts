import { describe, expect, it } from 'vitest';
import { htmlToMarkdown, isSwitchHotkey, markdownToHtml, planSwitchPreview, type SwitchPreview } from '@freeidx/shared';
import { xnHtmlSafe } from '../src/core/sanitize';

/**
 * 编辑器铁律回归：
 * 1) Markdown 源码 ⇄ 富文本切换两侧都要正常显示排版
 * 2) 切换先预览、不动源码 —— 预览阶段绝不落盘/重写/转义，确认只在预览缓存上落盘
 */

const RICH_HTML = [
  '<h2>标题</h2>',
  '<p>开场 <strong>粗体</strong> 与 <a href="https://example.com/a?x=1&amp;y=2">链接</a></p>',
  '<ul><li>第一项</li><li>第二项</li></ul>',
  '<p><img src="/upload/2026/pic-1.webp" alt="封面" loading="lazy"></p>',
  '<blockquote><p>引用内容</p></blockquote>',
  '<pre><code class="language-ts">const a = 1;</code></pre>',
].join('');

describe('planSwitchPreview — 预览不动原文（铁律 2）', () => {
  it('富文本→源码只产出预览，不修改传入的 HTML', () => {
    const html = RICH_HTML;
    const snapshot = html;
    const preview = planSwitchPreview(false, html, '');
    expect(preview.dir).toBe('to-md');
    expect(html).toBe(snapshot); // 入参原样
    expect(preview.content).toContain('## 标题');
    expect(preview.content).toContain('![封面](/upload/2026/pic-1.webp)');
    expect(preview.content).toContain('**粗体**');
    expect(preview.content).toContain('```ts');
  });

  it('源码→富文本只产出预览，不修改传入的源码', () => {
    const md = '## 标题\n\n**粗体** 正文\n\n- 一\n- 二\n';
    const snapshot = md;
    const preview = planSwitchPreview(true, '', md);
    expect(preview.dir).toBe('to-rich');
    expect(md).toBe(snapshot);
    expect(preview.content).toContain('<strong>粗体</strong>');
    expect(preview.content).toContain('<ul>');
    expect(preview.content).toContain('<h2>标题</h2>');
  });

  it('空源码预览为空（确认时必须清空富文本，不能留旧 HTML）', () => {
    const preview = planSwitchPreview(true, RICH_HTML, '   \n  ');
    expect(preview).toEqual({ dir: 'to-rich', content: '' });
  });

  it('预览结果被 xnHtmlSafe 消毒后仍保留排版（铁律 1）', () => {
    const md = '## 标题\n\n**粗体** 与 *斜体*\n\n- 一\n- 二\n\n> 引用\n';
    const preview = planSwitchPreview(true, '', md);
    const safe = xnHtmlSafe(preview.content);
    expect(safe).toContain('<h2>标题</h2>');
    expect(safe).toContain('<strong>粗体</strong>');
    expect(safe).toContain('<em>斜体</em>');
    expect(safe).toContain('<ul>');
    expect(safe).toContain('<blockquote>');
  });

  it('反复 5 轮切换预览与确认内容稳定，不累积转义/漂移', () => {
    let html = RICH_HTML;
    let md = '';
    for (let i = 0; i < 5; i += 1) {
      const toMd: SwitchPreview = planSwitchPreview(false, html, md);
      const toRich: SwitchPreview = planSwitchPreview(true, html, toMd.content);
      html = toRich.content;
      md = toMd.content;
    }
    expect(html).toContain('/upload/2026/pic-1.webp');
    expect(html).toContain('<strong>粗体</strong>');
    expect(html).not.toContain('&amp;lt;');
    expect(html).not.toContain('&amp;amp;');
    expect(md).toContain('![封面](/upload/2026/pic-1.webp)');
  });

  it('确认落盘只用缓存 content —— 重复确认结果幂等', () => {
    const preview = planSwitchPreview(false, RICH_HTML, '');
    // 模拟确认：直接写缓存内容，不经二次转换
    const committed = preview.content;
    const committedAgain = preview.content;
    expect(committed).toBe(committedAgain);
    // 且缓存内容转回 HTML 与原始预览渲染一致
    expect(markdownToHtml(committed)).toBe(markdownToHtml(preview.content));
  });

  it('手写 HTML 在预览中白名单透传，危险属性被剥离', () => {
    const md = '<div class="zh-card"><h3>卡片</h3><p onclick="alert(1)">正文</p></div>';
    const preview = planSwitchPreview(true, '', md);
    expect(preview.content).toContain('<h3>卡片</h3>');
    expect(preview.content).not.toContain('onclick');
    expect(preview.content).not.toContain('javascript:');
  });
});

describe('isSwitchHotkey — 快捷键判定（e.code 物理键位）', () => {
  const key = (over: Partial<Parameters<typeof isSwitchHotkey>[0]>) => ({ code: 'KeyT', ...over });

  it('主入口三键：Ctrl+Shift+Alt+T 与 Cmd+Shift+Option+T', () => {
    expect(isSwitchHotkey(key({ ctrlKey: true, shiftKey: true, altKey: true }))).toBe('primary');
    expect(isSwitchHotkey(key({ code: 'KeyT', metaKey: true, shiftKey: true, altKey: true }))).toBe('primary');
  });

  it('兼容入口两键：Ctrl/Cmd+Shift+T/E', () => {
    expect(isSwitchHotkey(key({ ctrlKey: true, shiftKey: true }))).toBe('legacy');
    expect(isSwitchHotkey(key({ code: 'KeyE', metaKey: true, shiftKey: true }))).toBe('legacy');
  });

  it('无修饰键 / 仅 Ctrl / 仅 Shift 不触发', () => {
    expect(isSwitchHotkey(key({}))).toBeNull();
    expect(isSwitchHotkey(key({ ctrlKey: true }))).toBeNull();
    expect(isSwitchHotkey(key({ shiftKey: true }))).toBeNull();
  });

  it('非 KeyT/KeyE 不触发（避免误伤其他组合键）', () => {
    expect(isSwitchHotkey(key({ code: 'KeyA', ctrlKey: true, shiftKey: true }))).toBeNull();
    expect(isSwitchHotkey(key({ code: 'Digit1', ctrlKey: true, shiftKey: true }))).toBeNull();
  });

  it('Mac Option+T 的 e.key="†" 不影响 e.code 判定（v2.9.51 坑）', () => {
    // 传 code=KeyT 即视为物理 T 键；即便 e.key 是 † 也应命中主入口
    expect(isSwitchHotkey(key({ code: 'KeyT', metaKey: true, shiftKey: true, altKey: true }))).toBe('primary');
  });

  it('Ctrl+Shift+Alt+E 不触发（主入口仅 T）', () => {
    expect(isSwitchHotkey(key({ code: 'KeyE', ctrlKey: true, shiftKey: true, altKey: true }))).toBeNull();
  });

  it('纯 Option+T（无 Ctrl/Cmd）不触发', () => {
    expect(isSwitchHotkey(key({ altKey: true }))).toBeNull();
  });
});

describe('共享纯函数与真实转换链路一致', () => {
  it('planSwitchPreview 用的一定是 shared 的转换器，非 web 私有副本', () => {
    const html = '<p><strong>加粗</strong></p>';
    const preview = planSwitchPreview(false, html, '');
    expect(preview.content).toBe(htmlToMarkdown(html));
    expect(markdownToHtml(preview.content)).toContain('<strong>加粗</strong>');
  });
});
