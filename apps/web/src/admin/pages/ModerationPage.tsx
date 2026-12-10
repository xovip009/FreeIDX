/**
 * B3 内容治理（后台）：举报处理队列 + B2 结构化敏感词库 CRUD + 命中日志。
 * 举报 status：0 待处理 / 1 已通过 / 2 已驳回；处理写 bbs_report.handle_*。
 * 敏感词存 bbs_sensitive_word，写后同步 bbs_kv.mod_words（写侧闸门 modules/write/core.ts 读它）。
 */
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useSearchParams } from 'react-router';
import {
  createSensitiveWord, deleteSensitiveWord, getAdminReports, getSensitiveHits, getSensitiveWords,
  handleReport, updateSensitiveWord,
} from '../api';
import { useAdminT } from '../t';
import { fmtDate } from '../../lib/api';
import { OTHER_TABS } from '../tabs';
import { AdminPagination, Button, Card, ConfirmModal, ErrorState, Input, PageTitle, TabBar, Table } from '../ui';

export function ModerationPage() {
  const t = useAdminT();
  const qc = useQueryClient();
  const [sp] = useSearchParams();
  const page = Math.max(1, Number(sp.get('page') ?? 1) || 1);
  const hitPage = Math.max(1, Number(sp.get('hitPage') ?? 1) || 1);
  const [status, setStatus] = useState(0);
  const [note, setNote] = useState<Record<number, string>>({});
  const [msg, setMsg] = useState('');
  /** 待删除敏感词（含词内容）：删除会同步重建写侧拦截词库，必须二次确认 */
  const [deletingWord, setDeletingWord] = useState<{ id: number; word: string } | null>(null);

  /* 词库查询/维护 */
  const [wordQ, setWordQ] = useState('');
  const [newWord, setNewWord] = useState('');
  const [newNote, setNewNote] = useState('');
  const words = useQuery({
    queryKey: ['admin', 'moderation', 'words2', wordQ, page],
    queryFn: () => getSensitiveWords({ q: wordQ, page, size: 20 }),
    placeholderData: keepPreviousData,
  });
  const hits = useQuery({
    queryKey: ['admin', 'moderation', 'hits', hitPage],
    queryFn: () => getSensitiveHits({ page: hitPage, size: 20 }),
    placeholderData: keepPreviousData,
  });
  const reports = useQuery({
    queryKey: ['admin', 'moderation', 'reports', status],
    queryFn: () => getAdminReports({ status, size: 50 }),
  });

  const invalidateWords = () => void qc.invalidateQueries({ queryKey: ['admin', 'moderation', 'words2'] });
  const doHandle = useMutation({
    mutationFn: (v: { id: number; status: 1 | 2 }) => handleReport(v.id, { status: v.status, note: note[v.id] ?? '' }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['admin', 'moderation', 'reports'] }); setMsg(t('admin_moderation_handled', '已处理')); },
  });
  const doCreate = useMutation({
    mutationFn: () => createSensitiveWord({ word: newWord, note: newNote }),
    onSuccess: () => { setNewWord(''); setNewNote(''); setMsg(t('admin_moderation_word_added', '敏感词已添加')); invalidateWords(); },
    onError: () => setMsg(t('operation_failed', '操作失败')),
  });
  const doToggle = useMutation({
    mutationFn: (v: { id: number; enabled: 0 | 1 }) => updateSensitiveWord(v.id, { enabled: v.enabled }),
    onSuccess: invalidateWords,
  });
  const doDelete = useMutation({
    mutationFn: (id: number) => deleteSensitiveWord(id),
    onSuccess: () => { setMsg(t('admin_moderation_word_removed', '敏感词已删除')); invalidateWords(); },
  });

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_moderation', '内容治理')}</PageTitle>
      <TabBar active="moderation" items={OTHER_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      {msg && <p className="text-sm text-brand">{msg}</p>}

      <Card title={t('admin_moderation_reports', '举报处理')}>
        <div className="mb-3 flex gap-2">
          {([0, 1, 2] as const).map((s) => (
            <Button key={s} size="sm" variant={status === s ? 'primary' : 'secondary'} onClick={() => setStatus(s)}>
              {s === 0 ? t('admin_moderation_pending', '待处理') : s === 1 ? t('admin_moderation_accepted', '已通过') : t('admin_moderation_rejected', '已驳回')}
            </Button>
          ))}
        </div>
        {reports.isError && <ErrorState error={reports.error} />}
        <Table
          head={['ID', t('username', '用户名'), t('subject', '主题'), t('reason', '理由'), t('operation', '操作')]}
          minWidth="min-w-[720px]"
        >
          {(reports.data?.list ?? []).map((r) => (
            <tr key={r.id} className="border-b border-line-soft">
              <td className="py-2 text-center tabular-nums">{r.id}</td>
              <td className="py-2 text-xs">{r.reporter || `#${r.uid}`}</td>
              <td className="py-2 text-xs">
                <a className="text-brand hover:underline" href={`/thread/${r.tid}`} target="_blank" rel="noreferrer">#{r.tid}{r.pid ? `-${r.pid}` : ''}</a>
              </td>
              <td className="py-2 text-xs">{r.reason}</td>
              <td className="py-2">
                <div className="flex flex-wrap items-center gap-1">
                  {status === 0 && (
                    <>
                      <input
                        className="h-7 w-28 rounded border border-line bg-background px-2 text-xs"
                        placeholder={t('admin_moderation_note', '处理备注')}
                        value={note[r.id] ?? ''}
                        onChange={(e) => setNote((s) => ({ ...s, [r.id]: e.target.value }))}
                      />
                      <Button size="sm" variant="danger" loading={doHandle.isPending} onClick={() => doHandle.mutate({ id: r.id, status: 1 })}>
                        {t('admin_moderation_accept', '通过')}
                      </Button>
                      <Button size="sm" variant="secondary" loading={doHandle.isPending} onClick={() => doHandle.mutate({ id: r.id, status: 2 })}>
                        {t('admin_moderation_reject', '驳回')}
                      </Button>
                    </>
                  )}
                  {status !== 0 && <span className="text-xs text-muted">{r.handle_note || fmtDate(r.handle_date)}</span>}
                </div>
              </td>
            </tr>
          ))}
        </Table>
        {reports.data && reports.data.list.length === 0 && <p className="py-6 text-center text-sm text-muted">{t('no_data', '暂无数据')}</p>}
      </Card>

      <Card title={t('admin_moderation_words', '敏感词')}>
        <p className="mb-2 text-xs text-muted">{t('admin_moderation_words_hint', '命中即拦截发帖/回帖；启停与级别即时生效，管理员与版主不受限制。')}</p>
        <div className="mb-3 flex flex-wrap items-end gap-2">
          <label className="text-xs">{t('admin_moderation_word_search', '搜索词')}
            <Input className="mt-1 w-40" value={wordQ} onChange={(e) => setWordQ(e.target.value)} placeholder={t('search', '搜索')} />
          </label>
          <label className="text-xs">{t('admin_moderation_word_add', '新增敏感词')}
            <Input className="mt-1 w-40" value={newWord} onChange={(e) => setNewWord(e.target.value)} />
          </label>
          <label className="text-xs">{t('admin_moderation_word_note', '备注')}
            <Input className="mt-1 w-48" value={newNote} onChange={(e) => setNewNote(e.target.value)} />
          </label>
          <Button size="sm" loading={doCreate.isPending} disabled={!newWord.trim()} onClick={() => doCreate.mutate()}>
            {t('submit', '提交')}
          </Button>
        </div>
        {words.isError && <ErrorState error={words.error} />}
        <Table
          head={['ID', t('admin_moderation_word_word', '敏感词'), t('admin_moderation_word_note', '备注'), t('admin_moderation_word_level', '级别'), t('admin_staff_status', '状态'), t('operation', '操作')]}
          minWidth="min-w-[640px]"
        >
          {(words.data?.list ?? []).map((w) => (
            <tr key={w.id} className="border-b border-line-soft">
              <td className="py-2 text-center text-xs tabular-nums">{w.id}</td>
              <td className="py-2 text-xs">{w.word}</td>
              <td className="py-2 text-xs text-muted">{w.note || '-'}</td>
              <td className="py-2 text-xs tabular-nums">{w.level === 2 ? t('admin_moderation_word_high', '严格') : t('admin_moderation_word_normal', '普通')}</td>
              <td className="py-2 text-xs">{Number(w.enabled) === 1 ? t('admin_staff_enabled', '启用') : t('admin_staff_disabled', '停用')}</td>
              <td className="py-2">
                <Button size="sm" variant="default" onClick={() => doToggle.mutate({ id: w.id, enabled: Number(w.enabled) === 1 ? 0 : 1 })}>
                  {Number(w.enabled) === 1 ? t('admin_staff_disable', '停用') : t('admin_staff_enable', '启用')}
                </Button>
                <Button size="sm" variant="default" onClick={() => setDeletingWord({ id: w.id, word: w.word })}>{t('delete', '删除')}</Button>
              </td>
            </tr>
          ))}
        </Table>
        {words.data && words.data.list.length === 0 && <p className="py-6 text-center text-sm text-muted">{t('no_data', '暂无数据')}</p>}
        <div className="mt-3"><AdminPagination page={page} totalPage={words.data?.totalPage ?? 1} href={(p) => `/admin/moderation?page=${p}&hitPage=${hitPage}`} /></div>
      </Card>

      <Card title={t('admin_moderation_word_hits', '命中日志')}>
        {hits.isError && <ErrorState error={hits.error} />}
        <Table
          head={[t('admin_moderation_word_word', '敏感词'), t('username', '用户名'), t('admin_moderation_word_scene', '场景'), t('subject', '主题'), t('admin_workbench_time', '时间')]}
          minWidth="min-w-[600px]"
        >
          {(hits.data?.list ?? []).map((h) => (
            <tr key={h.id} className="border-b border-line-soft text-xs">
              <td className="py-2">{h.word}</td>
              <td className="py-2 tabular-nums">{h.uid || '-'}</td>
              <td className="py-2">{h.scene || '-'}</td>
              <td className="py-2 tabular-nums">{h.tid || '-'}</td>
              <td className="py-2 text-muted">{fmtDate(h.create_date)}</td>
            </tr>
          ))}
        </Table>
        {hits.data && hits.data.list.length === 0 && <p className="py-6 text-center text-sm text-muted">{t('no_data', '暂无数据')}</p>}
        <div className="mt-3"><AdminPagination page={hitPage} totalPage={hits.data?.totalPage ?? 1} href={(p) => `/admin/moderation?page=${page}&hitPage=${p}`} /></div>
      </Card>

      <ConfirmModal
        open={deletingWord !== null}
        loading={doDelete.isPending}
        text={`${t('admin_moderation_word_word', '敏感词')}「${deletingWord?.word ?? ''}」 · ${t('confirm_delete_q', '确定删除？')}`}
        onConfirm={() => {
          if (!deletingWord) return;
          const id = deletingWord.id;
          setDeletingWord(null);
          doDelete.mutate(id);
        }}
        onCancel={() => setDeletingWord(null)}
      />
    </div>
  );
}
