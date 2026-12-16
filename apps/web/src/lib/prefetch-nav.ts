/**
 * 「列表 → 用户主页 / 合集详情」的意图预取（性能项 C2）。
 *
 * 复用 prefetch-thread.ts 的边界口径，但只处理 queryKey 稳定的两类链接：
 *  - /user/:uid         → queryKey ['user', uid]（uid 数字），与 UserPage 的 profile 查询一致；
 *  - /collections/:slug  → queryKey ['collection', slug, 1]，与 CollectionPage 一致。
 * 版块列表（/forum/:fid）的 queryKey 含 digest/orderby/tag/lang 等多个维度，悬停时无法确定
 * 页面最终用哪组参数，预取大概率落空反而浪费额度，故不纳入。
 *
 * 边界与帖子预取一致：120ms 停留才算意图、游客上限 12 / 登录 3、弱网与触摸跳过、
 * 预取过的目标不重复、失败从缓存摘除（避免点进去先闪错误态）。
 */
import { apiGet } from './api';
import { queryClient } from './query-client';
import { useAuth } from '../store/auth';
import { observeTick } from './ui-watchdog';

const HOVER_DELAY_MS = 120;
const MAX_GUEST = 12;
const MAX_MEMBER = 3;

function limitOf(): number {
  const s = useAuth.getState();
  if (!s.loaded) return MAX_MEMBER;
  return s.me ? MAX_MEMBER : MAX_GUEST;
}

interface Target {
  kind: 'user' | 'collection';
  key: string;
  /** 与页面 useQuery 完全一致的 queryKey */
  queryKey: readonly unknown[];
  path: string;
}

function parseUser(href: string | null | undefined): Target | null {
  const m = /^\/user\/(\d+)\/?(?:[?#].*)?$/.exec(String(href ?? '').trim());
  if (!m) return null;
  const uid = Number(m[1]);
  if (!Number.isSafeInteger(uid) || uid <= 0) return null;
  return { kind: 'user', key: String(uid), queryKey: ['user', uid], path: `/api/users/${uid}` };
}

function parseCollection(href: string | null | undefined): Target | null {
  const m = /^\/collections\/([^/]+)\/?(?:[?#].*)?$/.exec(String(href ?? '').trim());
  if (!m) return null;
  /* href 来自 DOM 属性，可能是畸形百分号串（如 /collections/%ZZ）；
     decodeURIComponent 会抛 URIError，而本函数在全局 pointerover 监听里调用，
     不能让一个坏链接打断整页的悬停预取。 */
  let slug: string;
  try {
    slug = decodeURIComponent(m[1]!);
  } catch {
    return null;
  }
  if (!slug) return null;
  return {
    kind: 'collection',
    key: slug,
    queryKey: ['collection', slug, 1],
    path: `/api/collections/${encodeURIComponent(slug)}?page=1`,
  };
}

function targetOf(node: EventTarget | null): Target | null {
  const el = node as Element | null;
  if (!el || typeof el.closest !== 'function') return null;
  const a = el.closest('a') as HTMLAnchorElement | null;
  if (!a) return null;
  return parseUser(a.getAttribute('href')) ?? parseCollection(a.getAttribute('href'));
}

function allowPrefetch(): boolean {
  if (typeof navigator === 'undefined') return false;
  const conn = (navigator as Navigator & { connection?: { saveData?: boolean; effectiveType?: string } }).connection;
  if (conn?.saveData) return false;
  if (conn?.effectiveType && /^(slow-2g|2g|3g)$/.test(conn.effectiveType)) return false;
  return true;
}

let timer: ReturnType<typeof setTimeout> | null = null;
let pending: Target | null = null;
let started = 0;
const attempted = new Set<string>();
const idOf = (t: Target) => `${t.kind}:${t.key}`;

function clearPending(): void {
  if (timer !== null) {
    clearTimeout(timer);
    timer = null;
  }
  pending = null;
}

function prefetch(t: Target): void {
  const id = idOf(t);
  if (attempted.has(id) || started >= limitOf()) return;
  if (queryClient.getQueryState(t.queryKey)?.status === 'success') return;
  if (!allowPrefetch()) return;
  attempted.add(id);
  started += 1;
  void queryClient
    .prefetchQuery({ queryKey: t.queryKey, queryFn: () => apiGet(t.path), staleTime: 30_000, retry: false })
    .then(() => {
      if (queryClient.getQueryState(t.queryKey)?.status !== 'error') return;
      queryClient.removeQueries({ queryKey: t.queryKey, exact: true });
    });
}

function schedule(t: Target): void {
  if (pending && idOf(pending) === idOf(t)) return;
  clearPending();
  pending = t;
  timer = setTimeout(() => {
    timer = null;
    pending = null;
    prefetch(t);
  }, HOVER_DELAY_MS);
}

function onPointerOver(e: PointerEvent): void {
  observeTick('prefetch-nav:hover', 40);
  if (e.pointerType === 'touch') return;
  const t = targetOf(e.target);
  if (t) schedule(t);
}

function onPointerOut(e: PointerEvent): void {
  const el = e.target as Element | null;
  if (!el || typeof el.closest !== 'function') return;
  const a = el.closest('a') as HTMLAnchorElement | null;
  if (!a) return;
  const to = e.relatedTarget as Node | null;
  if (to && typeof a.contains === 'function' && a.contains(to)) return;
  const t = targetOf(a);
  if (t && pending && idOf(pending) === idOf(t)) clearPending();
}

function onFocusIn(e: FocusEvent): void {
  const t = targetOf(e.target);
  if (t) prefetch(t);
}

/** 安装导航意图预取（main.tsx 求值期调用一次，后台跳过）。 */
export function installNavPrefetch(): void {
  if (typeof window === 'undefined') return;
  if (/^\/admin(\/|$)/.test(window.location.pathname)) return;
  window.addEventListener('pointerover', onPointerOver, { passive: true });
  window.addEventListener('pointerout', onPointerOut, { passive: true });
  window.addEventListener('focusin', onFocusIn, { passive: true });
}
