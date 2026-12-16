/**
 * 自建访问统计：打点 + 页面最底部居中展示统计条（替代第三方 busuanzi）。
 *
 * 后台「插入代码」插件的 footer_end_htm 里仍保留原 busuanzi_* span + 失效 CDN script：
 *  - 本组件请求自建 /api/stats/hit 后填回这些 span（兼容第三方 id 写法）；
 *  - 把这段原始注入内容整体隐藏，改由 React 渲染的美观统计条展示——用户后台 HTML 无需改。
 *
 * 可配置（light 插件 schema，B1）：visit_stat_show 开关 / visit_stat_show_page 本页组 / visit_stat_order 分组顺序。
 * 深色模式（B3）：所有颜色走主题 token（bg-surface / text-foreground / text-muted / text-brand），自动适配。
 * 时序：InsertCode 走 requestIdleCallback 延迟渲染，用 MutationObserver 兜底。
 */
import { useEffect, useMemo, useState } from 'react';
import { useLocation } from 'react-router';
import { apiGet } from '../lib/api';
import { observeTick } from '../lib/ui-watchdog';
import { Icon } from './icons';
import { useT } from '../lib/i18n';
import { useLight } from '../store/theme';

interface VisitStatsData {
  todayPv: number;
  todayUv: number;
  sitePv: number;
  siteUv: number;
  pagePv: number;
  pageUv: number;
}

const ID_MAP: Record<string, keyof VisitStatsData> = {
  busuanzi_today_pv: 'todayPv',
  busuanzi_today_uv: 'todayUv',
  busuanzi_site_pv: 'sitePv',
  busuanzi_site_uv: 'siteUv',
  busuanzi_page_pv: 'pagePv',
  busuanzi_page_uv: 'pageUv',
  busuanzi_value_site_pv: 'sitePv',
  busuanzi_value_site_uv: 'siteUv',
  busuanzi_value_page_pv: 'pagePv',
  busuanzi_value_page_uv: 'pageUv',
};

const VISITOR_KEY = 'freeidx_visit_vid';

function visitorId(): string {
  try {
    let v = localStorage.getItem(VISITOR_KEY);
    if (!v) {
      const b = new Uint8Array(16);
      crypto.getRandomValues(b);
      v = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
      localStorage.setItem(VISITOR_KEY, v);
    }
    return v;
  } catch {
    return 'anon';
  }
}

function hideLegacyAndFill(data: VisitStatsData, root: ParentNode = document): void {
  for (const [id, key] of Object.entries(ID_MAP)) {
    const el = root.querySelector<HTMLElement>(`#${id}`);
    if (el && !/^\d+$/.test((el.textContent || '').trim())) el.textContent = String(data[key] ?? 0);
  }
  for (const id of Object.keys(ID_MAP)) {
    const el = root.querySelector<HTMLElement>(`#${id}`);
    const host = el?.parentElement;
    if (host && host !== document.body && host.id !== 'visit-stats-root') {
      host.style.display = 'none';
      break;
    }
  }
  document.querySelectorAll<HTMLElement>('[id^="busuanzi_container_"]').forEach((el) => {
    el.style.display = 'none';
  });
}

/** 单个统计项：数字品牌色加粗、标签弱化（token 自动适配明暗主题） */
function StatItem({ label, value }: { label: string; value: number | null }) {
  return (
    <div className="flex min-w-0 flex-col items-center gap-0.5 px-2.5 sm:px-4">
      <span className="text-[11px] leading-none text-muted sm:text-xs">{label}</span>
      <span className="text-[15px] font-semibold leading-tight tabular-nums text-brand sm:text-base">
        {value === null ? '-' : value}
      </span>
    </div>
  );
}

function Divider() {
  return <span aria-hidden="true" className="h-6 w-px shrink-0 bg-line-soft" />;
}

type GroupKey = 'today' | 'site' | 'page';

export function VisitStats() {
  const { pathname } = useLocation();
  const t = useT();
  const light = useLight();
  const [data, setData] = useState<VisitStatsData | null>(null);

  // B1：开关与顺序来自 light 插件配置；插件停用时 LIGHT_OFF 默认开启统计条（保持历史行为）
  const show = light.visitStatShow !== false;
  const showPage = light.visitStatShowPage !== false;
  const groups = useMemo<GroupKey[]>(() => {
    const base: GroupKey[] = light.visitStatOrder === 1 ? ['page', 'site', 'today'] : ['today', 'site', 'page'];
    return showPage ? base : base.filter((g) => g !== 'page');
  }, [light.visitStatOrder, showPage]);

  useEffect(() => {
    if (!show) return;
    let disposed = false;
    let observer: MutationObserver | null = null;
    let poll = 0;
    let latest: VisitStatsData | null = null;
    let retry = 0;

    const apply = (d: VisitStatsData) => {
      if (disposed) return;
      hideLegacyAndFill(d);
      const pending = Object.keys(ID_MAP).some((id) => {
        const el = document.getElementById(id);
        return el && !/^\d+$/.test((el.textContent || '').trim());
      });
      if (!pending && observer) { observer.disconnect(); observer = null; }
    };

    observer = new MutationObserver(() => {
      observeTick('visitstats-mo');
      if (latest) apply(latest);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    const timer = window.setTimeout(async () => {
      try {
        const path = encodeURIComponent(pathname || '/');
        const vid = encodeURIComponent(visitorId());
        const d = await apiGet<VisitStatsData>(`/api/stats/hit?path=${path}&vid=${vid}`);
        if (disposed) return;
        latest = d;
        setData(d);
        apply(d);
        if (!observer && !poll) {
          poll = window.setInterval(() => {
            retry += 1;
            hideLegacyAndFill(d);
            if (retry >= 5) {
              window.clearInterval(poll);
              poll = 0;
            }
          }, 300);
        }
      } catch {
        // 统计失败不影响页面：显示占位符 '-'
      }
    }, 300);

    return () => {
      disposed = true;
      window.clearTimeout(timer);
      if (poll) window.clearInterval(poll);
      observer?.disconnect();
    };
  }, [pathname, show]);

  const v = (k: keyof VisitStatsData) => (data ? data[k] : null);

  const groupNode = (g: GroupKey, withIcon: boolean) => {
    const content = g === 'today'
      ? <><StatItem label={t('stat_today_pv')} value={v('todayPv')} /><StatItem label={t('stat_today_uv')} value={v('todayUv')} /></>
      : g === 'site'
        ? <><StatItem label={t('stat_site_pv')} value={v('sitePv')} /><StatItem label={t('stat_site_uv')} value={v('siteUv')} /></>
        : <><StatItem label={t('stat_page_pv')} value={v('pagePv')} /><StatItem label={t('stat_page_uv')} value={v('pageUv')} /></>;
    return (
      <div key={g} className="flex items-center gap-0.5">
        {withIcon && <Icon name="chart_bar" className="mr-1 size-3.5 shrink-0 text-muted" />}
        {content}
      </div>
    );
  };

  if (!show) return null;
  return (
    <div id="visit-stats-root" className="mx-auto mt-4 w-full max-w-[1280px] px-4 max-lg:pb-16">
      <div className="flex flex-wrap items-center justify-center gap-y-2 rounded-lg border border-line-soft bg-surface/70 py-3 shadow-sm">
        {groups.map((g, i) => (
          <span key={g} className="flex items-center">
            {i > 0 && <Divider />}
            {groupNode(g, i === 0)}
          </span>
        ))}
      </div>
    </div>
  );
}
