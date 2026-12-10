/**
 * D1 后台配置统一搜索：直接搜到 footer_copyright 这类插件配置项，点击跳转到对应插件配置页。
 * 解决「改个文案找不到入口」的痛点。搜索走 ADMIN_CATALOG 的 schema 字段（key/label 多语言）。
 */
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router';
import { searchAdminConfig } from '../api';
import { useAdminT } from '../t';
import { OTHER_TABS } from '../tabs';
import { Card, ErrorState, PageTitle, TabBar } from '../ui';

export function ConfigSearchPage() {
  const t = useAdminT();
  const nav = useNavigate();
  const [input, setInput] = useState('');
  const [q, setQ] = useState('');
  const query = useQuery({
    queryKey: ['admin', 'config-search', q],
    queryFn: () => searchAdminConfig(q),
    enabled: q.trim().length > 0,
  });

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_cfg_search_title', '配置搜索')}</PageTitle>
      <TabBar active="cfgSearch" items={OTHER_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      <Card>
        <div className="p-4">
          <p className="mb-3 text-sm text-muted">{t('admin_cfg_search_hint', '搜索插件配置项名称或键名，例如 footer_copyright / 版权。')}</p>
          <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setQ(input.trim()); }}>
            <input value={input} onChange={(e) => setInput(e.target.value)} autoFocus
              placeholder={t('admin_cfg_search_placeholder', '输入配置项名称或键名…')}
              className="min-w-0 flex-1 rounded border border-line-soft bg-background px-3 py-2 text-sm outline-none focus:border-brand" />
            <button type="submit" className="shrink-0 rounded bg-brand px-4 py-2 text-sm text-white hover:opacity-90">
              {t('search', '搜索')}
            </button>
          </form>
          {q && query.isError && <div className="mt-3"><ErrorState error={query.error} /></div>}
          {q && !query.isFetching && (query.data?.hits.length ?? 0) === 0 && (
            <p className="mt-4 text-center text-sm text-muted">{t('admin_cfg_search_empty', '未找到匹配项')}</p>
          )}
          {!!query.data?.hits.length && (
            <ul className="mt-4 divide-y divide-line-soft">
              {query.data.hits.map((h) => (
                <li key={`${h.extId}:${h.key}`}>
                  <button type="button" onClick={() => nav(`/admin/extensions/${h.extId}`)}
                    className="flex w-full items-center justify-between gap-3 py-3 text-left hover:bg-lt-soft/60">
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{h.label}</span>
                      <span className="block truncate font-mono text-xs text-muted">{h.key} · {h.extName}</span>
                    </span>
                    <span className="shrink-0 rounded bg-lt-soft px-2 py-0.5 text-xs text-muted">
                      {h.target === 'secret' ? t('admin_cfg_search_secret', '私密') : t('admin_cfg_search_config', '配置')}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      </Card>
    </div>
  );
}
