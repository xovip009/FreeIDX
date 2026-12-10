/**
 * 静态资产版本化（B3）：/theme-light/* 在 _headers 中是 immutable（1 年），
 * 换图后老访客/CDN 不会重取。这里给站内主题资源加 `?v=<构建标识>`，
 * 与 avatarUrl() 的 `?v=` 同口径：新构建是新缓存键，旧副本自然淘汰。
 *
 * 注意：v 不能取「当前版本号」——最近 Tag 可能长期停在 v2.2.0（而 package.json 已是 2.9.21），
 * 后台换图后版本号不变，immutable 会让老访客/CDN 一年不回源。改用构建期注入的提交标识，
 * 它每次部署都会变（vite.config.ts 的 define：__COMMIT_SHA__ / __BUILD_NUM__）。
 * 外链/其它路径原样返回，避免误改第三方 URL。
 */
declare const __APP_VERSION__: string;
declare const __COMMIT_SHA__: string;
declare const __BUILD_NUM__: number | null;

/** 主题资源缓存键：优先本次提交 sha，其次构建号，无 git 元数据才退回版本号 */
const BUILD_CACHE_KEY = __COMMIT_SHA__ || (__BUILD_NUM__ != null ? String(__BUILD_NUM__) : __APP_VERSION__);

const THEME_PREFIX = '/theme-light/';

/** 给主题静态资源附加构建标识查询参数；非主题路径返回原样 */
export function themedAsset(path: string): string {
  if (!path.startsWith(THEME_PREFIX)) return path;
  const sep = path.includes('?') ? '&' : '?';
  return `${path}${sep}v=${encodeURIComponent(BUILD_CACHE_KEY)}`;
}

/** background-image CSS 值：`url('/theme-light/x.webp')` 形式，供内联 style 使用 */
export function themedBg(path: string): string {
  return `url("${themedAsset(path)}")`;
}
