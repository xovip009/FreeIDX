/**
 * B2 前端性能看板：JS 错误 / Promise 拒绝 / 最大内容绘制 / 累积布局偏移 / 首次内容绘制。
 * 数据来自 bbs_client_metric（0048），GET /api/admin/telemetry?days=7|30。
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { getBackendErrorOverview, getTelemetryOverview } from '../api';
import { useAdminT } from '../t';
import { OTHER_TABS } from '../tabs';
import { Card, ErrorState, PageTitle, TabBar } from '../ui';

/** 类型 → i18n 键（词条在 admin 命名空间，10 语言同步） */
const LABELS: Record<string, string> = {
  js_error: 'admin_perf_js_error',
  promise_error: 'admin_perf_promise_error',
  lcp: 'admin_perf_lcp',
  cls: 'admin_perf_cls',
  fcp: 'admin_perf_fcp',
};

export function PerfPage() {
  const t = useAdminT();
  const [days, setDays] = useState<7 | 30>(7);
  const q = useQuery({
    queryKey: ['admin', 'telemetry', days],
    queryFn: () => getTelemetryOverview(days),
    placeholderData: keepPreviousData,
  });
  const be = useQuery({
    queryKey: ['admin', 'backend-errors', days],
    queryFn: () => getBackendErrorOverview(days),
    placeholderData: keepPreviousData,
  });
  const data = q.data;

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_perf_title', '性能监控')}</PageTitle>
      <TabBar active="perf" items={OTHER_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      {q.isError && <ErrorState error={q.error} />}
      <div className="flex items-center gap-2">
        {([7, 30] as const).map((d) => (
          <button
            key={d}
            type="button"
            onClick={() => setDays(d)}
            className={d === days ? 'rounded bg-brand px-3 py-1 text-sm text-white' : 'rounded border border-line px-3 py-1 text-sm'}
          >
            {t('admin_perf_days', '近 {days} 天', { days: d })}
          </button>
        ))}
      </div>
      <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-5">
        {Object.entries(LABELS).map(([kind, key]) => (
          <div key={kind} className="rounded-lg border border-line-soft p-3">
            <div className="text-xs text-muted">{t(key as Parameters<typeof t>[0], key)}</div>
            <div className="mt-1 text-xl font-semibold tabular-nums">{data?.totals[kind]?.count ?? 0}</div>
            <div className="mt-0.5 text-xs text-muted-2">
              {kind === 'cls' ? (data?.totals[kind]?.avg ?? 0) / 100 : data?.totals[kind]?.avg ?? 0}
              {kind === 'cls' ? '' : ' ms'}
            </div>
          </div>
        ))}
      </div>
      <Card>
        <h2 className="mb-2 text-sm font-medium">{t('admin_perf_backend', '后端错误（按类型）')}</h2>
        <div className="grid gap-2 sm:grid-cols-3">
          {(['unhandled', 'app', 'budget'] as const).map((kind) => (
            <div key={kind} className="rounded-lg border border-line-soft p-3">
              <div className="text-xs text-muted">{t(`admin_perf_be_${kind}` as Parameters<typeof t>[0], kind)}</div>
              <div className="mt-1 text-xl font-semibold tabular-nums">{be.data?.totals[kind] ?? 0}</div>
            </div>
          ))}
        </div>
        {be.isError && <ErrorState error={be.error} />}
        {!!be.data?.topPaths?.length && (
          <div className="mt-3">
            <div className="mb-1 text-xs font-medium">{t('admin_perf_top_paths', '热点路径 TOP 10')}</div>
            <table className="w-full text-left text-xs">
              <thead className="text-muted">
                <tr>
                  <th className="py-1">{t('admin_perf_path', '路径')}</th>
                  <th className="py-1">{t('admin_perf_count', '错误数')}</th>
                </tr>
              </thead>
              <tbody>
                {be.data.topPaths.map((p) => (
                  <tr key={p.path} className="border-t border-line-soft">
                    <td className="py-1 font-mono">{p.path}</td>
                    <td className="py-1 tabular-nums">{p.count}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      <Card>
        <h2 className="mb-2 text-sm font-medium">{t('admin_perf_errors', '错误趋势（按分钟）')}</h2>
        {!data?.series.length ? (
          <p className="py-8 text-center text-sm text-muted">{t('admin_stats_no_data', '暂无数据')}</p>
        ) : (
          <div className="max-h-72 overflow-y-auto">
            <table className="w-full text-left text-xs">
              <thead className="text-muted">
                <tr>
                  <th className="py-1">{t('admin_perf_time', '时间')}</th>
                  <th className="py-1">{t('admin_perf_count', '错误数')}</th>
                </tr>
              </thead>
              <tbody>
                {data.series.slice().reverse().map((p) => (
                  <tr key={p.bucket} className="border-t border-line-soft">
                    <td className="py-1 tabular-nums">{new Date(p.bucket * 60000).toLocaleString('zh-CN')}</td>
                    <td className="py-1 tabular-nums">{p.errors}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
