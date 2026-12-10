/**
 * A1 草稿历史版本下拉：从云端 history 中选一个版本回填表单。
 * 只展示时间与序号（服务端公开/私有端点均不暴露数值明细给非本人），选中即回调 payload 交由调用方解析。
 */
import { useState } from 'react';
import { useT } from '../lib/i18n';

export interface DraftHistoryItem {
  id: number;
  payload: string;
  savedAt: number;
}

export function DraftHistorySelect({
  items,
  onPick,
}: {
  items: DraftHistoryItem[];
  onPick: (item: DraftHistoryItem) => void;
}) {
  const t = useT();
  const [sel, setSel] = useState(0);
  if (items.length === 0) return null;
  return (
    <select
      aria-label={t('draft_history')}
      value={sel}
      onChange={(e) => {
        const idx = Number(e.target.value);
        setSel(idx);
        const picked = idx > 0 ? items[idx - 1] : undefined;
        if (picked) onPick(picked);
      }}
      className="ml-2 h-6 rounded border border-line bg-card px-1 text-xs text-lt-grey outline-none focus:border-brand"
    >
      <option value={0}>{t('draft_history')}</option>
      {items.map((h, i) => (
        <option key={h.id} value={i + 1}>
          #{i + 1} · {new Date(h.savedAt).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })}
        </option>
      ))}
    </select>
  );
}
