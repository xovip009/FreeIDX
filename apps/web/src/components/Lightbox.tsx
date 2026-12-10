/**
 * 图片灯箱：帖子正文图片点击后全屏遮罩大图查看。
 *  - src=null 关闭；ESC / 点击遮罩 / 关闭按钮均可关闭；
 *  - 打开时锁定 body 滚动；复用 modal-fade / xn-pop-in 动画；
 *  - 遮罩行为（ESC / 滚动锁恢复原值 / Tab 陷阱 / 焦点归还）统一走 useOverlay，
 *    不再手写 overflow，避免关闭时把别的遮罩的滚动锁一起清掉；
 *  - 以 portal 渲染到 body，避免被主题容器裁剪。
 */
import { useRef } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../lib/i18n';
import { useOverlay } from '../hooks/useOverlay';
import { Icon } from './icons';

export function Lightbox({ src, alt, onClose }: { src: string | null; alt?: string; onClose: () => void }) {
  const t = useT();
  const panelRef = useRef<HTMLDivElement>(null);
  // 面板内所有可聚焦元素（关闭按钮，以及后续可能加的左右切换按钮）都会被焦点陷阱纳入
  useOverlay(Boolean(src), onClose, panelRef);

  if (!src) return null;

  return createPortal(
    <div
      ref={panelRef}
      className="modal-fade fixed inset-0 z-[60] flex items-center justify-center bg-black/90 p-4"
      role="dialog"
      aria-label={alt || t('close')}
      onClick={onClose}
    >
      <button
        type="button"
        className="absolute right-4 top-4 flex size-10 items-center justify-center rounded-full bg-white/10 text-white transition-colors hover:bg-white/20"
        aria-label={t('close')}
        title={t('close')}
        onClick={onClose}
      >
        <Icon name="close" className="size-5" />
      </button>
      <img
        src={src}
        alt={alt ?? ''}
        className="xn-pop-in max-h-[92vh] max-w-[92vw] rounded-[4px] object-contain"
        onClick={(e) => e.stopPropagation()}
      />
    </div>,
    document.body,
  );
}
