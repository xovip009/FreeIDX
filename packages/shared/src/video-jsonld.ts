/**
 * 视频帖 VideoObject 结构化数据提取（A1）：纯函数、无 DOM。
 *
 * 从写时定稿的正文 HTML（sanitize 后、仅受控标签）里识别内嵌视频：
 *  - <iframe src="平台播放器地址">（B站 / YouTube / Vimeo / 优酷）
 *  - <video src="直链视频文件">（mp4/webm/…）
 *
 * 输出 VideoObject 候选供 seo 插件输出 JSON-LD。刻意保守：
 *  - 只接受 isVideoEmbedSrc / isDirectVideoSrc 白名单命中的 src（与写时定稿同源）；
 *  - embedUrl 仅播放器 iframe，contentUrl 仅直链文件，二者不混填；
 *  - 不虚构 thumbnailUrl / uploadDate / duration 等站内无数据的字段；
 *  - 去重、限量，不改变正文一个字符。
 */
import { isVideoEmbedSrc, isDirectVideoSrc } from './video-embed';

export interface VideoObjectEntry {
  name: string;
  embedUrl?: string;
  contentUrl?: string;
}

/** 实体解码：写时定稿只产生这几种（与 rich-results 同口径） */
function decode(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** 从 iframe/video 标签里取 src 与 title 属性（属性顺序无关，单双引号均可） */
function attrsOf(tag: string): { src: string; title: string } {
  const src = /\bsrc\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag)?.[2] ?? '';
  const title = /\btitle\s*=\s*(["'])([\s\S]*?)\1/i.exec(tag)?.[2] ?? '';
  return { src: decode(src).trim(), title: decode(title).trim() };
}

/**
 * 从正文 HTML 提取 VideoObject 候选。
 * 空值/无合法视频一律返回空数组，不抛错（纯函数、可无损判定）。
 */
export function extractVideoObjects(html: string, fallbackName: string): VideoObjectEntry[] {
  const src = String(html ?? '');
  const out: VideoObjectEntry[] = [];
  const seen = new Set<string>();
  const re = /<(iframe|video)\b([^>]*)>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const tag = m[1]!.toLowerCase();
    const { src: url, title } = attrsOf(m[2] ?? '');
    let entry: VideoObjectEntry | null = null;
    if (tag === 'iframe' && isVideoEmbedSrc(url)) {
      entry = { name: title || fallbackName, embedUrl: url };
    } else if (tag === 'video' && isDirectVideoSrc(url)) {
      entry = { name: title || fallbackName, contentUrl: url };
    }
    if (!entry) continue;
    const key = entry.embedUrl ?? entry.contentUrl!;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(entry);
    if (out.length >= 10) break; // 单帖最多 10 个，避免结构化数据膨胀
  }
  return out;
}
