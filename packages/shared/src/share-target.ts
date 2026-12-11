/**
 * PWA Web Share Target：把系统分享进来的 { title, text, url } 参数
 * 组装成发帖预填草稿（标题 + 安全正文 HTML）。
 *
 * 设计要点：
 *  - 纯函数、零 DOM/零 i18n 依赖，测试落在 api 侧（web 无测试框架）。
 *  - 正文按纯文本转义后包 <p>，绝不信任分享方注入的 HTML；URL 仅放行 http/https，
 *    防止 javascript: 伪协议进入富文本编辑器。
 *  - 长度设上限（标题 200 / 正文 5000 / URL 2000），避免超长 query 撑爆编辑器与草稿存储。
 */

const MAX_TITLE = 200;
const MAX_TEXT = 5000;
const MAX_URL = 2000;

function escHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeHttpUrl(raw: string): string | null {
  const value = raw.trim().slice(0, MAX_URL);
  if (!value) return null;
  try {
    const u = new URL(value);
    return u.protocol === 'http:' || u.protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

export interface SharedComposeDraft {
  title: string;
  html: string;
}

/**
 * 由分享参数生成预填草稿；无任何有效内容时返回 null（调用方回退到普通草稿恢复）。
 * text 内的换行按 <br> 呈现（转义后替换），URL 作为可点击链接附在正文末尾。
 */
export function sharedComposeDraft(title: string | null, text: string | null, url: string | null): SharedComposeDraft | null {
  const safeTitle = (title ?? '').trim().slice(0, MAX_TITLE);
  const body = (text ?? '').trim().slice(0, MAX_TEXT);
  const link = safeHttpUrl(url ?? '');
  if (!safeTitle && !body && !link) return null;

  const parts: string[] = [];
  if (body) parts.push(`<p>${escHtml(body).replace(/\r?\n/g, '<br>')}</p>`);
  if (link) parts.push(`<p><a href="${escHtml(link)}" target="_blank" rel="noopener noreferrer">${escHtml(link)}</a></p>`);

  return { title: safeTitle, html: parts.join('') };
}
