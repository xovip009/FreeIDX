/**
 * B6 关键 CSS 提权：给 HTML 里所有 <link rel="stylesheet"> 补 fetchpriority="high"。
 *
 * 纯字符串处理、构建期调用，便于单测回归。设计约束：
 *  - 幂等：已有 fetchpriority 属性的 link 原样保留，重复执行不再叠加；
 *  - 无损：只加一个属性，不动 href / crossorigin / 骨架屏内联 <style>，不引入 CSS 异步加载
 *    （异步会 FOUC 破坏排版与编辑器铁律）；
 *  - 保守：仅匹配双引号的 rel="stylesheet"，避免误伤 rel=preload 等其他 link。
 */
export function withStylesheetPriority(html: string): string {
  return html.replace(/<link rel="stylesheet"([^>]*)>/g, (full, attrs: string) =>
    /\bfetchpriority\s*=/.test(attrs) ? full : `<link rel="stylesheet" fetchpriority="high"${attrs}>`,
  );
}
