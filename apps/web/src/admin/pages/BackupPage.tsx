/**
 * E1 备份/恢复入口：D1 全库导出依赖 wrangler CLI（本地/CI 有 CF 凭证的环境），
 * Worker 运行时无子进程/文件系统，无法直接触发。这里给出可复制的命令与操作步骤，
 * 让站长在后台一眼找到正确做法，而不是去翻脚本源码。
 */
import { useAdminT } from '../t';
import { OTHER_TABS } from '../tabs';
import { Button, Card, PageTitle, TabBar } from '../ui';

function CodeRow({ text, onCopy, label }: { text: string; onCopy: (s: string) => void; label: string }) {
  return (
    <div className="flex items-center gap-2 rounded border border-line-soft bg-lt-soft px-3 py-2">
      <code className="min-w-0 flex-1 overflow-x-auto whitespace-nowrap font-mono text-xs">{text}</code>
      <Button size="sm" variant="secondary" onClick={() => onCopy(text)}>{label}</Button>
    </div>
  );
}

export function BackupPage() {
  const t = useAdminT();
  const copy = (text: string) => {
    void navigator.clipboard?.writeText(text);
  };
  return (
    <div className="space-y-3">
      <PageTitle>{t('admin_backup_title', '备份与恢复')}</PageTitle>
      <TabBar active="backup" items={OTHER_TABS.map((x) => ({ k: x.k, to: x.to, text: t(x.textKey, x.fallback) }))} />
      <Card>
        <div className="space-y-4 p-4 text-sm">
          <p className="text-xs text-muted">
            {t('admin_backup_hint', 'D1 全库备份需在有 Cloudflare 凭证的本地/CI 环境执行 wrangler 命令；Worker 内无法直接导出整库。')}
          </p>
          <div>
            <h2 className="mb-1 font-medium">{t('admin_backup_export', '导出备份')}</h2>
            <CodeRow text="pnpm backup:d1" onCopy={copy} label={t('admin_backup_copy', '复制')} />
          </div>
          <div>
            <h2 className="mb-1 font-medium">{t('admin_backup_restore', '恢复备份')}</h2>
            <CodeRow text="pnpm restore:d1 backups/d1/xxx.sql" onCopy={copy} label={t('admin_backup_copy', '复制')} />
            <p className="mt-1 text-xs text-muted">{t('admin_backup_restore_warn', '恢复会覆盖线上数据，请务必先在测试环境验证备份文件。')}</p>
          </div>
          <div>
            <h2 className="mb-1 font-medium">{t('admin_backup_schedule', '定期备份建议')}</h2>
            <p className="text-xs text-muted">{t('admin_backup_schedule_hint', '建议用 CI cron 每天调用 pnpm backup:d1，产物上传对象存储并设置保留期。')}</p>
          </div>
        </div>
      </Card>
    </div>
  );
}
