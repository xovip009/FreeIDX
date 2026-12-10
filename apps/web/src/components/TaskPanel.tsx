/**
 * 每日任务面板（A2）：个人中心「每日任务」区。
 * 三项任务（发帖/回帖/签到）进度来自 GET /api/my/tasks，达标后按钮领取，幂等由后端 point_log.biz_key 保证。
 * 领取成功后失效 bootstrap（顶部积分即时更新）与本页查询。
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Code } from '@freeidx/shared';
import { ApiError, apiSend, claimDailyTask, getDailyTasks } from '../lib/api';
import { useT } from '../lib/i18n';
import { useAuth } from '../store/auth';
import { useAuthModal } from '../store/authModal';
import { Icon } from './icons';
import { Button, QueryErrorRow } from './ui';
import { Skeleton } from './Skeleton';

/** 任务 key → 中文文案键（i18n） */
const TASK_LABEL: Record<string, 'task_thread' | 'task_reply' | 'task_checkin'> = {
  thread: 'task_thread',
  reply: 'task_reply',
  checkin: 'task_checkin',
};

export function TaskPanel() {
  const t = useT();
  const qc = useQueryClient();
  const me = useAuth((s) => s.me);
  const ext = useAuth((s) => s.ext);
  const openAuth = useAuthModal((s) => s.openAuth);
  /** 签到插件停用则 /api/checkin 返回 404：不显示签到按钮，改为中性提示（不是失败态） */
  const checkinFlag = (ext?.checkin as { enabled?: boolean } | undefined)?.enabled;
  const checkinEnabled = checkinFlag === true;
  const checkinDisabled = checkinFlag === false;
  const q = useQuery({ queryKey: ['my', 'tasks'], queryFn: getDailyTasks, enabled: Boolean(me) });
  const [claimError, setClaimError] = useState<string | null>(null);
  /** bootstrap 与服务端开关短暂不一致时，由 404 兜底切成「未开启」提示而非红色失败 */
  const [checkinOff, setCheckinOff] = useState(false);

  const claim = useMutation({
    mutationFn: (key: string) => claimDailyTask(key),
    onMutate: () => setClaimError(null),
    onSuccess: () => {
      setClaimError(null);
      void qc.invalidateQueries({ queryKey: ['my', 'tasks'] });
      void useAuth.getState().load();
    },
    onError: (err: unknown) => {
      setClaimError(err instanceof Error ? err.message : t('operation_failed'));
      /* 失败后重取：服务端可能已发放但响应丢失，避免面板停在过期的「可领取」态 */
      void qc.invalidateQueries({ queryKey: ['my', 'tasks'] });
    },
  });

  /** 签到任务：未签到时直接在本页完成签到（与首页签到卡共用 ['checkin'] 缓存），随后即可领奖 */
  const checkin = useMutation({
    mutationFn: () => apiSend<{ checked: boolean; days: number }>('POST', '/api/checkin'),
    onMutate: () => setClaimError(null),
    onSuccess: () => {
      setClaimError(null);
      void qc.invalidateQueries({ queryKey: ['my', 'tasks'] });
      void qc.invalidateQueries({ queryKey: ['checkin'] });
      void useAuth.getState().load();
    },
    onError: (err: unknown) => {
      /* 插件停用是配置态而非操作失败：显示中性提示，避免误导成签到失败 */
      if (err instanceof ApiError && (err.code === Code.NOT_FOUND || err.code === 404)) {
        setCheckinOff(true);
      } else {
        setClaimError(err instanceof Error ? err.message : t('operation_failed'));
      }
      void qc.invalidateQueries({ queryKey: ['checkin'] });
    },
  });

  if (!me) {
    return (
      <div className="zh-card p-5 text-center text-sm text-lt-grey">
        <button type="button" className="text-brand underline" onClick={() => openAuth()}>{t('common_please_login')}</button>
      </div>
    );
  }
  if (q.isLoading) return <div className="space-y-2"><Skeleton /><Skeleton /><Skeleton /></div>;
  if (q.isError) return <QueryErrorRow message={t('task_load_failed')} onRetry={() => void q.refetch()} />;

  return (
    <div className="space-y-3">
      <p className="text-sm text-lt-grey">{t('task_desc')}</p>
      {claimError && <p className="text-xs text-destructive">{claimError}</p>}
      {(q.data?.list ?? []).map((item) => {
        const labelKey = TASK_LABEL[item.key] ?? 'task_thread';
        return (
          <div key={item.key} className="zh-card flex items-center justify-between gap-3 px-4 py-3">
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                <Icon name="star" className="size-4 text-brand" />
                {t(labelKey)}
              </div>
              <div className="mt-1 text-xs text-lt-grey">
                {t('task_progress', { done: item.progress, target: item.target })} · {t('task_reward', { n: item.reward })}
              </div>
            </div>
            {/* 签到任务未完成时给出就地签到按钮；插件停用则显示中性提示（非失败按钮），其余任务保持仅领奖 */}
            {item.key === 'checkin' && !item.done && (checkinDisabled || checkinOff) ? (
              <span className="shrink-0 rounded-full bg-lt-soft px-2.5 py-1 text-xs text-lt-grey">
                {t('checkin_off_tip')}
              </span>
            ) : item.key === 'checkin' && !item.done && checkinEnabled ? (
              <Button size="sm" disabled={checkin.isPending} onClick={() => checkin.mutate()}>
                {t('checkin_btn')}
              </Button>
            ) : (
              <Button
                size="sm"
                disabled={!item.done || item.claimed || claim.isPending}
                onClick={() => claim.mutate(item.key)}
              >
                {item.claimed ? t('task_claimed') : item.done ? t('task_claim') : t('task_ongoing')}
              </Button>
            )}
          </div>
        );
      })}
    </div>
  );
}
