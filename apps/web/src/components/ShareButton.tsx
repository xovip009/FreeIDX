/**
 * A1 原生分享按钮：Web Share API 优先，降级复制链接。
 *
 * 逻辑（能力判定 / payload 构造 / 结果文案）全在 shared/share.ts 纯函数，本组件只做副作用：
 *  - navigator.share 可用 → 调原生面板；AbortError（用户取消）不提示失败；
 *  - 否则 navigator.clipboard.writeText 复制链接（安全上下文）；
 *  - 两者都无 → 提示不支持。
 * 反馈用按钮图标短暂切换（项目无 toast 机制），与代码块复制按钮同口径，零新依赖。
 */
import { useEffect, useRef, useState } from 'react';
import {
  buildSharePayload,
  pickShareStrategy,
  shareOutcomeKey,
  type ShareOutcome,
} from '@freeidx/shared';
import { useT } from '../lib/i18n';
import { Icon, type IconName } from './icons';
import { cx } from './ui';

interface ShareButtonProps {
  /** 主题标题（分享标题与文本主体） */
  subject: string;
  /** 站点名（标题回落 + 文本落款） */
  siteName?: string;
  /** 按钮样式：bar=悬浮工具栏大图标 / inline=面包屑小图标 */
  variant?: 'bar' | 'inline';
  className?: string;
}

export function ShareButton({ subject, siteName = 'FreeIDX', variant = 'inline', className }: ShareButtonProps) {
  const t = useT();
  const [outcome, setOutcome] = useState<ShareOutcome | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const flash = (o: ShareOutcome) => {
    setOutcome(o);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setOutcome(null), 1800);
  };

  const onShare = async () => {
    const payload = buildSharePayload({
      title: subject,
      fallbackTitle: siteName,
      text: subject ? `${subject} - ${siteName}` : siteName,
      url: typeof location !== 'undefined' ? location.href : undefined,
    });
    const nav = typeof navigator !== 'undefined' ? navigator : undefined;
    const strategy = pickShareStrategy({
      canShare: typeof nav?.share === 'function',
      canCopy: typeof nav?.clipboard?.writeText === 'function',
    });

    if (strategy === 'native') {
      try {
        await nav!.share(payload as ShareData);
        flash('shared');
      } catch (e) {
        // 用户主动取消是常态，不提示；其余错误（如权限）降级复制
        if (e instanceof DOMException && e.name === 'AbortError') {
          flash('cancelled');
          return;
        }
        if (typeof nav?.clipboard?.writeText === 'function') {
          try {
            await nav.clipboard.writeText(payload.url ?? payload.text);
            flash('copied');
            return;
          } catch { /* 落到 unsupported */ }
        }
        flash('unsupported');
      }
      return;
    }
    if (strategy === 'copy') {
      try {
        await nav!.clipboard.writeText(payload.url ?? payload.text);
        flash('copied');
      } catch {
        flash('unsupported');
      }
      return;
    }
    flash('unsupported');
  };

  const msgKey = outcome ? shareOutcomeKey(outcome) : '';
  // 结果文案 key 来自纯函数（string），此处断言为 t() 的键类型：这些 key 已由 i18n 脚本写入 10 语并生成类型。
  const label = msgKey ? t(msgKey as Parameters<typeof t>[0]) : t('share');
  const icon: IconName = outcome === 'shared' || outcome === 'copied' ? 'check' : 'forward';

  if (variant === 'bar') {
    return (
      <button
        type="button"
        className={cx('flex flex-col items-center gap-1.5', className)}
        title={label}
        aria-label={label}
        onClick={() => void onShare()}
      >
        <span className="grid size-11 place-items-center rounded-full bg-lt-soft text-lt-grey transition-colors hover:text-brand">
          <Icon name={icon} className="size-[25px]" />
        </span>
        <span className="text-[11px] text-lt-grey">{label}</span>
      </button>
    );
  }

  return (
    <button
      type="button"
      className={cx('flex items-center gap-1 transition-colors hover:text-brand', className)}
      title={label}
      aria-label={label}
      onClick={() => void onShare()}
    >
      <Icon name={icon} className="size-3.5" />
      <span className="hidden sm:inline">{label}</span>
    </button>
  );
}
