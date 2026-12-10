/**
 * D3 高风险操作审计：查看管理员的删除/作废/退款/清空等破坏性动作（0041 表）。
 * detail 只含 method + 脱敏查询串，敏感参数永不入库。
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { getActionAudit } from '../api';
import { useAdminT } from '../t';
import { OTHER_TABS } from '../tabs';
import { AdminPagination, Card, ErrorState, PageTitle, TabBar } from '../ui';
import { usePage } from '../ui';

const fmt = (sec: number) => (sec ? new Date(sec * 1000).toLocaleString('zh-CN') : '-');

export function ActionAuditPage() {
  const t = useAdminT();
  const page = usePage();
  const q = useQuery({ queryKey: ['admin', 'action-audit', page], queryFn: () => getActionAudit({ page }), placeholderData: keepPreviousData });
  const list = q.data?.list ?? [];
  const totalPage = Math.max(1, Math.ceil((q.data?.total ?? 0) / (q.data?.size ?? 20)));
  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_action_audit_title', '高风险操作审计')}</PageTitle>
      <TabBar active="actionAudit" items={OTHER_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      {q.isError && <ErrorState error={q.error} />}
      <Card>
        <div className="p-4">
          <p className="mb-3 text-xs text-muted">{t('admin_action_audit_hint', '仅记录删除、作废、退款、清空等破坏性操作；请求体不入表。')}</p>
          {list.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted">{t('admin_action_audit_empty', '暂无操作记录')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead><tr className="border-b border-line-soft text-left text-xs text-muted">
                  <th className="py-2">#</th><th className="py-2">{t('admin_action_audit_uid', '操作者')}</th>
                  <th className="py-2">{t('admin_action_audit_action', '动作')}</th><th className="py-2">{t('admin_action_audit_target', '目标')}</th>
                  <th className="py-2">{t('admin_action_audit_time', '时间')}</th>
                </tr></thead>
                <tbody>{list.map((r) => (
                  <tr key={r.id} className="border-b border-line-soft/60">
                    <td className="py-2 tabular-nums">{r.id}</td><td className="py-2">{r.uid || '-'}</td>
                    <td className="py-2 font-medium">{r.action}</td>
                    <td className="py-2 max-w-[320px] truncate" title={r.target}>{r.target}</td>
                    <td className="py-2 tabular-nums">{fmt(r.createDate)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
          )}
          <div className="mt-3"><AdminPagination page={page} totalPage={totalPage} href={(p) => `/admin/action-audit?page=${p}`} /></div>
        </div>
      </Card>
    </div>
  );
}
