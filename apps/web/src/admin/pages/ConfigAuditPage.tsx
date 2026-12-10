/**
 * D2 配置变更审计：查看谁在何时改了哪个插件配置，改前/改后（已脱敏，私钥值永不入库）。
 */
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { getConfigAudit } from '../api';
import { useAdminT } from '../t';
import { OTHER_TABS } from '../tabs';
import { AdminPagination, Card, ErrorState, PageTitle, TabBar } from '../ui';
import { usePage } from '../ui';

const fmtTime = (sec: number) => (sec ? new Date(sec * 1000).toLocaleString('zh-CN') : '-');
const brief = (o: Record<string, unknown>) => JSON.stringify(o ?? {}).slice(0, 160);

export function ConfigAuditPage() {
  const t = useAdminT();
  const page = usePage();
  const q = useQuery({
    queryKey: ['admin', 'config-audit', page],
    queryFn: () => getConfigAudit({ page }),
    placeholderData: keepPreviousData,
  });
  const list = q.data?.list ?? [];
  const totalPage = Math.max(1, Math.ceil((q.data?.total ?? 0) / (q.data?.size ?? 20)));

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_cfg_audit_title', '配置变更记录')}</PageTitle>
      <TabBar active="cfgAudit" items={OTHER_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      {q.isError && <ErrorState error={q.error} />}
      <Card>
        <div className="p-4">
          <p className="mb-3 text-xs text-muted">{t('admin_cfg_audit_hint', '仅记录配置变更；私钥值以 [redacted] 代替，不会留存明文。')}</p>
          {list.length === 0 ? (
            <p className="py-8 text-center text-sm text-muted">{t('admin_cfg_audit_empty', '暂无变更记录')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead><tr className="border-b border-line-soft text-left text-xs text-muted">
                  <th className="py-2">#</th>
                  <th className="py-2">{t('admin_cfg_audit_target', '目标')}</th>
                  <th className="py-2">{t('admin_cfg_audit_action', '操作')}</th>
                  <th className="py-2">UID</th>
                  <th className="py-2">{t('admin_cfg_audit_time', '时间')}</th>
                  <th className="py-2">{t('admin_cfg_audit_diff', '变更内容')}</th>
                </tr></thead>
                <tbody>
                  {list.map((r) => (
                    <tr key={r.id} className="border-b border-line-soft/60 last:border-0">
                      <td className="py-2 text-muted-2">{r.id}</td>
                      <td className="py-2 font-mono text-xs">{r.scope}:{r.target}</td>
                      <td className="py-2">{r.action}</td>
                      <td className="py-2 tabular-nums">{r.uid || '-'}</td>
                      <td className="py-2 text-xs text-muted">{fmtTime(r.createDate)}</td>
                      <td className="max-w-[320px] py-2">
                        <details className="cursor-pointer">
                          <summary className="text-xs text-brand">{brief(r.after)}</summary>
                          <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-all rounded bg-lt-soft p-2 text-[11px]">
                            {t('admin_cfg_audit_before', '改前')}: {brief(r.before)}{'\n'}{t('admin_cfg_audit_after', '改后')}: {brief(r.after)}
                          </pre>
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <div className="mt-3"><AdminPagination page={page} totalPage={totalPage} href={(p) => `/admin/config-audit?page=${p}`} /></div>
        </div>
      </Card>
    </div>
  );
}
