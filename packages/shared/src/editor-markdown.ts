/**
 * Editor markdown round-trip helpers (shared, DOM-free).
 *
 * The composer has two representations of the same body:
 *   - rich text: HTML produced by TipTap / markdownToHtml
 *   - source: Markdown edited by @uiw/react-md-editor
 *
 * Entering source mode must convert HTML -> Markdown losslessly. Using the
 * editor's plain text drops every non-text node (images, links, embeds, code,
 * tables), which is why image URLs disappeared on mode switches.
 *
 * Both functions are pure so the exact same code can be exercised by the API
 * test suite (Node, no DOM) and consumed by the web bundle.
 */
import { isDirectVideoSrc, isVideoEmbedSrc } from './video-embed';

const VOID_TAGS = new Set(['img', 'br', 'hr', 'input', 'source', 'track', 'wbr']);
const BLOCK_TAGS = new Set([
  'p', 'div', 'section', 'article', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
  'ul', 'ol', 'li', 'blockquote', 'pre', 'table', 'thead', 'tbody', 'tfoot',
  'tr', 'th', 'td', 'hr', 'figure', 'figcaption',
]);

interface Token {
  kind: 'text' | 'open' | 'close';
  tag: string;
  attrs: Record<string, string>;
  selfClosing: boolean;
  value: string;
}

/** Decode the entities emitted by HTML serializers (order matters: &amp; last). */
export function decodeHtmlEntities(s: string): string {
  return s
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&apos;|&#0?39;/gi, "'")
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&');
}

function tokenize(html: string): Token[] {
  const tokens: Token[] = [];
  let text = '';
  let i = 0;
  const flush = () => {
    if (text) {
      tokens.push({ kind: 'text', tag: '', attrs: {}, selfClosing: false, value: text });
      text = '';
    }
  };

  while (i < html.length) {
    if (html[i] !== '<') {
      text += html[i];
      i++;
      continue;
    }
    const gt = html.indexOf('>', i + 1);
    if (gt < 0) {
      text += '<';
      i++;
      continue;
    }
    const raw = html.slice(i + 1, gt);
    // A bare '<' inside prose is text, not markup.
    if (!/^\s*\/?\s*[a-zA-Z]/.test(raw)) {
      text += '<';
      i++;
      continue;
    }
    flush();
    const close = /^\s*\//.test(raw);
    const body = raw.replace(/^\s*\/?\s*/, '').trim();
    const name = /^([a-zA-Z][\w-]*)/.exec(body);
    if (!name) {
      text += '<';
      i++;
      continue;
    }
    const tag = name[1]!.toLowerCase();
    const rest = body.slice(name[1]!.length);
    const attrs: Record<string, string> = {};
    const attrRe = /([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
    let m: RegExpExecArray | null;
    while ((m = attrRe.exec(rest))) {
      attrs[m[1]!.toLowerCase()] = decodeHtmlEntities(m[2] ?? m[3] ?? m[4] ?? '');
    }
    const bare = rest.replace(attrRe, ' ');
    for (const b of bare.match(/[a-zA-Z][\w:-]*/g) ?? []) {
      const key = b.toLowerCase();
      if (!(key in attrs)) attrs[key] = '';
    }
    tokens.push({
      kind: close ? 'close' : 'open',
      tag,
      attrs,
      selfClosing: VOID_TAGS.has(tag) || /\/\s*$/.test(raw),
      value: '',
    });
    i = gt + 1;
  }
  flush();
  return tokens;
}

/** Index of the matching close token for a nested inline/block container. */
function findClose(tokens: Token[], from: number, tag: string): number {
  let depth = 0;
  for (let i = from + 1; i < tokens.length; i++) {
    const t = tokens[i]!;
    if (t.kind === 'open' && t.tag === tag && !t.selfClosing) depth++;
    if (t.kind === 'close' && t.tag === tag) {
      if (depth === 0) return i;
      depth--;
    }
  }
  return -1;
}

function escapeInlineText(s: string): string {
  return decodeHtmlEntities(s)
    .replace(/\\/g, '\\\\')
    .replace(/`/g, '\\`')
    .replace(/\*/g, '\\*')
    .replace(/_/g, '\\_')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

/** Markdown destinations: encode delimiters our own parser cannot handle. */
function wrapUrl(raw: string): string {
  const url = decodeHtmlEntities(raw).trim();
  if (!url) return '';
  if (/[\s<>]/.test(url)) return `<${url.replace(/</g, '%3C').replace(/>/g, '%3E')}>`;
  return url.replace(/\(/g, '%28').replace(/\)/g, '%29').replace(/"/g, '%22');
}

function escapeAlt(raw: string): string {
  return decodeHtmlEntities(raw)
    .replace(/\\/g, '\\\\')
    .replace(/\[/g, '\\[')
    .replace(/\]/g, '\\]')
    .replace(/\n/g, ' ');
}

function escapeAttr(raw: string): string {
  return decodeHtmlEntities(raw).replace(/"/g, '&quot;');
}

/** Re-emit a video player as an embed line accepted by markdownToHtml + TipTap. */
function serializeEmbed(node: Token): string {
  const src = node.attrs.src ?? '';
  const allowed = node.tag === 'iframe' ? isVideoEmbedSrc(src) : isDirectVideoSrc(src);
  if (!allowed) return '';
  const attrs = [
    `src="${escapeAttr(src)}"`,
    node.attrs.width ? `width="${escapeAttr(node.attrs.width)}"` : '',
    node.attrs.height ? `height="${escapeAttr(node.attrs.height)}"` : '',
    node.attrs.title ? `title="${escapeAttr(node.attrs.title)}"` : '',
    'class="video-embed"',
    node.tag === 'video' ? 'controls="controls" preload="metadata"' : 'frameborder="0" allowfullscreen="true"',
  ].filter(Boolean);
  return `<${node.tag} ${attrs.join(' ')}></${node.tag}>`;
}

/** Inline tokens -> Markdown. Pair tags are consumed with their close token. */
function inlineTokens(tokens: Token[]): string {
  let out = '';
  for (let i = 0; i < tokens.length;) {
    const node = tokens[i]!;
    if (node.kind === 'text') {
      out += escapeInlineText(node.value);
      i++;
      continue;
    }
    if (node.kind === 'close') {
      i++;
      continue;
    }
    const tag = node.tag;
    if (tag === 'br') {
      out += '\n';
      i++;
      continue;
    }
    if (tag === 'img') {
      out += `![${escapeAlt(node.attrs.alt ?? '')}](${wrapUrl(node.attrs.src ?? '')})`;
      i++;
      continue;
    }
    if (tag === 'iframe' || tag === 'video') {
      const embed = serializeEmbed(node);
      if (embed) out += `\n${embed}\n`;
      i++;
      continue;
    }
    const end = findClose(tokens, i, tag);
    const children = end >= 0 ? tokens.slice(i + 1, end) : tokens.slice(i + 1);
    const inner = inlineTokens(children);
    switch (tag) {
      case 'a': {
        const href = node.attrs.href ?? '';
        out += href ? `[${inner.trim()}](${wrapUrl(href)})` : inner;
        break;
      }
      case 'strong':
      case 'b':
        out += `**${inner}**`;
        break;
      case 'em':
      case 'i':
        out += `*${inner}*`;
        break;
      case 's':
      case 'del':
      case 'strike':
        out += `~~${inner}~~`;
        break;
      case 'code': {
        // Code spans are literal: never run the Markdown escaping used for
        // prose, or a*b inside code would come back as a\*b after a round trip.
        let raw = '';
        for (const child of children) if (child.kind === 'text') raw += decodeHtmlEntities(child.value);
        out += `\`${raw.replace(/`/g, '\\`')}\``;
        break;
      }
      default:
        out += inner;
        break;
    }
    i = end >= 0 ? end + 1 : i + 1;
  }
  return out;
}

/**
 * Emit one list as a SINGLE block joined by newlines. If each <li> were its
 * own array element, renderBlocks() would join them with blank lines and
 * markdownToHtml() would flush the list on each blank line, splitting one
 * list into several <ul>/<ol> after a mode switch.
 */
function renderList(tokens: Token[], ordered: boolean, depth: number): string[] {
  const items: string[] = [];
  let index = 0;
  for (let i = 0; i < tokens.length;) {
    const node = tokens[i]!;
    if (node.kind === 'open' && node.tag === 'li') {
      const end = findClose(tokens, i, 'li');
      const children = end >= 0 ? tokens.slice(i + 1, end) : tokens.slice(i + 1);
      index++;
      const parts = renderBlocks(children, depth + 1);
      const first = parts.shift() ?? '';
      const prefix = `${ordered ? `${index}.` : '-'} `;
      const lines = [`${prefix}${first.replace(/^ +/, '')}`, ...parts.map((p) => `  ${p}`)];
      items.push(lines.join('\n'));
      i = end >= 0 ? end + 1 : i + 1;
      continue;
    }
    i++;
  }
  return items.length ? [items.join('\n')] : [];
}

function renderTable(tokens: Token[]): string[] {
  const rows: { cells: string[]; head: boolean }[] = [];
  let inHead = false;
  let current: string[] | null = null;
  for (let i = 0; i < tokens.length;) {
    const node = tokens[i]!;
    if (node.kind === 'open' && node.tag === 'thead') {
      inHead = true;
      i++;
      continue;
    }
    if (node.kind === 'close' && node.tag === 'thead') {
      inHead = false;
      i++;
      continue;
    }
    if (node.kind === 'open' && node.tag === 'tr') {
      current = [];
      i++;
      continue;
    }
    if (node.kind === 'close' && node.tag === 'tr') {
      if (current?.length) rows.push({ cells: current, head: inHead });
      current = null;
      i++;
      continue;
    }
    if (node.kind === 'open' && (node.tag === 'th' || node.tag === 'td')) {
      const end = findClose(tokens, i, node.tag);
      const children = end >= 0 ? tokens.slice(i + 1, end) : tokens.slice(i + 1);
      const cell = inlineTokens(children).trim().replace(/\|/g, '&#124;').replace(/\n/g, ' ');
      current?.push(cell);
      i = end >= 0 ? end + 1 : i + 1;
      continue;
    }
    i++;
  }
  if (!rows.length) return [];
  const first = rows[0]!;
  const width = Math.max(1, ...rows.map((r) => r.cells.length));
  const pad = (cells: string[]) => `| ${Array.from({ length: width }, (_, k) => cells[k] ?? '').join(' | ')} |`;
  const body = rows.slice(first.head ? 1 : 0);
  return [[
    pad(first.cells),
    `|${Array.from({ length: width }, () => '---').join('|')}|`,
    ...body.map((r) => pad(r.cells)),
  ].join('\n')];
}

function renderCode(tokens: Token[], attrs: Record<string, string>): string[] {
  let code = '';
  for (const t of tokens) if (t.kind === 'text') code += t.value;
  const cls = attrs.class ?? '';
  const lang = /language-([\w+-]+)/.exec(cls)?.[1] ?? '';
  return [`\`\`\`${lang}\n${decodeHtmlEntities(code).replace(/\n$/, '')}\n\`\`\``];
}

function renderBlock(tag: string, attrs: Record<string, string>, children: Token[], depth: number): string[] {
  const heading = /^h([1-6])$/.exec(tag);
  if (heading) return [`${'#'.repeat(Number(heading[1]))} ${inlineTokens(children).trim()}`];
  if (tag === 'ul' || tag === 'ol') return renderList(children, tag === 'ol', depth);
  if (tag === 'li') return renderList([{ kind: 'open', tag: 'li', attrs: {}, selfClosing: false, value: '' }, ...children], false, depth);
  if (tag === 'blockquote') {
    return renderBlocks(children, depth).map((block) => block.split('\n').map((line) => `> ${line}`).join('\n'));
  }
  if (tag === 'pre') return renderCode(children, children.find((t) => t.tag === 'code')?.attrs ?? attrs);
  if (tag === 'table') return renderTable(children);
  if (tag === 'hr') return ['---'];
  if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article' || tag === 'figure' || tag === 'figcaption') {
    // TipTap wraps video atoms in a non-editable div; unwrap it instead of losing the player.
    const embeds = children.filter((t) => t.kind === 'open' && (t.tag === 'iframe' || t.tag === 'video'));
    if (embeds.length) return embeds.map((e) => serializeEmbed(e)).filter(Boolean);
    const plain = inlineTokens(children).trim();
    return plain ? [plain] : renderBlocks(children, depth);
  }
  return renderBlocks(children, depth);
}

function renderBlocks(tokens: Token[], depth = 0): string[] {
  const out: string[] = [];
  let paragraph: Token[] = [];
  const flush = () => {
    const text = inlineTokens(paragraph).trim();
    if (text) out.push(text);
    paragraph = [];
  };

  for (let i = 0; i < tokens.length;) {
    const node = tokens[i]!;
    if (node.kind === 'text') {
      if (node.value.trim()) paragraph.push(node);
      else flush();
      i++;
      continue;
    }
    if (node.kind === 'close') {
      i++;
      continue;
    }
    if (node.tag === 'iframe' || node.tag === 'video') {
      flush();
      const embed = serializeEmbed(node);
      if (embed) out.push(embed);
      i++;
      continue;
    }
    if (BLOCK_TAGS.has(node.tag)) {
      flush();
      const end = findClose(tokens, i, node.tag);
      const children = end >= 0 ? tokens.slice(i + 1, end) : tokens.slice(i + 1);
      out.push(...renderBlock(node.tag, node.attrs, children, depth));
      i = end >= 0 ? end + 1 : i + 1;
      continue;
    }
    paragraph.push(node);
    i++;
  }
  flush();
  return out;
}

/** HTML -> Markdown. Every inline and block node used by the composer is preserved. */
export function htmlToMarkdown(html: string): string {
  if (!html) return '';
  return renderBlocks(tokenize(html)).join('\n\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** HTML attribute escaping for Markdown-derived markup. */
export function escapeMarkdownAttr(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Escape the backslash sequences used by image alt / link destination syntax. */
export function unescapeMarkdownAlt(s: string): string {
  return s.replace(/\\([\[\]\\])/g, '$1');
}
