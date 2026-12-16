/**
 * UI 自检：面包屑 + 长任务监测 + Service Worker 心跳守望。
 *
 * 背景：用户出现过「发帖页渲染完整、能滚动，但所有按钮和输入框都点不动」的现象。
 * 滚动由合成器线程处理，不依赖 JS；这类症状通常是主线程被同步长任务占满。
 * 主线程被占满时页面自己无法上报，因此心跳守望放在 SW 独立线程：
 *  - 页面每 2s 把「最后做了什么」+ 构建指纹通过 postMessage 交给 SW；
 *  - SW 连续 9s 收不到可见页的心跳，就以 SW 线程身份 POST /api/diag；
 *  - 长任务（>800ms）在结束时由页面直接上报，便于抓到未发展成完全冻结的卡顿。
 *
 * 约束：全部采集/上报 fail-soft，绝不影响页面交互；不采集正文、Cookie 等敏感内容，
 * detail 仅含路由、构建号与步骤标签。
 */
declare const __APP_VERSION__: string;
declare const __COMMIT_SHA__: string;

const BC_KEY = 'freeidx_ui_bc';
const VID_KEY = 'freeidx_telemetry_vid';
const MAX_BREADCRUMBS = 40;
const HEARTBEAT_MS = 2000;

interface Crumb {
  /** timestamp ms */
  t: number;
  /** 步骤标签（不含正文） */
  s: string;
}

let lastMark: { s: string; t: number } | null = null;
let csrfMissing = false;

function readCrumbs(): Crumb[] {
  try {
    const raw = sessionStorage.getItem(BC_KEY);
    if (!raw) return [];
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? (v as Crumb[]).filter((x) => x && typeof x.s === 'string').slice(-MAX_BREADCRUMBS) : [];
  } catch {
    return [];
  }
}

/**
 * 记录一个步骤。同一标签 1 秒内只落一次，避免高频回调把 sessionStorage 写爆。
 * 这是排查时唯一能拿到的「卡住前最后做了什么」，关键路径应主动打点。
 */
export function mark(step: string): void {
  const s = String(step).slice(0, 120);
  const now = Date.now();
  if (lastMark && lastMark.s === s && now - lastMark.t < 1000) return;
  lastMark = { s, t: now };
  const list = readCrumbs();
  list.push({ t: now, s });
  if (list.length > MAX_BREADCRUMBS) list.splice(0, list.length - MAX_BREADCRUMBS);
  try {
    sessionStorage.setItem(BC_KEY, JSON.stringify(list));
  } catch {
    /* 隐私模式/禁用存储时退化为仅内存，不影响页面 */
  }
  /* 实时推 SW：卡死在心跳间隙时也能保住最后一步；独立于 sessionStorage 写入成败 */
  pushMark(s, now);
}

/**
 * 全局观察器/事件订阅专用打点：按标签独立计窗，只有「异常高频」才落面包屑。
 *
 * 与 mark() 的区别：mark() 用全局 lastMark 做 1s 节流，多个不同标签交替触发会互相绕过；
 * 这里每个标签有独立 2s 窗口与计数器，正常浏览（滚动、hover）零噪音，
 * 只有窗口内触发达阈值才落一条 `obs:{label}:x{N}`，之后每翻 4 倍再落一条（x6/x24/x96）。
 * 目的：扩展注入 DOM 引发的全局观察器风暴能精确定位到具体组件，
 * 而打点本身不做 DOM 操作、不 setState、不触发 React 渲染，绝不当新的风暴源。
 */
const TICK_WINDOW_MS = 2000;
const TICK_THRESHOLD = 6;
const tickStats = new Map<string, { win: number; n: number; logged: number }>();

export function observeTick(label: string, threshold = TICK_THRESHOLD): void {
  const now = Date.now();
  const win = Math.floor(now / TICK_WINDOW_MS);
  const key = String(label).slice(0, 48);
  let st = tickStats.get(key);
  if (!st || st.win !== win) {
    st = { win, n: 0, logged: 0 };
    tickStats.set(key, st);
  }
  st.n += 1;
  if (st.n < threshold) return;
  // 首次达阈值 + 之后每翻 4 倍落一条：单窗口 ≤ ~3 条，不挤掉关键步骤面包屑
  if (st.n === threshold || st.n >= st.logged * 4) {
    st.logged = st.n;
    mark(`obs:${key}:x${st.n}`);
  }
  // Map 标签数量有限（编译期常量），仅作保险防止极端情况下的无界增长
  if (tickStats.size > 64) {
    for (const [k, v] of tickStats) if (v.win < win - 1) tickStats.delete(k);
  }
}

function visitorId(): string {
  try {
    return localStorage.getItem(VID_KEY) || 'anon';
  } catch {
    return 'anon';
  }
}

function csrfToken(): string {
  try {
    const m = /(?:^|;\s*)csrf=([^;]+)/.exec(document.cookie);
    return m?.[1] ? decodeURIComponent(m[1]) : '';
  } catch {
    return '';
  }
}

function buildId(): string {
  try {
    return __COMMIT_SHA__ || __APP_VERSION__ || '';
  } catch {
    return '';
  }
}

/** 当前实际加载的入口 chunk 名（用于确认用户是否拿到新版；旧 SW 缓存会停留旧 chunk） */
function chunkId(): string {
  try {
    const entry = performance
      .getEntriesByType('resource')
      .find((e) => /\/assets\/index-[A-Za-z0-9_-]+\.js(?:[?#]|$)/.test(e.name));
    return entry ? /\/assets\/([^?#]+\.js)/.exec(entry.name)?.[1] ?? '' : '';
  } catch {
    return '';
  }
}

/**
 * 把步骤实时推给 SW（不等待 2s 心跳）：主线程一旦卡死，最后一步仍留在 SW 独立线程里，
 * 超时上报时即可带出。SW 未接管（首访）时静默降级为纯 sessionStorage + 心跳。
 */
function pushMark(step: string, t: number): void {
  try {
    const sw = navigator.serviceWorker?.controller;
    if (!sw) return;
    sw.postMessage({
      type: 'WD_MARK',
      step,
      t,
      build: buildId(),
      chunk: chunkId(),
      path: location.pathname,
      csrf: csrfToken(),
      vid: visitorId(),
      visibility: document.visibilityState,
    });
  } catch {
    /* SW 通道不可用时静默降级为无实时打点 */
  }
}

/** 上报单条诊断；keepalive 使页面在卸载瞬间也能发出去 */
export function reportDiag(kind: 'ui_freeze' | 'long_task' | 'stale_asset' | 'composer_rebuild', durationMs: number, detail: Record<string, unknown>): void {
  try {
    const body = JSON.stringify({ vid: visitorId(), kind, durationMs, detail: JSON.stringify(detail) });
    void fetch('/api/diag', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'X-CSRF-Token': csrfToken() },
      body,
      keepalive: true,
      cache: 'no-store',
    }).catch(() => undefined);
  } catch {
    /* 诊断通道失败绝不影响业务 */
  }
}

/**
 * 陈旧资源检测：用户曾出现「换浏览器即恢复」，最可能是旧浏览器命中了已下线的 JS chunk。
 * 对比页面实际加载的入口 chunk 与服务端当前 SPA 壳引用的入口 chunk；不一致即上报。
 * 不用版本号比较——项目 Git Tag 长期停在 v2.2.0，前端版本常量并不随发版变化。
 */
async function checkStaleAsset(): Promise<void> {
  try {
    const loaded = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .find((u) => /\/assets\/index-[A-Za-z0-9_-]+\.js(?:\?|$)/.test(u));
    if (!loaded) return;
    const actual = /\/assets\/([^?]+\.js)/.exec(loaded)?.[1];
    const html = await fetch(location.pathname, { cache: 'no-store' }).then((r) => r.text());
    const expected = /src="\/assets\/(index-[A-Za-z0-9_-]+\.js)"/.exec(html)?.[1];
    if (actual && expected && actual !== expected) {
      mark(`stale_asset:${actual}!=${expected}`);
      reportDiag('stale_asset', 0, { path: location.pathname, actual, expected, build: buildId(), bc: readCrumbs() });
    }
  } catch {
    /* 检测失败不影响页面 */
  }
}

function heartbeat(): void {
  const sw = navigator.serviceWorker?.controller;
  if (!sw) return;
  const csrf = csrfToken();
  if (!csrf) {
    /* GET 会由 CSRF 中间件下发 cookie；首次缺失时补一次，下次心跳带上 */
    if (!csrfMissing) {
      csrfMissing = true;
      void fetch('/api/health', { cache: 'no-store' }).catch(() => undefined);
    }
    return;
  }
  csrfMissing = false;
  try {
    sw.postMessage({
      type: 'WD_HEARTBEAT',
      vid: visitorId(),
      csrf,
      path: location.pathname,
      build: buildId(),
      chunk: chunkId(),
      visibility: document.visibilityState,
      bc: readCrumbs(),
    });
  } catch {
    /* SW 通道不可用时静默降级为无守望 */
  }
}

/** 安装自检；返回卸载函数。重复安装由 module 级 single-flight 保证 */
let installed = false;
export function installUiWatchdog(): () => void {
  if (installed) return () => undefined;
  installed = true;
  /* 首条面包屑即带 chunk 指纹：直接看出用户跑的是哪一版 bundle（旧 SW 缓存会停留旧 chunk） */
  mark(`watchdog:install:${chunkId() || 'unknown'}`);

  const onVisible = () => {
    if (document.visibilityState === 'visible') {
      mark('watchdog:visible');
      heartbeat();
    }
  };
  document.addEventListener('visibilitychange', onVisible);
  const timer = window.setInterval(heartbeat, HEARTBEAT_MS);
  heartbeat();
  void checkStaleAsset();

  const observers: PerformanceObserver[] = [];
  try {
    if (typeof PerformanceObserver !== 'undefined') {
      const po = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const ms = Math.round(entry.duration);
          if (ms < 800) continue;
          mark(`long_task:${ms}ms`);
          /* 3s 以上直接上报，未到完全冻结也能留痕；SW 会按 vid 冷却去重 */
          if (ms >= 3000) reportDiag('long_task', ms, { path: location.pathname, build: buildId(), bc: readCrumbs() });
        }
      });
      po.observe({ entryTypes: ['longtask'] });
      observers.push(po);
    }
  } catch {
    /* 不支持 longtask 的浏览器跳过 */
  }

  return () => {
    window.clearInterval(timer);
    document.removeEventListener('visibilitychange', onVisible);
    observers.forEach((o) => o.disconnect());
    installed = false;
  };
}
