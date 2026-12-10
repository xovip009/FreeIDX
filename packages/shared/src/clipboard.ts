/**
 * 剪贴板图片解析（DOM-free）：网页/聊天工具复制的图片常同时带 text/html 与图片文件。
 * textarea 只接受 text/plain，因此源码模式需要从 HTML 里兜底提取 <img src>。
 * 外链地址写库时由服务端统一转存到 R2，这里只做协议白名单过滤。
 */

export interface ClipboardEntry {
  name?: string;
  type?: string;
  size?: number;
}

export interface ClipboardItemLike {
  kind?: string;
  type?: string;
  getAsFile?: () => ClipboardEntry | null;
}

export interface DataTransferLike {
  types?: ArrayLike<string> | readonly string[];
  files?: ArrayLike<ClipboardEntry>;
  items?: ArrayLike<ClipboardItemLike>;
  getData?: (type: string) => string;
}

/**
 * 剪贴板/拖拽里的图片文件。富文本模式默认跳过带 text/html 的网页内容（保留混排文字）；
 * 源码模式传 includeHtmlImages=true，因为 textarea 无法解析 HTML 里的图片。
 * 用 Array.from 兼容旧环境的 DOMStringList（没有 includes 方法）。
 */
export function imageFilesFrom<T extends ClipboardEntry>(
  dt: DataTransferLike | null | undefined,
  includeHtmlImages = false,
): T[] {
  if (!dt) return [];
  const types = Array.from(dt.types ?? []);
  if (!includeHtmlImages && types.includes('text/html')) return [];
  const out: T[] = [];
  const push = (f: ClipboardEntry | null | undefined) => {
    if (!f || !/^image\//i.test(String(f.type ?? ''))) return;
    if (out.some((x) => x.name === f.name && x.size === f.size)) return;
    out.push(f as T);
  };
  for (const f of Array.from(dt.files ?? [])) push(f);
  if (!out.length) {
    for (const it of Array.from(dt.items ?? [])) {
      if (it.kind === 'file') push(it.getAsFile?.() ?? null);
    }
  }
  return out;
}

const ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  quot: '"',
  apos: "'",
  lt: '<',
  gt: '>',
  nbsp: ' ',
};

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (_m, code: string) => {
    const key = code.toLowerCase();
    if (key in ENTITIES) return ENTITIES[key]!;
    if (key.startsWith('#x')) {
      const n = Number.parseInt(key.slice(2), 16);
      return Number.isFinite(n) ? String.fromCodePoint(n) : '';
    }
    if (key.startsWith('#')) {
      const n = Number.parseInt(key.slice(1), 10);
      return Number.isFinite(n) ? String.fromCodePoint(n) : '';
    }
    return _m;
  });
}

/** 剪贴板 HTML 中的图片地址，按出现顺序去重；非 http(s)/站内绝对路径一律丢弃。 */
export function htmlImageUrls(html: string | null | undefined): string[] {
  if (!html) return [];
  const out: string[] = [];
  const re = /<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const raw = decodeEntities(m[1] ?? m[2] ?? m[3] ?? '').trim();
    if (!raw || /^(?:javascript|data|blob):/i.test(raw)) continue;
    const url = raw.startsWith('//') ? `https:${raw}` : raw;
    if (!/^https?:\/\//i.test(url) && !url.startsWith('/')) continue;
    if (!out.includes(url)) out.push(url);
  }
  return out;
}
