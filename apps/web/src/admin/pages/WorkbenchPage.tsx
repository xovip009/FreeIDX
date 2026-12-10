/**
 * B4 统一审核工作台：主题/回帖/用户/举报四条待审队列聚合视图。
 * 行内动作跳转对应既有审核页（/admin/check、/admin/moderation），不在本页重复实现处置逻辑。
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { Link } from 'react-router';
import { getWorkbench } from '../api';
import { useAdminT } from '../t';
import { CHECK_TABS } from '../tabs';
import { AdminPagination, Card, ErrorState, PageTitle, TabBar, usePage } from '../ui';

const KIND_LABEL: Record<string, 'admin_workbench_thread' | 'admin_workbench_post' | 'admin_workbench_user' | 'admin_workbench_report'> = {
  thread: 'admin_workbench_thread', post: 'admin_workbench_post', user: 'admin_workbench_user', report: 'admin_workbench_report',
};
const KIND_KEY = (kind: string): 'admin_workbench_thread' | 'admin_workbench_post' | 'admin_workbench_user' | 'admin_workbench_report' | 'admin_workbench_all' =>
  KIND_LABEL[kind] ?? 'admin_workbench_all';
const KIND_TO = (kind: string) =>
  kind === 'report' ? '/admin/moderation' : kind === 'user' ? '/admin/check/unapproved-users' : '/admin/check';

export function WorkbenchPage() {
  const t = useAdminT();
  const page = usePage();
  const [kind, setKind] = useState('all');
  const q = useQuery({
    queryKey: ['admin', 'workbench', kind, page],
    queryFn: () => getWorkbench({ kind, page }),
    placeholderData: keepPreviousData,
  });
  const totalPage = Math.max(1, q.data?.totalPage ?? 1);

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_workbench_title', '统一审核工作台')}</PageTitle>
      <TabBar active="workbench" items={CHECK_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      {q.isError && <ErrorState error={q.error} />}
      <Card>
        <div className="p-4">
          <p className="mb-3 text-xs text-muted">{t('admin_workbench_hint', '聚合主题、回帖、用户与举报待审队列；处理请进入对应页面。')}</p>
          <div className="mb-3 flex flex-wrap gap-2">
            {['all', 'thread', 'post', 'user', 'report'].map((k) => (
              <button key={k} type="button"
                className={`rounded px-3 py-1 text-sm ${kind === k ? 'bg-brand text-white' : 'bg-lt-soft text-muted'}`}
                onClick={() => setKind(k)}>
                {k === 'all' ? t('admin_workbench_all', '全部') : t(KIND_KEY(k), k)}
              </button>
            ))}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead><tr className="border-b border-line-soft text-left text-xs text-muted">
                <th className="py-2">{t('admin_workbench_type', '类型')}</th>
                <th className="py-2">ID</th>
                <th className="py-2">{t('admin_workbench_summary', '摘要')}</th>
                <th className="py-2">{t('admin_workbench_forum', '版块')}</th>
                <th className="py-2">{t('admin_workbench_time', '时间')}</th>
                <th className="py-2">{t('operation', '操作')}</th>
              </tr></thead>
              <tbody>
                {(q.data?.list ?? []).map((r) => (
                  <tr key={`${r.kind}-${r.id}`} className="border-b border-line-soft/60 last:border-0">
                    <td className="py-2">{t(KIND_KEY(r.kind), r.kind)}</td>
                    <td className="py-2 tabular-nums">{r.id}</td>
                    <td className="max-w-[320px] truncate py-2">{r.reason || r.summary}</td>
                    <td className="py-2 tabular-nums">{r.fid || '-'}</td>
                    <td className="py-2 text-xs text-muted">{r.create_date ? new Date(r.create_date * 1000).toLocaleString('zh-CN') : '-'}</td>
                    <td className="py-2"><Link className="text-brand underline" to={KIND_TO(r.kind)}>{t('admin_workbench_handle', '处理')}</Link></td>
                  </tr>
                ))}
                {(q.data?.list ?? []).length === 0 && (
                  <tr><td colSpan={6} className="py-8 text-center text-sm text-muted">{t('admin_workbench_empty', '暂无待审内容')}</td></tr>
                )}
              </tbody>
            </table>
          </div>
          <div className="mt-3"><AdminPagination page={page} totalPage={totalPage} href={(p) => `/admin/workbench?kind=${kind}&page=${p}`} /></div>
        </div>
      </Card>
    </div>
  );
}
