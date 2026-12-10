/**
 * B3 后台角色管理：超级管理员/超级版主可为用户授予 moderator（版主，按版块）/ops（运营）/super（超级版主）。
 * gid=1 超管天然全站，不入库。授权需二次确认目标 uid 与版块。
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { getStaffList, grantStaff, revokeStaff, toggleStaff, type StaffRow } from '../api';
import { useAdminT } from '../t';
import { USER_TABS } from '../tabs';
import { Alert, Button, Card, ConfirmModal, ErrorState, Input, PageTitle, TabBar } from '../ui';

const fmtTime = (sec: number) => (sec ? new Date(sec * 1000).toLocaleString('zh-CN') : '-');

/** 待确认的角色操作：复述 uid + role + fid，防止空 UID 被抬成 1 或误授错版块 */
type StaffConfirm =
  | { kind: 'grant'; uid: number; role: string; fid: number }
  | { kind: 'revoke'; id: number; uid: number; role: string; fid: number }
  | { kind: 'toggle'; id: number; status: 0 | 1; uid: number; role: string; fid: number };

export function StaffPage() {
  const t = useAdminT();
  const qc = useQueryClient();
  const q = useQuery({ queryKey: ['admin', 'staff'], queryFn: getStaffList });
  const [uid, setUid] = useState('');
  const [role, setRole] = useState('moderator');
  const [fid, setFid] = useState('');
  const [msg, setMsg] = useState('');
  const [confirming, setConfirming] = useState<StaffConfirm | null>(null);
  const uidNum = Number(uid);
  const validUid = uid.trim() !== '' && Number.isInteger(uidNum) && uidNum > 0;

  const grant = useMutation({
    mutationFn: () => grantStaff({ uid: uidNum, role, fid: Number(fid) || 0 }),
    onSuccess: (d) => {
      /* 重复授权不再静默报「成功」：后端回 duplicate=true，前端明确告知未做改动 */
      setMsg(d.duplicate ? t('admin_no_changes_to_save', '该授权已存在，未重复添加') : t('admin_staff_saved', '授权成功'));
      void qc.invalidateQueries({ queryKey: ['admin', 'staff'] });
    },
    onError: () => setMsg(t('operation_failed', '操作失败')),
  });
  const revoke = useMutation({
    mutationFn: (id: number) => revokeStaff(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'staff'] }),
  });
  const toggle = useMutation({
    mutationFn: (v: { id: number; status: 0 | 1 }) => toggleStaff(v.id, v.status),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'staff'] }),
  });

  const confirmActionText = confirming
    ? confirming.kind === 'grant'
      ? t('admin_staff_grant', '新增授权')
      : confirming.kind === 'revoke'
        ? t('delete', '删除')
        : confirming.status === 1
          ? t('admin_staff_disable', '停用')
          : t('admin_staff_enable', '启用')
    : '';

  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_staff_title', '后台角色')}</PageTitle>
      <TabBar active="staff" items={USER_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      {msg && <Alert tone="ok">{msg}</Alert>}
      {q.isError && <ErrorState error={q.error} />}
      <Card title={t('admin_staff_grant', '新增授权')}>
        <div className="flex flex-wrap items-end gap-3 p-4">
          <label className="text-sm">UID <Input className="mt-1 w-28" value={uid} onChange={(e) => setUid(e.target.value)} /></label>
          <label className="text-sm">{t('admin_staff_role', '角色')}
            <select className="mt-1 block h-9 rounded border border-line px-2 text-sm" value={role} onChange={(e) => setRole(e.target.value)}>
              <option value="moderator">{t('admin_staff_moderator', '版主')}</option>
              <option value="ops">{t('admin_staff_ops', '运营')}</option>
              <option value="super">{t('admin_staff_super', '超级版主')}</option>
            </select>
          </label>
          <label className="text-sm">{t('admin_staff_forum', '版块 ID（0=全站）')} <Input className="mt-1 w-28" value={fid} onChange={(e) => setFid(e.target.value)} /></label>
          <Button size="sm" loading={grant.isPending} disabled={!validUid} onClick={() => setConfirming({ kind: 'grant', uid: uidNum, role, fid: Number(fid) || 0 })}>
            {t('admin_staff_grant', '新增授权')}
          </Button>
        </div>
      </Card>
      <Card>
        <div className="overflow-x-auto p-4">
          <table className="w-full min-w-[640px] text-sm">
            <thead><tr className="border-b border-line-soft text-left text-xs text-muted">
              <th className="py-2">#</th><th className="py-2">UID</th><th className="py-2">{t('admin_staff_role', '角色')}</th>
              <th className="py-2">{t('admin_staff_forum', '版块')}</th><th className="py-2">{t('admin_staff_status', '状态')}</th>
              <th className="py-2">{t('admin_staff_time', '授权时间')}</th><th className="py-2">{t('admin_staff_ops', '操作')}</th>
            </tr></thead>
            <tbody>
              {(q.data?.list ?? []).map((r: StaffRow) => (
                <tr key={r.id} className="border-b border-line-soft/60 last:border-0">
                  <td className="py-2 text-muted-2">{r.id}</td>
                  <td className="py-2">{r.uid} {r.username ? `(${r.username})` : ''}</td>
                  <td className="py-2">{r.role}</td>
                  <td className="py-2 tabular-nums">{r.fid || t('admin_staff_all', '全站')}</td>
                  <td className="py-2">{Number(r.status) === 1 ? t('admin_staff_enabled', '启用') : t('admin_staff_disabled', '停用')}</td>
                  <td className="py-2 text-xs text-muted">{fmtTime(r.create_date)}</td>
                  <td className="py-2">
                    <Button
                      size="sm"
                      variant="default"
                      onClick={() => setConfirming({ kind: 'toggle', id: r.id, status: Number(r.status) === 1 ? 0 : 1, uid: r.uid, role: r.role, fid: r.fid })}
                    >
                      {Number(r.status) === 1 ? t('admin_staff_disable', '停用') : t('admin_staff_enable', '启用')}
                    </Button>
                    <Button size="sm" variant="default" onClick={() => setConfirming({ kind: 'revoke', id: r.id, uid: r.uid, role: r.role, fid: r.fid })}>
                      {t('delete', '删除')}
                    </Button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>

      <ConfirmModal
        open={confirming !== null}
        loading={grant.isPending || revoke.isPending || toggle.isPending}
        text={
          confirming
            ? `${confirmActionText} · UID ${confirming.uid} · ${t('admin_staff_role', '角色')} ${confirming.role} · ${t('admin_staff_forum', '版块 ID（0=全站）')} ${confirming.fid || t('admin_staff_all', '全站')} · ${t('confirm', '确定')}`
            : ''
        }
        onConfirm={() => {
          const a = confirming;
          setConfirming(null);
          if (!a) return;
          if (a.kind === 'grant') grant.mutate();
          else if (a.kind === 'revoke') revoke.mutate(a.id);
          else toggle.mutate({ id: a.id, status: a.status });
        }}
        onCancel={() => setConfirming(null)}
      />
    </div>
  );
}
