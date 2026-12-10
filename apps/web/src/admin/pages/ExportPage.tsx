/**
 * 数据导出（M1）：用户/主题/回帖 → CSV / JSON 下载。
 *  - CSV：直接下载当前页（≤100 行，content-disposition 附件）。
 *  - JSON：循环按 100 行分片推进全量，前端拼总后一次性下载（归档用）。
 * 版块过滤（threads/posts 可用）：选某版块只导该版块；默认全部。
 * 服务端单请求仅 2 条 D1（COUNT+分页 SELECT），全量靠前端多请求，不爆 D1 预算。
 */
import { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { exportCsv, exportJson, getForums, type ExportKind } from '../api';
import type { AdminForumRow } from '../types';
import { useAdminT } from '../t';
import { OTHER_TABS } from '../tabs';
import { Alert, Button, Card, PageTitle, Select, TabBar } from '../ui';

const KINDS: ExportKind[] = ['users', 'threads', 'posts'];

function download(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function ExportPage() {
  const t = useAdminT();
  const [kind, setKind] = useState<ExportKind>('users');
  const [fmt, setFmt] = useState<'csv' | 'json'>('json');
  const [fid, setFid] = useState(0);
  const [busy, setBusy] = useState(false);
  const [flash, setFlash] = useState<{ tone: 'ok' | 'warn'; text: string } | null>(null);

  /* 版块清单（threads/posts 过滤；users 不用） */
  const forums = useQuery({ queryKey: ['admin', 'forums'], queryFn: getForums });
  const fidOptions = useMemo(() => {
    const list: AdminForumRow[] = forums.data?.forums ?? [];
    return [
      { value: '0', label: t('admin_export_all_forums', '全部版块') },
      ...list.map((f) => ({ value: String(f.fid), label: f.name })),
    ];
  }, [forums.data?.forums, t]);

  /* 全量 JSON 导出：分页循环直到 totalPage 走完，前端拼总下载 */
  const runExport = async () => {
    if (busy) return;
    setBusy(true);
    setFlash(null);
    const fidArg = kind === 'users' ? undefined : fid || undefined;
    try {
      if (fmt === 'csv') {
        const blob = await exportCsv(kind, fidArg ? { fid: fidArg } : {});
        download(blob, `freeidx-${kind}-p1.csv`);
        setFlash({ tone: 'ok', text: t('admin_export_done', '导出完成（{count} 行）', { count: '≤100' }) });
      } else {
        let page = 1;
        let totalPage = 1;
        let total = 0;
        let acc: Record<string, unknown>[] = [];
        let guard = 0;
        do {
          const r = await exportJson(kind, { fid: fidArg, page, size: 100 });
          total = r.total;
          totalPage = r.totalPage || 1;
          acc = acc.concat(r.list);
          page += 1;
          if (++guard > 100000) break; // 安全兜底（防 totalPage 异常循环）
        } while (page <= totalPage);
        const blob = new Blob([JSON.stringify(acc, null, 2)], { type: 'application/json' });
        download(blob, `freeidx-${kind}-all.json`);
        setFlash({ tone: 'ok', text: t('admin_export_done', '导出完成（{count} 行）', { count: total }) });
      }
    } catch {
      setFlash({ tone: 'warn', text: t('admin_export_failed', '导出失败') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_export', '数据导出')}</PageTitle>
      <TabBar active="export" items={OTHER_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      {flash && <Alert tone={flash.tone}>{flash.text}</Alert>}

      <Card>
        <p className="mb-4 text-sm text-muted">{t('admin_export_hint', '把用户/主题/回帖导出为 CSV 或 JSON。')}</p>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label id="export-kind-label" className="mb-1 block text-xs font-medium text-muted">{t('admin_export_users')}</label>
            <div role="group" aria-labelledby="export-kind-label" className="flex flex-wrap gap-2">
              {KINDS.map((k) => (
                <Button key={k} size="sm" variant={kind === k ? 'primary' : 'secondary'} onClick={() => setKind(k)}>
                  {k === 'users' ? t('admin_export_users', '用户') : k === 'threads' ? t('admin_export_threads', '主题') : t('admin_export_posts', '回帖')}
                </Button>
              ))}
            </div>
          </div>
          <div>
            <label id="export-format-label" className="mb-1 block text-xs font-medium text-muted">{t('admin_export_format', '格式')}</label>
            <div role="group" aria-labelledby="export-format-label" className="flex flex-wrap gap-2">
              {(['json', 'csv'] as const).map((f) => (
                <Button key={f} size="sm" variant={fmt === f ? 'primary' : 'secondary'} onClick={() => setFmt(f)}>
                  {f.toUpperCase()}
                </Button>
              ))}
            </div>
          </div>
          {kind !== 'users' && (
            <div>
              <label htmlFor="export-fid" className="mb-1 block text-xs font-medium text-muted">{t('admin_export_fid', '按版块过滤（可选）')}</label>
              <Select id="export-fid" value={String(fid)} onChange={(e) => setFid(Number(e.target.value))} className="w-full">
                {fidOptions.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </Select>
            </div>
          )}
        </div>
        <div className="mt-5">
          <Button loading={busy} onClick={() => void runExport()}>
            {t('admin_export_btn', '导出')} {fmt === 'csv' ? 'CSV' : 'JSON'}
          </Button>
        </div>
      </Card>
    </div>
  );
}
