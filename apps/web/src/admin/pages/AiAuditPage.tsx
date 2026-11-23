/**
 * AI 调用审计看板（A1）：bbs_ai_audit 分页 + 汇总统计（全部/今日/按 provider 分组）。
 * 观测每次 /ai/chat 调用的 provider/model/action/token/耗时/成败/扣费，供后台成本与成功率回溯。
 */
import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useSearchParams } from 'react-router';
import { getAiAudit } from '../api';
import { useAdminT } from '../t';
import type { AdminKey } from '@freeidx/shared';
import { fmtDate } from '../../lib/api';
import { posInt } from '../../lib/params';
import { Icon } from '../../components/icons';
import { OTHER_TABS } from '../tabs';
import { AdminPagination, Button, Card, ErrorState, Input, PageTitle, Select, TabBar, Table } from '../ui';

/** AI action 枚举 → admin 词条 key（与后端 buildSystemPrompt 同源：continue/polish/summarize/translate）。
 * 只存 key 不存 fallback：裸中文 fallback 会被 hardcoded-zh 门禁抓，词条本身已在 override/*.json 定义。 */
const ACTION_KEYS: Record<string, AdminKey> = {
  continue: 'admin_ai_action_continue',
  polish: 'admin_ai_action_polish',
  summarize: 'admin_ai_action_summarize',
  translate: 'admin_ai_action_translate',
};

export function AiAuditPage() {
  const t = useAdminT();
  const [sp, setSp] = useSearchParams();
  const uid = sp.get('uid') ?? '';
  const provider = sp.get('provider') ?? '';
  const action = sp.get('action') ?? '';
  const page = posInt(sp.get('page'));
  const [formUid, setFormUid] = useState(uid);
  useEffect(() => setFormUid(uid), [uid]);

  const q = useQuery({
    queryKey: ['admin', 'ai-audit', { uid, provider, action, page }],
    queryFn: () =>
      getAiAudit({
        uid: uid ? Number(uid) : undefined,
        provider: provider || undefined,
        action: action || undefined,
        page,
      }),
    placeholderData: keepPreviousData,
  });

  const href = (p: number): string => {
    const params = new URLSearchParams();
    if (uid) params.set('uid', uid);
    if (provider) params.set('provider', provider);
    if (action) params.set('action', action);
    if (p > 1) params.set('page', String(p));
    const s = params.toString();
    return s ? `/admin/ai/audit?${s}` : '/admin/ai/audit';
  };

  const rows = q.data?.list ?? [];
  const stats = q.data?.stats;
  const today = q.data?.today;
  const byProvider = q.data?.byProvider ?? [];

  const statCard = (label: string, value: string | number, sub?: string) => (
    <div className="rounded-lg border border-line-soft p-3">
      <div className="text-xs text-muted">{label}</div>
      <div className="mt-1 text-lg font-semibold tabular-nums">{value}</div>
      {sub && <div className="mt-0.5 text-xs text-muted-2">{sub}</div>}
    </div>
  );

  const setFilter = (key: 'provider' | 'action', value: string) => {
    const p = new URLSearchParams(sp);
    if (value) p.set(key, value);
    else p.delete(key);
    p.delete('page');
    setSp(p);
  };

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_ai_audit', 'AI 调用审计')}</PageTitle>
      <TabBar active="aiAudit" items={OTHER_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      {q.isError && <ErrorState error={q.error} />}

      {/* 汇总统计：累计口径 */}
      {stats && (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
          {statCard(t('admin_ai_stat_calls', '累计调用'), stats.calls)}
          {statCard(t('admin_ai_ok', '成功'), `${stats.okCalls}（${(100 - stats.failRate).toFixed(1)}%）`)}
          {statCard(t('admin_ai_stat_fail', '失败率'), `${stats.failRate}%`)}
          {statCard(t('admin_ai_stat_tokens', '总 Token'), stats.totalTokens)}
          {statCard(t('admin_ai_stat_cost', '总成本'), stats.totalCost)}
          {statCard(t('admin_ai_stat_ms', '平均耗时'), `${stats.avgMs}ms`)}
        </div>
      )}
      {today && (
        <p className="text-xs text-muted">
          {t('admin_ai_today', '今日')}：{today.calls} · {today.okCalls} {t('admin_ai_ok', '成功')} · {today.failRate}% {t('admin_ai_stat_fail', '失败率')} · {today.totalTokens} Token · {today.totalCost} {t('admin_ai_stat_cost', '成本')}
        </p>
      )}

      <Card>
        <form
          className="mb-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const p = new URLSearchParams();
            if (formUid.trim()) p.set('uid', formUid.trim());
            if (provider) p.set('provider', provider);
            if (action) p.set('action', action);
            setSp(p);
          }}
        >
          <div className="w-36">
            <label className="mb-1 block text-xs text-muted" htmlFor="ai-uid">
              {t('admin_filter_by_uid', '按用户 UID 过滤')}
            </label>
            <Input id="ai-uid" type="number" min={1} value={formUid} onChange={(e) => setFormUid(e.target.value)} />
          </div>
          <div className="w-40">
            <label className="mb-1 block text-xs text-muted" htmlFor="ai-provider">
              {t('admin_ai_provider_col', '供应商')}
            </label>
            <Select id="ai-provider" value={provider} onChange={(e) => setFilter('provider', e.target.value)}>
              <option value="">{t('admin_ai_all', '全部')}</option>
              {byProvider.map((r) => (
                <option key={r.provider} value={r.provider}>
                  {r.provider}
                </option>
              ))}
            </Select>
          </div>
          <div className="w-36">
            <label className="mb-1 block text-xs text-muted" htmlFor="ai-action">
              {t('admin_ai_filter_action', '动作')}
            </label>
            <Select id="ai-action" value={action} onChange={(e) => setFilter('action', e.target.value)}>
              <option value="">{t('admin_ai_all', '全部')}</option>
              {Object.entries(ACTION_KEYS).map(([k, kk]) => (
                <option key={k} value={k}>
                  {t(kk as AdminKey)}
                </option>
              ))}
            </Select>
          </div>
          <Button type="submit" loading={q.isFetching}>
            <Icon name="search" />
            {t('search', '搜索')}
          </Button>
          {(uid || provider || action) && (
            <button type="button" className="text-sm text-muted hover:underline" onClick={() => setSp(new URLSearchParams())}>
              {t('admin_clear_filter', '清除过滤')}
            </button>
          )}
        </form>

        {/* 按 provider 汇总 */}
        {byProvider.length > 0 && (
          <div className="mb-3 overflow-x-auto rounded border border-line-soft">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-line-soft bg-line-soft/40 text-left text-xs text-muted">
                  <th className="px-2 py-1.5">{t('admin_ai_provider_col', '供应商')}</th>
                  <th className="px-2 py-1.5">{t('admin_ai_stat_calls', '调用')}</th>
                  <th className="px-2 py-1.5">{t('admin_ai_ok', '成功')}</th>
                  <th className="px-2 py-1.5">{t('admin_ai_stat_fail', '失败率')}</th>
                  <th className="px-2 py-1.5">{t('admin_ai_stat_tokens', 'Token')}</th>
                  <th className="px-2 py-1.5">{t('admin_ai_stat_cost', '成本')}</th>
                  <th className="px-2 py-1.5">{t('admin_ai_stat_ms', '平均耗时')}</th>
                </tr>
              </thead>
              <tbody>
                {byProvider.map((r) => (
                  <tr key={r.provider} className="border-b border-line-soft last:border-0">
                    <td className="px-2 py-1.5">{r.provider}</td>
                    <td className="px-2 py-1.5 tabular-nums">{r.calls}</td>
                    <td className="px-2 py-1.5 tabular-nums">{r.okCalls}</td>
                    <td className="px-2 py-1.5 tabular-nums">{r.failRate}%</td>
                    <td className="px-2 py-1.5 tabular-nums">{r.totalTokens}</td>
                    <td className="px-2 py-1.5 tabular-nums">{r.totalCost}</td>
                    <td className="px-2 py-1.5 tabular-nums">{r.avgMs}ms</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <Table
          head={[
            t('admin_log_id', '日志 ID'),
            t('admin_operator', '操作者'),
            t('admin_ai_provider_col', '供应商'),
            t('admin_ai_model_col', '模型'),
            t('admin_ai_filter_action', '动作'),
            t('admin_ai_stream_col', '流式'),
            t('admin_ai_result_col', '结果'),
            t('admin_ai_tokens_col', 'Token'),
            t('admin_ai_cost_col', '成本'),
            t('admin_ai_ms_col', '耗时'),
            t('admin_ai_error_col', '错误'),
            t('time_label', '时间'),
          ]}
          minWidth="min-w-[1080px]"
        >
          {rows.map((r) => {
            const ak = ACTION_KEYS[r.action];
            return (
              <tr key={r.id} className="border-b border-line-soft">
                <td className="py-2 text-center tabular-nums">{r.id}</td>
                <td className="py-2 text-center">
                  <Link className="text-brand hover:underline" to={`/user/${r.uid}`}>
                    uid {r.uid}
                  </Link>
                </td>
                <td className="py-2 text-center">{r.provider || '-'}</td>
                <td className="py-2 text-center text-xs">{r.model || '-'}</td>
                <td className="py-2 text-center">
                  <span className="rounded bg-line px-1.5 py-0.5 text-xs">{ak ? t(ak) : r.action || '-'}</span>
                </td>
                <td className="py-2 text-center">{r.stream ? '✓' : '-'}</td>
                <td className="py-2 text-center">
                  {r.ok ? (
                    <span className="text-brand">{t('admin_ai_ok', '成功')}</span>
                  ) : (
                    <span className="text-muted">{t('admin_ai_fail_label', '失败')}</span>
                  )}
                </td>
                <td className="py-2 text-center tabular-nums">{r.total_tokens}</td>
                <td className="py-2 text-center tabular-nums">{r.cost}</td>
                <td className="py-2 text-center tabular-nums">{r.ms}ms</td>
                <td className="py-2">
                  <div className="line-clamp-1 max-w-[160px] text-xs text-muted">{r.error || '-'}</div>
                </td>
                <td className="py-2 text-center text-xs text-muted">{fmtDate(r.create_date)}</td>
              </tr>
            );
          })}
        </Table>
        {rows.length === 0 && !q.isFetching && (
          <p className="py-6 text-center text-sm text-muted">{t('admin_ai_no_records', '暂无 AI 调用记录。')}</p>
        )}
        {q.data && <AdminPagination page={q.data.page} totalPage={q.data.totalPage} href={href} />}
      </Card>
    </div>
  );
}
