/**
 * A1 私信会话面板：左列会话（对方 uid + 摘要 + 未读），右列消息气泡 + 回复框。
 * 消息本体是服务端生成的受限 HTML（用户输入已转义），此处仅按 outgoing 决定气泡方向。
 */
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchPmConversations, fetchPmMessages, sendPmThread, fmtDate } from '../lib/api';
import { useT } from '../lib/i18n';
import { Button, QueryErrorRow } from './ui';

export function PmConversations() {
  const t = useT();
  const qc = useQueryClient();
  const [cid, setCid] = useState(0);
  const [text, setText] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const convs = useQuery({ queryKey: ['pm-conversations'], queryFn: fetchPmConversations });
  const msgs = useQuery({ queryKey: ['pm-messages', cid], queryFn: () => fetchPmMessages(cid), enabled: cid > 0 });
  const send = useMutation({
    mutationFn: () => sendPmThread(cid, text),
    onMutate: () => setSendError(null),
    onSuccess: () => {
      setText('');
      setSendError(null);
      void qc.invalidateQueries({ queryKey: ['pm-messages', cid] });
      void qc.invalidateQueries({ queryKey: ['pm-conversations'] });
    },
    onError: (err: unknown) => setSendError(err instanceof Error ? err.message : t('operation_failed')),
  });

  // 首次加载自动选第一条会话
  useEffect(() => {
    if (!cid && (convs.data?.list.length ?? 0) > 0) setCid(convs.data!.list[0]!.cid);
  }, [cid, convs.data]);

  /* 会话列表加载失败：显式错误 + 原地重试，不再把失败当成「暂无数据」 */
  if (convs.isError) {
    return (
      <QueryErrorRow
        message={t('operation_failed')}
        onRetry={() => void convs.refetch()}
        retrying={convs.isRefetching}
      />
    );
  }

  return (
    <div className="grid gap-3 md:grid-cols-[180px_1fr]">
      <div className="flex flex-col gap-1 border-r border-line-soft pr-2">
        {(convs.data?.list ?? []).map((c) => (
          <button
            key={c.cid}
            type="button"
            onClick={() => setCid(c.cid)}
            className={`flex flex-col items-start rounded border px-2 py-1.5 text-left text-xs ${cid === c.cid ? 'border-brand bg-brand/10' : 'border-transparent hover:bg-muted'}`}
          >
            <span className="font-medium">#{c.peer}{c.unread > 0 && <span className="ml-1 rounded-full bg-brand px-1.5 text-white">{c.unread}</span>}</span>
            <span className="w-full truncate text-muted-foreground">{c.summary || t('no_data')}</span>
          </button>
        ))}
        {(convs.data?.list.length ?? 0) === 0 && <p className="py-4 text-center text-xs text-muted-foreground">{t('no_data')}</p>}
      </div>
      <div className="min-w-0">
        {cid > 0 ? (
          <>
            <div className="flex max-h-72 flex-col gap-2 overflow-y-auto rounded border border-line-soft p-2">
              {(msgs.data?.list ?? []).slice().reverse().map((m) => (
                <div key={m.nid} className={`max-w-[85%] rounded-lg px-3 py-2 text-sm ${m.outgoing ? 'ml-auto bg-brand text-white' : 'bg-muted'}`}>
                  <div className="prose prose-sm max-w-none" dangerouslySetInnerHTML={{ __html: m.message }} />
                  <div className="mt-1 text-[10px] opacity-70">{fmtDate(m.date)}</div>
                </div>
              ))}
            </div>
            <div className="mt-2 flex flex-col gap-2">
              <textarea rows={2} value={text} onChange={(e: React.ChangeEvent<HTMLTextAreaElement>) => setText(e.target.value)} placeholder={t('pm_placeholder')} className="w-full rounded border border-border bg-background px-2 py-1.5 text-sm" />
              {sendError && <p className="text-xs text-destructive">{sendError}</p>}
              <div className="flex justify-end">
                <Button size="sm" variant="primary" loading={send.isPending} disabled={!text.trim()} onClick={() => send.mutate()}>
                  {t('send')}
                </Button>
              </div>
            </div>
          </>
        ) : (
          <p className="py-8 text-center text-sm text-muted-foreground">{t('pm_select_hint')}</p>
        )}
      </div>
    </div>
  );
}
