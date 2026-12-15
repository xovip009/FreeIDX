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
 *
 * B4 缓存分桶：导航 HTML 与静态资源分桶管理，互不踩踏。
 *  - 导航 HTML（network-first）用带版本的 `VERSION` 桶，随发版整体淘汰，
 *    避免发版后旧 SPA 壳（引用已不存在的 hash chunk）长期滞留；
 *  - 静态资源（SW stale-while-revalidate）用**固定名** `STATIC_CACHE` 桶跨版本保留：
 *    发版前已打开的页面拉旧 hash chunk 时仍命中缓存，不因新 SW 安装被清掉；
 *    非 hash 的字体/图标靠 SWR 后台回源刷新，固定桶也不会让它们永久陈旧。
 *    桶内条目设上限（STATIC_MAX），超出淘汰最旧，防止跨版本无限增长。
 *
 * UI 自检守望：页面每 2s 通过 postMessage 送心跳（含最后步骤面包屑与构建指纹）。
 * 本线程独立于页面主线程，即使页面被同步长任务占满仍能定时检查并向 /api/diag 上报。
 */
const VERSION = 'freeidx-v2.9.66';
const STATIC_CACHE = 'freeidx-static';
const STATIC_MAX = 120;
const SHELL = ['/', '/manifest.webmanifest'];
// B1 离线兜底页：放 /theme-light/ 下由 assets 层直接应答（根路径会被 Worker SPA 路由接走）；
// 用无扩展名路径——Cloudflare Assets 会把 *.html 307 到去扩展名路径，直接用它避免多一次重定向。
// 与导航桶同版本预缓存，断网且目标未被缓存时展示明确提示（而非静默跳首页）
const OFFLINE_URL = '/theme-light/offline';
const STATIC_PREFIX = ['/assets/', '/fonts/', '/emoicon/', '/avatars/', '/theme-light/'];

/** 静态桶条目数封顶：从最旧开始淘汰，保留最近 STATIC_MAX 个资源 */
function trimStaticCache(cache) {
  cache.keys().then((keys) => {
    if (keys.length <= STATIC_MAX) return;
    Promise.all(keys.slice(0, keys.length - STATIC_MAX).map((k) => cache.delete(k))).catch(() => {});
  }).catch(() => {});
}

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches
      .open(VERSION)
      .then(async (c) => {
        // addAll 任一失败回退：SHELL 都是存在资源，兜底防单点失败
        await c.addAll(SHELL).catch(() => {});
        // B1：离线兜底页单独 add（失败不影响 SHELL 预缓存），离线时用于明确提示
        await c.add(OFFLINE_URL).catch(() => {});
      })
      // B4：预建静态桶，避免首屏 cache-first 首次遍历时与导航桶争用同名缓存
      .then(() => caches.open(STATIC_CACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches
      .keys()
      // B4：只淘汰「非当前版本、非固定静态桶」的缓存；静态桶跨版本保留给旧页面取 hash chunk
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION && k !== STATIC_CACHE).map((k) => caches.delete(k))))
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
        // B1：离线优先级——命中该页缓存 → 离线兜底页 → 首页（最坏兜底，兼容旧缓存无 offline 页的情况）
        .catch(async () =>
          (await caches.match(req)) ||
          (await caches.match(OFFLINE_URL)) ||
          (await caches.match('/')),
        ),
    );
    return;
  }

  // 静态资源：stale-while-revalidate（B4）——命中缓存立即返回，后台顺带回源刷新桶。
  // 带 hash 的资源内容不变，回源命中浏览器 HTTP 缓存几乎零成本；非 hash 的字体/图标则借后台刷新
  // 在新版本首次访问时更新，且不会阻塞当帧渲染。
  if (STATIC_PREFIX.some((p) => url.pathname.startsWith(p))) {
    e.respondWith(
      caches.match(req).then((hit) => {
        const revalidate = fetch(req)
          .then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(STATIC_CACHE)
                .then((c) => c.put(req, copy).then(() => trimStaticCache(c)))
                .catch(() => {});
            }
            return res;
          })
          .catch(() => undefined);
        // 命中旧缓存：先返回，后台刷新；未命中：等回源结果（旧行为不变）
        return hit || revalidate.then((res) => res || Response.error());
      }),
    );
  }
});

/* ---------------- UI 自检心跳守望 ---------------- */
const WD_TICK_MS = 4000;
const WD_TIMEOUT_MS = 9000;
const WD_FORGET_MS = 60000;
const wdClients = new Map();

/**
 * 合并两段面包屑：心跳带 sessionStorage 全量，WD_MARK 带实时增量（卡死在心跳间隙时的最后一步）。
 * 按 t+s 去重后保留最近 40 条，避免重复刷屏。
 */
function mergeBc(oldBc, newBc) {
  const seen = new Set();
  const out = [];
  for (const c of [...(Array.isArray(oldBc) ? oldBc : []), ...(Array.isArray(newBc) ? newBc : [])]) {
    if (!c || typeof c.s !== 'string') continue;
    const k = `${c.t}:${c.s}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(c);
  }
  out.sort((a, b) => (a.t || 0) - (b.t || 0));
  return out.slice(-40);
}

self.addEventListener('message', (e) => {
  const d = e.data;
  if (!d) return;
  const id = (e.source && e.source.id) || 'unknown';
  if (d.type === 'WD_HEARTBEAT') {
    // 收到心跳即证明主线程活着，重置「已上报」标记；后台标签页只更新状态不参与判定
    const prev = wdClients.get(id);
    wdClients.set(id, {
      ...d,
      build: d.build || (prev && prev.build),
      chunk: d.chunk || (prev && prev.chunk),
      bc: mergeBc(prev && prev.bc, d.bc),
      last: Date.now(),
      visible: d.visibility !== 'hidden',
      reported: false,
    });
    return;
  }
  if (d.type === 'WD_MARK') {
    // 实时增量：不刷新 last（只有心跳才算「活着」），仅累积步骤与版本指纹。
    // 卡死在两次心跳之间时，SW 手里已有最后一步；下次 wdTick 超时上报即可带出。
    const prev = wdClients.get(id) || {};
    wdClients.set(id, {
      ...prev,
      vid: d.vid || prev.vid,
      csrf: d.csrf || prev.csrf,
      path: d.path || prev.path,
      build: d.build || prev.build,
      chunk: d.chunk || prev.chunk,
      last: prev.last || Date.now(),
      visible: prev.visible !== false && d.visibility !== 'hidden',
      reported: !!prev.reported,
      bc: mergeBc(prev.bc, [{ t: d.t, s: d.step }]),
    });
  }
});

function wdTick() {
  const now = Date.now();
  for (const [id, s] of wdClients) {
    if (now - s.last > WD_FORGET_MS) {
      wdClients.delete(id);
      continue;
    }
    if (!s.visible || s.reported || now - s.last <= WD_TIMEOUT_MS) continue;
    s.reported = true;
    const detail = JSON.stringify({ path: s.path, build: s.build, chunk: s.chunk, bc: s.bc, client: id });
    fetch('/api/diag', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-CSRF-Token': String(s.csrf || '') },
      body: JSON.stringify({ vid: s.vid, kind: 'ui_freeze', durationMs: now - s.last, detail }),
      keepalive: true,
      cache: 'no-store',
    }).catch(() => {});
  }
}

setInterval(wdTick, WD_TICK_MS);
