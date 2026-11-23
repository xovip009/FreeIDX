/**
 * 慢查询监控看板（C3）：bbs_slow_query 分页 + 汇总统计（累计/峰值/平均/今日）。
 * D1 单条查询超阈值（core/db SLOW_QUERY_MS=150ms）落库，后台在此定位瓶颈（哪条 SQL、哪个接口、多慢）。
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { clearSlowQueries, getSlowQueries } from '../api';
import { useAdminT } from '../t';
import { fmtDate } from '../../lib/api';
import { posInt } from '../../lib/params';
import { OTHER_TABS } from '../tabs';
import { AdminPagination, Button, Card, ErrorState, PageTitle, TabBar, Table } from '../ui';

/** 慢查询阈值（与 core/db/index.ts SLOW_QUERY_MS 同源；用于展示分级着色） */
const SLOW_MS = 150;
const HOT_MS = 500;

export function SlowQueryPage() {
  const t = useAdminT();
  const [sp] = useSearchParams();
  const page = posInt(sp.get('page'));
  const qc = useQueryClient();

  const q = useQuery({
    queryKey: ['admin', 'slow-queries', { page }],
    queryFn: () => getSlowQueries({ page }),
    placeholderData: keepPreviousData,
  });

  const clear = useMutation({
    mutationFn: () => clearSlowQueries(),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'slow-queries'] }),
  });

  const href = (p: number): string => {
    const params = new URLSearchParams();
    if (p > 1) params.set('page', String(p));
    const s = params.toString();
    return s ? `/admin/slow-queries?${s}` : '/admin/slow-queries';
  };

  const rows = q.data?.list ?? [];
  const stats = q.data?.stats;
  const msClass = (ms: number) =>
    ms >= HOT_MS ? 'bg-danger/10 text-danger' : ms >= SLOW_MS ? 'bg-warning/15 text-warning' : 'bg-line text-muted';

  const statCard = (label: string, value: string | number, sub?: string) => (
    <div className="rounded-lg border border-line-soft p-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted-2">{sub}</div>}
    </div>
  );

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_slow_queries', '慢查询')}</PageTitle>
      <TabBar active="slow" items={OTHER_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      {q.isError && <ErrorState error={q.error} />}

      {stats && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {statCard(t('admin_slow_total', '累计'), q.data?.total ?? 0)}
          {statCard(t('admin_slow_today', '今日'), stats.today)}
          {statCard(t('admin_slow_max', '峰值耗时'), `${stats.maxMs}ms`)}
          {statCard(t('admin_slow_avg', '平均耗时'), `${stats.avgMs}ms`)}
        </div>
      )}

      <Card>
        <div className="mb-3 flex items-center justify-between">
          <p className="text-xs text-muted">
            {t('admin_slow_hint', '阈值 {ms}ms（core/db SLOW_QUERY_MS），SQL 仅记模板不记参数。', { ms: SLOW_MS })}
          </p>
          <Button
            variant="danger"
            loading={clear.isPending}
            disabled={!q.data || q.data.total === 0}
            onClick={() => {
              if (!window.confirm(t('admin_slow_clear_confirm', '确定清空所有慢查询记录吗？此操作不可恢复。'))) return;
              clear.mutate();
            }}
          >
            {t('admin_slow_clear', '清空记录')}
          </Button>
        </div>

        <Table
          head={[
            t('admin_slow_id', 'ID'),
            t('admin_slow_ms', '耗时'),
            t('admin_slow_path', '接口'),
            t('admin_slow_sql', 'SQL'),
            t('time_label', '时间'),
          ]}
          minWidth="min-w-[720px]"
        >
          {rows.map((r) => (
            <tr key={r.id} className="border-b border-line-soft">
              <td className="py-2 text-center tabular-nums">{r.id}</td>
              <td className="py-2 text-center">
                <span className={`rounded px-1.5 py-0.5 text-xs font-semibold tabular-nums ${msClass(r.ms)}`}>{r.ms}ms</span>
              </td>
              <td className="py-2 text-center text-xs text-muted">{r.path || '-'}</td>
              <td className="py-2">
                <code title={r.sql} className="line-clamp-1 block max-w-[420px] whitespace-pre-wrap break-all font-mono text-xs text-muted">
                  {r.sql}
                </code>
              </td>
              <td className="py-2 text-center text-xs text-muted">{fmtDate(r.create_date)}</td>
            </tr>
          ))}
        </Table>
        {rows.length === 0 && !q.isFetching && (
          <p className="py-6 text-center text-sm text-muted">{t('admin_slow_empty', '暂无慢查询记录。')}</p>
        )}
        {q.data && <AdminPagination page={q.data.page} totalPage={q.data.totalPage} href={href} />}
      </Card>
    </div>
  );
}
