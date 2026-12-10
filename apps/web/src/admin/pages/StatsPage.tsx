/**
 * A1 访问统计看板：今日/窗口累计 PV·UV + 按日曲线（SVG）+ 热门页面 TOP10。
 * 数据来自自建 bbs_visit_stat（0039），GET /api/admin/stats/overview?days=7|30。
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { getStatsOverview } from '../api';
import { useAdminT } from '../t';
import { OTHER_TABS } from '../tabs';
import { Card, ErrorState, PageTitle, TabBar } from '../ui';

const fmt = (n: number) => n.toLocaleString('zh-CN');

/** 轻量 SVG 折线/柱状混合图：不引入图表库，暗色主题走 currentColor */
function TrendChart({ points }: { points: { day: string; pv: number; uv: number }[] }) {
  const t = useAdminT();
  if (!points.length) return <p className="py-8 text-center text-sm text-muted">{t('admin_stats_no_data', '暂无数据')}</p>;
  const max = Math.max(1, ...points.map((p) => p.pv));
  const W = 700;
  const H = 180;
  const pad = 24;
  const step = (W - pad * 2) / Math.max(1, points.length - 1);
  const xy = (i: number, v: number) => [pad + i * step, H - pad - (v / max) * (H - pad * 2)] as const;
  const pvPath = points.map((p, i) => { const [x, y] = xy(i, p.pv); return `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`; }).join(' ');
  const uvPath = points.map((p, i) => { const [x, y] = xy(i, p.uv); return `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`; }).join(' ');
  return (
    <div className="overflow-x-auto">
      <svg viewBox={`0 0 ${W} ${H}`} className="h-44 w-full min-w-[560px]" role="img" aria-label="PV UV trend">
        {[0, 0.5, 1].map((r) => (
          <line key={r} x1={pad} x2={W - pad} y1={pad + r * (H - pad * 2)} y2={pad + r * (H - pad * 2)} className="stroke-line-soft" strokeWidth="1" />
        ))}
        <path d={pvPath} fill="none" className="stroke-brand" strokeWidth="2.5" strokeLinejoin="round" />
        <path d={uvPath} fill="none" className="stroke-muted-2" strokeWidth="1.5" strokeDasharray="5 4" strokeLinejoin="round" />
        {points.map((p, i) => { const [x, y] = xy(i, p.pv); return <circle key={p.day} cx={x} cy={y} r="2.5" className="fill-brand" />; })}
        {points.filter((_, i) => i === 0 || i === points.length - 1 || points.length <= 8 || i % Math.ceil(points.length / 6) === 0).map((p) => {
          const i = points.indexOf(p);
          return <text key={`t-${p.day}`} x={pad + i * step} y={H - 6} textAnchor="middle" className="fill-muted-2" fontSize="10">{p.day.slice(5)}</text>;
        })}
      </svg>
      <div className="mt-1 flex justify-center gap-4 text-xs text-muted">
        <span className="flex items-center gap-1"><i className="inline-block h-0.5 w-4 bg-brand" />PV</span>
        <span className="flex items-center gap-1"><i className="inline-block h-0.5 w-4 border-t border-dashed border-muted-2" />UV</span>
      </div>
    </div>
  );
}

function StatCard({ label, value, sub }: { label: string; value: string | number; sub?: string }) {
  return (
    <div className="rounded-lg border border-line-soft p-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-xl font-semibold tabular-nums">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted-2">{sub}</div>}
    </div>
  );
}

export function StatsPage() {
  const t = useAdminT();
  const [days, setDays] = useState<7 | 30>(7);
  const q = useQuery({ queryKey: ['admin', 'stats', days], queryFn: () => getStatsOverview(days), placeholderData: keepPreviousData });
  const data = q.data;

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_stats_title', '访问统计')}</PageTitle>
      <TabBar active="stats" items={OTHER_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      {q.isError && <ErrorState error={q.error} />}

      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted">{t('admin_stats_hint', '数据由站点自建统计采集，每访客每日 UV 去重。')}</p>
        <div className="flex shrink-0 rounded border border-line-soft p-0.5">
          {([7, 30] as const).map((d) => (
            <button key={d} type="button" onClick={() => setDays(d)}
              className={`rounded px-3 py-1 text-xs ${days === d ? 'bg-brand text-white' : 'text-muted hover:text-foreground'}`}>
              {t(d === 7 ? 'admin_stats_7d' : 'admin_stats_30d', d === 7 ? '近 7 日' : '近 30 日')}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatCard label={t('admin_stats_today_pv', '今日 PV')} value={fmt(data?.today.pv ?? 0)} />
        <StatCard label={t('admin_stats_today_uv', '今日 UV')} value={fmt(data?.today.uv ?? 0)} />
        <StatCard label={t('admin_stats_total_pv', '累计 PV')} value={fmt(data?.total.pv ?? 0)} />
        <StatCard label={t('admin_stats_total_uv', '累计 UV')} value={fmt(data?.total.uv ?? 0)} />
      </div>

      {data?.funnel && (
        <Card>
          <div className="p-3">
            <h2 className="mb-2 text-sm font-semibold">{t('admin_stats_funnel_title', '用户增长漏斗')}</h2>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatCard label={t('admin_stats_funnel_registered', '窗口注册')} value={fmt(data.funnel.registered)} />
              <StatCard label={t('admin_stats_funnel_first_thread', '首发主题')} value={fmt(data.funnel.firstThread)} />
              <StatCard label={t('admin_stats_funnel_returned', '回访用户')} value={fmt(data.funnel.returned)} />
              <StatCard label={t('admin_stats_funnel_first_rate', '首帖转化')} value={`${data.funnel.firstThreadRate}%`} />
            </div>
            <p className="mt-2 text-xs text-muted">
              {t('admin_stats_funnel_first_reply', '首次回帖')}: {fmt(data.funnel.firstReply)} · {t('admin_stats_funnel_return_rate', '回访率')}: {data.funnel.returnRate}%
            </p>
          </div>
        </Card>
      )}

      {data?.edge && (
        <Card>
          <div className="p-3">
            <h2 className="mb-1 text-sm font-semibold">{t('admin_stats_edge_title', '边缘缓存命中率')}</h2>
            <p className="mb-3 text-xs text-muted">{t('admin_stats_edge_hint', '统计游客只读接口在边缘缓存的命中情况（HIT/MISS/陈旧），数据为近窗口累计。')}</p>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <StatCard label={t('admin_stats_edge_hit', '命中')} value={fmt(data.edge.hit)} />
              <StatCard label={t('admin_stats_edge_miss', '回源')} value={fmt(data.edge.miss)} />
              <StatCard label={t('admin_stats_edge_stale', '陈旧命中')} value={fmt(data.edge.stale)} />
              <StatCard label={t('admin_stats_edge_rate', '命中率')} value={`${data.edge.hitRate}%`} />
            </div>
            <div className="mt-3 h-2 overflow-hidden rounded-full bg-line-soft" aria-hidden>
              <div className="h-full rounded-full bg-brand" style={{ width: `${data.edge.hitRate}%` }} />
            </div>
            {(data.edge.byKind.length ?? 0) > 0 && (
              <table className="mt-3 w-full text-sm">
                <thead><tr className="border-b border-line-soft text-left text-xs text-muted">
                  <th className="py-2">{t('admin_stats_edge_kind', '类别')}</th>
                  <th className="py-2 text-right">{t('admin_stats_edge_hit', '命中')}</th>
                  <th className="py-2 text-right">{t('admin_stats_edge_miss', '回源')}</th>
                  <th className="py-2 text-right">{t('admin_stats_edge_rate', '命中率')}</th>
                </tr></thead>
                <tbody>
                  {data.edge.byKind.map((k) => (
                    <tr key={k.kind} className="border-b border-line-soft/60 last:border-0">
                      <td className="py-2 pr-2 font-mono text-xs">{k.kind}</td>
                      <td className="py-2 text-right tabular-nums">{fmt(k.hit)}</td>
                      <td className="py-2 text-right tabular-nums">{fmt(k.miss)}</td>
                      <td className="py-2 text-right tabular-nums">{k.hitRate}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </Card>
      )}

      <Card>
        <div className="p-3">
          <h2 className="mb-2 text-sm font-semibold">{t('admin_stats_trend', '访问趋势')}</h2>
          <TrendChart points={data?.series ?? []} />
        </div>
      </Card>

      <Card>
        <div className="p-3">
          <h2 className="mb-2 text-sm font-semibold">{t('admin_stats_top_pages', '热门页面 TOP10')}</h2>
          {(data?.topPages.length ?? 0) === 0 ? (
            <p className="py-4 text-center text-sm text-muted">{t('admin_stats_no_data', '暂无数据')}</p>
          ) : (
            <table className="w-full text-sm">
              <thead><tr className="border-b border-line-soft text-left text-xs text-muted">
                <th className="py-2">#</th><th className="py-2">{t('admin_stats_path', '页面')}</th>
                <th className="py-2 text-right">PV</th><th className="py-2 text-right">UV</th>
              </tr></thead>
              <tbody>
                {data!.topPages.map((p, i) => (
                  <tr key={p.path} className="border-b border-line-soft/60 last:border-0">
                    <td className="py-2 pr-2 text-muted-2">{i + 1}</td>
                    <td className="max-w-0 truncate py-2 pr-2 font-mono text-xs">{p.path}</td>
                    <td className="py-2 text-right tabular-nums">{fmt(p.pv)}</td>
                    <td className="py-2 text-right tabular-nums">{fmt(p.uv)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </Card>
    </div>
  );
}
