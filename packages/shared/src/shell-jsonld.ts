/**
 * 壳页（SPA shell）WebSite JSON-LD 纯函数（B1 站点搜索框）。
 *
 * 背景：壳页服务任意深链，故意不写 canonical/url（避免搜索引擎把深链收敛到首页）；
 * 爬虫侧预渲染页有 canonical，用绝对 search target（见 seo.ts headContribution）。
 * 因此壳页的 SearchAction target 用**相对 URL** `/search?q={search_term_string}`，
 * 由搜索引擎按页面实际 host 解析——既补 sitelinks 搜索框，又不违反"不写死域名"约束。
 *
 * 纯函数、零依赖：同一输入必得同一对象，便于单测锁死结构。
 */

export interface ShellSiteInfo {
  title: string;
  description?: string;
}

/** 构造壳页 WebSite JSON-LD；无站点信息时返回 null（不注入） */
export function shellWebsiteJsonLd(site: ShellSiteInfo | null | undefined): Record<string, unknown> | null {
  if (!site || !site.title) return null;
  return {
    '@context': 'https://schema.org',
    '@type': 'WebSite',
    name: site.title,
    ...(site.description ? { description: site.description } : {}),
    potentialAction: {
      '@type': 'SearchAction',
      target: '/search?q={search_term_string}',
      'query-input': 'required name=search_term_string',
    },
  };
}
