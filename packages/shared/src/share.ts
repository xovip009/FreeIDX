/**
 * A1 原生分享：纯函数层（与 Web 组件共用，便于 API 侧单测回归）。
 *
 * 职责边界：
 *  - 构造并规范化 Web Share API 的 payload（标题 / 文本 / URL）；
 *  - 依据运行时能力（canShare / canCopy）判定分享策略与结果文案 key。
 * 真正调用 navigator.share / navigator.clipboard 的副作用留在 Web 组件，本文件零 DOM 依赖。
 *
 * 口径：
 *  - URL 必须是绝对地址（Web Share 的 url 不接受相对路径）：由调用方传 location.href，
 *    这里只做去 hash、校验协议，非法则置空（share() 的 url 可省略，退化为只分享标题+文本）。
 *  - title 优先主题标题，空则回落站点名；text 由调用方拼好（含站点名/定位语）。
 */

export interface SharePayload {
  title: string;
  text: string;
  /** 绝对 URL（http/https）；非法或空则省略，仅分享文本 */
  url?: string;
}

export interface ShareCapabilities {
  /** typeof navigator.share === 'function' */
  canShare: boolean;
  /** navigator.clipboard?.writeText 可用（安全上下文） */
  canCopy: boolean;
}

export type ShareOutcome =
  /** 走原生分享面板成功 */
  | 'shared'
  /** 原生面板被用户取消（不提示失败） */
  | 'cancelled'
  /** 降级复制链接成功 */
  | 'copied'
  /** 无任何可用能力 */
  | 'unsupported';

/** 归一化分享 URL：去 hash、仅保留 http(s) 绝对地址，非法返回 undefined */
export function normalizeShareUrl(input: string | undefined | null): string | undefined {
  if (!input) return undefined;
  try {
    const u = new URL(input);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return undefined;
    u.hash = '';
    return u.toString();
  } catch {
    return undefined;
  }
}

/** 构造分享 payload：title/text 去空白，URL 规范化；标题空则回落 fallbackTitle */
export function buildSharePayload(input: {
  title?: string;
  text?: string;
  url?: string;
  fallbackTitle?: string;
}): SharePayload {
  const title = (input.title ?? '').trim() || (input.fallbackTitle ?? '').trim();
  return {
    title,
    text: (input.text ?? '').trim(),
    ...(normalizeShareUrl(input.url) ? { url: normalizeShareUrl(input.url) } : {}),
  };
}

/**
 * 判定分享策略：有原生分享优先原生；否则能复制就复制；都没有则 unsupported。
 * 注意：原生分享在某些浏览器会抛 AbortError（用户取消），这属于运行时结果，不在这里预判。
 */
export function pickShareStrategy(caps: ShareCapabilities): 'native' | 'copy' | 'unsupported' {
  if (caps.canShare) return 'native';
  if (caps.canCopy) return 'copy';
  return 'unsupported';
}

/** 把分享结果映射到 i18n 结果文案 key（Web 组件据此 t() 出提示） */
export function shareOutcomeKey(outcome: ShareOutcome): string {
  switch (outcome) {
    case 'shared':
      return 'share_done';
    case 'copied':
      return 'share_link_copied';
    case 'cancelled':
      return '';
    case 'unsupported':
      return 'share_unsupported';
  }
}
