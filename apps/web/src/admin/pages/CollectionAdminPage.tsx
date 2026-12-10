/**
 * C3 内容合集 / 专题 管理：单页 CRUD。
 * tids 填主题 ID 列表（英文逗号或空格分隔），前台详情页仅展示游客可读 + 已过审主题。
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { deleteAdminCollection, getAdminCollections, saveAdminCollection } from '../api';
import { useAdminT } from '../t';
import { Card, ErrorState, PageTitle, Toast, inputCls } from '../ui';
import type { CollectionItem } from '../../lib/api';

type Draft = { id: number | null; name: string; slug: string; intro: string; tids: string; sort: string; enabled: boolean };
const empty = (): Draft => ({ id: null, name: '', slug: '', intro: '', tids: '', sort: '0', enabled: true });
const toDraft = (c: CollectionItem): Draft => ({
  id: c.id, name: c.name, slug: c.slug, intro: c.intro, tids: c.tids.join(', '),
  sort: String(c.sort), enabled: c.enabled,
});

export function CollectionAdminPage() {
  const t = useAdminT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin', 'collections'], queryFn: getAdminCollections });
  const [draft, setDraft] = useState<Draft>(empty);
  const [toast, setToast] = useState('');

  const save = useMutation({
    mutationFn: () => saveAdminCollection(draft.id, {
      name: draft.name.trim(), slug: draft.slug.trim().toLowerCase(), intro: draft.intro.trim(),
      tids: draft.tids.split(/[\s,，]+/).map(Number).filter((n) => Number.isInteger(n) && n > 0),
      sort: Number(draft.sort) || 0, enabled: draft.enabled,
    }),
    onSuccess: () => { setDraft(empty()); setToast(t('admin_collection_saved', '专题已保存')); void qc.invalidateQueries({ queryKey: ['admin', 'collections'] }); },
    onError: (e) => setToast((e as Error).message || t('admin_collection_save_failed', '保存失败')),
  });
  const del = useMutation({
    mutationFn: (id: number) => deleteAdminCollection(id),
    onSuccess: () => { setDraft(empty()); setToast(t('admin_collection_deleted', '专题已删除')); void qc.invalidateQueries({ queryKey: ['admin', 'collections'] }); },
  });

  const list = q.data?.list ?? [];
  const set = (k: keyof Draft, v: string | boolean) => setDraft((d) => ({ ...d, [k]: v }));

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_collection_title', '内容合集 / 专题')}</PageTitle>
      <Card>
        <div className="p-4">
          <p className="mb-3 text-xs text-muted">{t('admin_collection_hint', '把若干主题聚合为专题页；前台入口 /collections。slug 只能用小写字母、数字与连字符。')}</p>
          {q.isError && <ErrorState error={q.error} />}
          <div className="mb-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-6">
            <input className={inputCls} placeholder={t('admin_collection_name', '专题名称')} value={draft.name} onChange={(e) => set('name', e.target.value)} />
            <input className={inputCls} placeholder="slug" value={draft.slug} onChange={(e) => set('slug', e.target.value)} />
            <input className={inputCls} placeholder={t('admin_collection_intro', '简介')} value={draft.intro} onChange={(e) => set('intro', e.target.value)} />
            <input className={inputCls} placeholder={t('admin_collection_tids', '主题 ID（逗号分隔）')} value={draft.tids} onChange={(e) => set('tids', e.target.value)} />
            <input className={inputCls} type="number" placeholder={t('admin_collection_sort', '排序')} value={draft.sort} onChange={(e) => set('sort', e.target.value)} />
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={draft.enabled} onChange={(e) => set('enabled', e.target.checked)} />
              {t('admin_collection_enabled', '启用')}
            </label>
          </div>
          <div className="mb-4 flex gap-2">
            <button className="rounded bg-brand px-3 py-1.5 text-sm text-white disabled:opacity-50" disabled={save.isPending || !draft.name || !draft.slug} onClick={() => save.mutate()}>
              {draft.id ? t('admin_collection_update', '保存修改') : t('admin_collection_add', '新增专题')}
            </button>
            {draft.id && <button className="rounded border border-line px-3 py-1.5 text-sm" onClick={() => setDraft(empty())}>{t('admin_collection_cancel', '取消编辑')}</button>}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full min-w-[720px] text-sm">
              <thead><tr className="border-b border-line-soft text-left text-xs text-muted">
                <th className="py-2">#</th><th className="py-2">{t('admin_collection_name', '专题名称')}</th><th className="py-2">slug</th>
                <th className="py-2">{t('admin_collection_intro', '简介')}</th><th className="py-2">{t('admin_collection_tids', '主题')}</th>
                <th className="py-2">{t('admin_collection_sort', '排序')}</th><th className="py-2">{t('admin_collection_enabled', '启用')}</th><th className="py-2">{t('admin_collection_ops', '操作')}</th>
              </tr></thead>
              <tbody>
                {list.map((c) => (
                  <tr key={c.id} className="border-b border-line-soft/60 last:border-0">
                    <td className="py-2 text-muted">{c.id}</td><td className="py-2">{c.name}</td>
                    <td className="py-2 font-mono text-xs">{c.slug}</td>
                    <td className="max-w-[220px] truncate py-2 text-xs text-muted">{c.intro || '-'}</td>
                    <td className="py-2 tabular-nums">{c.tids.length}</td><td className="py-2 tabular-nums">{c.sort}</td>
                    <td className="py-2">{c.enabled ? '✓' : '-'}</td>
                    <td className="py-2 whitespace-nowrap">
                      <button className="mr-2 text-brand" onClick={() => setDraft(toDraft(c))}>{t('admin_collection_edit', '编辑')}</button>
                      <button className="text-destructive" onClick={() => { if (confirm(`${t('admin_collection_delete_confirm', '确定删除专题')}「${c.name}」？`)) del.mutate(c.id); }}>{t('admin_collection_delete', '删除')}</button>
                    </td>
                  </tr>
                ))}
                {!list.length && <tr><td colSpan={8} className="py-6 text-center text-muted">{t('admin_collection_empty', '暂无专题')}</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </Card>
      {toast && <Toast text={toast} onDone={() => setToast('')} />}
    </div>
  );
}
