/**
 * A1 PWA Service Worker（渐进增强，离线兜底）。
 *
 * 策略（与 Cloudflare Worker 边缘缓存分层，SW 只做浏览器侧离线兜底）：
 *  - 导航（/、/forum/xx、/thread/xx 等 SPA 深链）：network-first，失败回缓存最近一次 HTML
 *    （离线时打开已访问过的页面）；在线时把成功 HTML 写入缓存。
 *  - 静态资源（/assets、/fonts、/emoicon、/avatars、/theme-light，均带 immutable/长缓存）：
 *    cache-first，未命中再回源；这些路径内容带 hash 或版本化，安全长缓存。
 *  - /api/*：network-only（不缓存，避免展示陈旧数据；离线时自然失败）。
 *  - /sw.js、/manifest.webmanifest：不写入缓存（sw.js 要能及时更新，见 _headers no-cache）。
 *  - 外域请求不拦截（帖子可能嵌外链图/视频，交给浏览器默认行为）。
 *
 * 版本：改动本文件须同步改 VERSION（activate 清旧缓存）；_headers 已对 /sw.js 设 no-cache。
 */
const VERSION = 'freeidx-v1';
const SHELL = ['/', '/manifest.webmanifest'];
const STATIC_PREFIX = ['/assets/', '/fonts/', '/emoicon/', '/avatars/', '/theme-light/'];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(VERSION)
      .then((c) => c.addAll(SHELL).catch(() => {})) // addAll 任一失败回退：SHELL 都是存在资源，兜底防单点失败
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // 外域（图片/视频/支付网关）不拦截
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) return; // 数据接口不缓存
  if (url.pathname === '/sw.js' || url.pathname === '/manifest.webmanifest') return; // 自身可更新

  // SPA 导航：network-first，离线回缓存
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(req).then((hit) => hit || caches.match('/'))),
    );
    return;
  }

  // 静态资源：cache-first（未命中才回源并写入）
  if (STATIC_PREFIX.some((p) => url.pathname.startsWith(p))) {
    e.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(VERSION).then((c) => c.put(req, copy)).catch(() => {});
            }
            return res;
          }),
      ),
    );
  }
});
