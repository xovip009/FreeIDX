/**
 * 编辑器 Markdown 粘贴支持：
 * - 粘贴 Markdown 文本时自动转换为 TipTap HTML
 * - 工具栏「Markdown」按钮：粘贴 Markdown → 插入转换后的内容
 */
import { useRef } from 'react';

/** 轻量 Markdown → HTML 转换器（支持标题、粗体、斜体、行内代码、代码块、链接、列表、引用） */
export function markdownToHtml(md: string): string {
  let html = md;

  // 代码块 ```...```
  html = html.replace(/```(\w*)\n?([\s\S]*?)```/g, (_m, lang, code) => {
    const escaped = code.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    return `<pre><code${lang ? ` class="language-${lang}"` : ''}>${escaped}</code></pre>`;
  });

  // 行内代码
  html = html.replace(/`([^`\n]+)`/g, '<code>$1</code>');

  // GFM 表格（#18）：连续的 | 行，其中一行是分隔行 (---|---)，转 <table>
  // 必须在段落 </p><p> 处理之前（表格行间的 \n 不能被段落分隔破坏）
  html = html.replace(/((?:^\|.*\|\s*$\n?)+)/gm, (block) => {
    const lines = block
      .split('\n')
      .map((l) => l.trim())
      .filter(Boolean);
    if (lines.length < 2) return block;
    const sepIdx = lines.findIndex((l) => /^(\|[\s:|-]*\|?|\s*[\s:|-]+\s*)$/.test(l) && /-/.test(l));
    if (sepIdx < 0) return block;
    const parseRow = (line: string) =>
      line
        .replace(/^\|/, '')
        .replace(/\|$/, '')
        .split('|')
        .map((c) => c.trim());
    const header = parseRow(lines[0] ?? '');
    const body = lines.slice(sepIdx + 1).filter((l) => l.includes('|')).map(parseRow);
    if (!header.length || !body.length) return block;
    const cell = (c: string, tag: 'th' | 'td') => `<${tag}>${c}</${tag}>`;
    const thead = `<thead><tr>${header.map((c) => cell(c, 'th')).join('')}</tr></thead>`;
    const tbody = `<tbody>${body.map((row) => `<tr>${row.map((c) => cell(c, 'td')).join('')}</tr>`).join('')}</tbody>`;
    return `<table>${thead}${tbody}</table>`;
  });

  // 标题
  html = html.replace(/^######\s+(.+)$/gm, '<h6>$1</h6>');
  html = html.replace(/^#####\s+(.+)$/gm, '<h5>$1</h5>');
  html = html.replace(/^####\s+(.+)$/gm, '<h4>$1</h4>');
  html = html.replace(/^###\s+(.+)$/gm, '<h3>$1</h3>');
  html = html.replace(/^##\s+(.+)$/gm, '<h2>$1</h2>');
  html = html.replace(/^#\s+(.+)$/gm, '<h1>$1</h1>');

  // 粗体 + 斜体
  html = html.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
  html = html.replace(/_(.+?)_/g, '<em>$1</em>');

  // 链接
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>');

  // 引用
  html = html.replace(/^&gt;\s+(.+)$/gm, '<blockquote>$1</blockquote>');

  // 无序列表
  html = html.replace(/^[-*+]\s+(.+)$/gm, '<li>$1</li>');
  html = html.replace(/(<li>.*<\/li>\n?)+/g, (m) => `<ul>${m}</ul>`);

  // 有序列表
  html = html.replace(/^\d+\.\s+(.+)$/gm, '<li>$1</li>');

  // 空行 → 段落分隔
  html = html.replace(/\n\n+/g, '</p><p>');
  // 单行 → <p>（#18：块级标签开头不包 <p>，否则 <table>/<pre> 落入 <p> 非法嵌套被浏览器拆散）
  const BLOCK_START = /^(<table|<pre|<ul|<ol|<blockquote|<h[1-6])/;
  if (!html.startsWith('<p>') && !BLOCK_START.test(html)) html = `<p>${html}</p>`;
  html = html.replace(/\n/g, '<br/>');

  return html;
}

/** 检测粘贴内容是否像 Markdown（含 #、**、`、| 表格等标记） */
export function looksLikeMarkdown(text: string): boolean {
  return /^(\s*(#|[*_~`]|\|)|\d+\.\s|-\s|\*\s)/m.test(text);
}

export function useMarkdown() {
  const mdRef = useRef(false);
  const toggleMarkdown = () => {
    mdRef.current = !mdRef.current;
  };
  return { mdRef, toggleMarkdown };
}
