/**
 * Markdown -> HTML for the composer (shared, DOM-free).
 *
 * Line-oriented state machine: headings / lists / quotes / code / tables are
 * closed before the next block starts, so the output never nests a <pre> or
 * <table> inside a paragraph (the server-side sanitizer is strict about that).
 *
 * Round-trip hardening: image/link destinations may be wrapped in <...> or
 * contain escaped brackets; whitelisted video embeds pass through verbatim so
 * switching editor modes cannot silently delete a player.
 */
import { isDirectVideoSrc, isVideoEmbedSrc } from './video-embed';
import { unescapeMarkdownAlt } from './editor-markdown';

function escHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** escHtml already handled & < >; only quotes remain unsafe inside attributes. */
function attr(s: string): string {
  return s.replace(/"/g, '&quot;');
}

function destination(rawInput: string): string {
  const raw = String(rawInput ?? '');
  // escHtml runs before the inline pass, so angle-bracket destinations reach
  // this function as &lt;...&gt; rather than <...>.
  const inner = raw.startsWith('&lt;') && raw.endsWith('&gt;')
    ? raw.slice(4, -4)
    : raw.startsWith('<') && raw.endsWith('>')
      ? raw.slice(1, -1)
      : raw;
  const url = attr(inner);
  // Entity unescaping must not turn a literal <javascript:...> into a live
  // href/src. Reject executable schemes before they reach TipTap. The server
  // sanitizer is the final gate; this keeps the editor preview safe too.
  if (/^\s*(?:javascript|data|vbscript)\s*:/i.test(url.replace(/&(?:#\d+|#x[0-9a-f]+|\w+);/gi, ''))) return '';
  return url;
}

const IMG_RE = /!\[((?:\\.|[^\]])*)\]\(((?:<[^>]*>|&lt;[^<]*&gt;|(?:[^()\s]|\([^()\s]*\))+))\)/g;
const LINK_RE = /\[((?:\\.|[^\]])+)\]\(((?:<[^>]*>|&lt;[^<]*&gt;|(?:[^()\s]|\([^()\s]*\))+))\)/g;

/**
 * htmlToMarkdown stores literal < > as &lt; &gt; in the source (so a raw `<`
 * cannot be mistaken for a tag by preview renderers). Undo that encoding
 * before escHtml, otherwise a round trip double-escapes it into &amp;lt; and
 * the article renders the entity text instead of the character.
 * &amp; is decoded last so a literal &amp;lt; in the source stays &lt;.
 */
function unescapeSourceEntities(s: string): string {
  return s.replace(/&lt;/gi, '<').replace(/&gt;/gi, '>').replace(/&amp;/gi, '&');
}

/**
 * Raw HTML written directly in source mode (e.g. `<strong>`, `<img>`) must be
 * preserved as markup, not rendered as literal `&lt;strong&gt;` text. This is
 * the exact case that produced articles full of visible entity strings.
 *
 * Only a narrow whitelist mirroring the server sanitizer passes through, and
 * every attribute is filtered: no `on*` handlers, no executable URL schemes,
 * no `style` (the server CSS validator is the only place that can vet it).
 * Everything else is escaped by the normal inline path below.
 */
const RAW_HTML_TAGS = new Set([
  'a', 'b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins', 'mark', 'small', 'sub', 'sup',
  'br', 'hr', 'span', 'div', 'p', 'section', 'article', 'header', 'footer',
  'blockquote', 'pre', 'code', 'ul', 'ol', 'li', 'img',
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'thead', 'tbody', 'tr', 'th', 'td',
]);
const RAW_ATTRS = new Set([
  'href', 'src', 'alt', 'title', 'target', 'rel', 'class', 'id',
  'width', 'height', 'data-image-align',
]);
const RAW_TAG_RE = /<\/?([a-zA-Z][\w-]*)([^>]*)>/g;

/** Block-level tags a user may type verbatim on their own line in source mode. */
const RAW_BLOCK_TAGS = new Set([
  'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'p', 'div', 'section', 'article',
  'blockquote', 'pre', 'ul', 'ol', 'li', 'table', 'hr',
]);

function sanitizeRawTag(tag: string, attrsRaw: string, closing: boolean): string {
  if (closing) return `</${tag}>`;
  const attrs: string[] = [];
  const re = /([:\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(attrsRaw))) {
    const key = m[1]!.toLowerCase();
    const value = m[2] ?? m[3] ?? m[4] ?? '';
    if (!RAW_ATTRS.has(key)) continue; // drops on* / style / srcdoc / srcset ...
    if ((key === 'href' || key === 'src') && destination(value) === '') continue;
    attrs.push(`${key}="${attr(value.replace(/"/g, '&quot;'))}"`);
  }
  return `<${tag}${attrs.length ? ` ${attrs.join(' ')}` : ''}>`;
}

/** Protect whitelisted raw HTML as placeholders so escHtml leaves it intact. */
function protectRawHtml(s: string, spans: string[]): string {
  return s.replace(RAW_TAG_RE, (full, rawTag: string, attrs: string) => {
    const tag = rawTag.toLowerCase();
    if (!RAW_HTML_TAGS.has(tag)) return full;
    const closed = full[1] === '/';
    const id = spans.push(sanitizeRawTag(tag, attrs, closed)) - 1;
    return `\u0000RAW${id}\u0000`;
  });
}

/** Inline formatting. Images/links and raw HTML are expanded before escaping. */
export function inlineMarkdown(s: string): string {
  const codeSpans: string[] = [];
  const rawSpans: string[] = [];
  // Inline code first so a `<tag>` inside backticks stays literal text, not markup.
  const codeProtected = s.replace(/`([^`\n]+)`/g, (_m, code: string) => {
    const id = codeSpans.push(escHtml(code)) - 1;
    return `\u0000CODE${id}\u0000`;
  });
  // Then protect raw HTML: source-mode `&lt;` (literal) must stay escaped,
  // while a genuine `<strong>` becomes markup. Order matters.
  const protectedSource = protectRawHtml(codeProtected, rawSpans);
  let out = escHtml(unescapeSourceEntities(protectedSource));
  out = out.replace(IMG_RE, (_m, alt: string, url: string) =>
    `<img src="${destination(url)}" alt="${attr(unescapeMarkdownAlt(alt))}" loading="lazy" decoding="async" />`);
  out = out.replace(/\*\*\*([^*]+)\*\*\*/g, '<strong><em>$1</em></strong>');
  out = out.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  out = out.replace(/\*([^*]+)\*/g, '<em>$1</em>');
  out = out.replace(LINK_RE, (_m, text: string, url: string) =>
    `<a href="${destination(url)}" target="_blank" rel="noopener noreferrer">${unescapeMarkdownAlt(text)}</a>`);
  // htmlToMarkdown escapes literal Markdown punctuation; unescape it here so
  // switching modes never leaves stray backslashes in the rendered article.
  out = out.replace(/\\([\\`*_{}[\]()#+\-.!>])/g, '$1');
  out = out.replace(/\u0000CODE(\d+)\u0000/g, (_m, id: string) => `<code>${codeSpans[Number(id)] ?? ''}</code>`);
  // Restore protected raw HTML last so no inline regex can rewrite its markup.
  return out.replace(/\u0000RAW(\d+)\u0000/g, (_m, id: string) => rawSpans[Number(id)] ?? '');
}

function tableRow(line: string, tag: 'th' | 'td'): string {
  const cells = line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|')
    .map((c) => `<${tag}>${inlineMarkdown(c.trim())}</${tag}>`);
  return `<tr>${cells.join('')}</tr>`;
}

function isTableSep(line: string): boolean {
  return /^\|[\s:|-]+\|$/.test(line.trim());
}

const EMBED_LINE = /^<(iframe|video)\b[^>]*>([\s\S]*)<\/\1>|^<(iframe|video)\b[^>]*\/?>$/i;

function safeEmbedLine(line: string): boolean {
  const t = line.trim();
  if (!EMBED_LINE.test(t)) return false;
  const src = /src\s*=\s*["']([^"']+)["']/i.exec(t)?.[1] ?? '';
  return isVideoEmbedSrc(src) || isDirectVideoSrc(src);
}

/** Markdown -> well-formed HTML. */
export function markdownToHtml(md: string): string {
  const lines = md.split('\n');
  const out: string[] = [];

  let inCode = false;
  let codeLang = '';
  let codeBuf: string[] = [];
  let paraBuf: string[] = [];
  let listType: 'ul' | 'ol' | null = null;
  let listBuf: string[] = [];
  let quoteBuf: string[] = [];
  let tableBuf: string[] = [];

  const flushPara = () => {
    if (paraBuf.length) {
      out.push(`<p>${paraBuf.map(inlineMarkdown).join('<br/>')}</p>`);
      paraBuf = [];
    }
  };
  const flushList = () => {
    if (listType && listBuf.length) {
      out.push(`<${listType}>${listBuf.map((x) => `<li>${inlineMarkdown(x)}</li>`).join('')}</${listType}>`);
    }
    listType = null;
    listBuf = [];
  };
  const flushQuote = () => {
    if (quoteBuf.length) {
      out.push(`<blockquote>${quoteBuf.map(inlineMarkdown).join('<br/>')}</blockquote>`);
      quoteBuf = [];
    }
  };
  const flushTable = () => {
    if (tableBuf.length) {
      const rows = tableBuf.filter((r) => r.trim().startsWith('|'));
      const sepIdx = rows.findIndex(isTableSep);
      if (sepIdx > 0 && rows.length > sepIdx) {
        const head = tableRow(rows[0] ?? '', 'th');
        const body = rows.slice(sepIdx + 1).filter((r) => r.trim().startsWith('|'))
          .map((r) => tableRow(r, 'td')).join('');
        out.push(`<table><thead>${head}</thead>${body ? `<tbody>${body}</tbody>` : ''}</table>`);
      }
      tableBuf = [];
    }
  };
  const flushAll = () => {
    flushPara();
    flushList();
    flushQuote();
    flushTable();
  };

  for (const raw of lines) {
    const line = raw;
    const t = line.trim();

    if (inCode) {
      if (t.startsWith('```')) {
        inCode = false;
        out.push(`<pre><code${codeLang ? ` class="language-${codeLang}"` : ''}>${escHtml(codeBuf.join('\n'))}</code></pre>`);
        codeBuf = [];
      } else {
        codeBuf.push(line);
      }
      continue;
    }
    if (t.startsWith('```')) {
      flushAll();
      inCode = true;
      codeLang = t.slice(3).trim();
      continue;
    }

    // Whitelisted player markup survives a source-mode round trip verbatim.
    if (safeEmbedLine(t)) {
      flushAll();
      out.push(t);
      continue;
    }

    // A whole line that is a whitelisted block tag (e.g. `<h2>标题</h2>`)
    // must pass through as markup instead of being escaped as literal text.
    const blockTag = /^<\/?([a-zA-Z][\w-]*)\b[^>]*>/.exec(t);
    if (blockTag && RAW_BLOCK_TAGS.has(blockTag[1]!.toLowerCase()) && /<\/?[a-zA-Z][\w-]*\b[^>]*>\s*$/.test(t)) {
      flushAll();
      out.push(inlineMarkdown(t));
      continue;
    }

    if (!t) {
      flushAll();
      continue;
    }

    const h = /^(#{1,6})\s+(.+)$/.exec(t);
    if (h) {
      flushAll();
      const n = h[1]?.length ?? 1;
      out.push(`<h${n}>${inlineMarkdown(h[2] ?? '')}</h${n}>`);
      continue;
    }

    if (t.startsWith('>')) {
      flushPara();
      flushList();
      flushTable();
      quoteBuf.push(t.replace(/^>\s?/, ''));
      continue;
    }

    const ul = /^[-*+]\s+(.+)$/.exec(t);
    const ol = /^\d+[.)]\s+(.+)$/.exec(t);
    if (ul || ol) {
      flushPara();
      flushQuote();
      flushTable();
      const ty: 'ul' | 'ol' = ul ? 'ul' : 'ol';
      if (listType !== ty) {
        flushList();
        listType = ty;
      }
      listBuf.push((ul ?? ol)?.[1] ?? '');
      continue;
    }

    if (t.startsWith('|') && t.endsWith('|')) {
      flushPara();
      flushList();
      flushQuote();
      tableBuf.push(line);
      continue;
    }

    flushList();
    flushQuote();
    flushTable();
    paraBuf.push(t);
  }

  flushAll();
  return out.join('');
}
