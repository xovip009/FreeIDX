/**
 * 图片灯箱：帖子正文图片点击后全屏遮罩大图查看。
 *  - src=null 关闭；ESC / 点击遮罩 / 关闭按钮均可关闭；
 *  - 打开时锁定 body 滚动；复用 modal-fade / xn-pop-in 动画；
 *  - 以 portal 渲染到 body，避免被主题容器裁剪。
 */
import { useEffect } from 'react';
import { createPortal } from 'react-dom';
import { useT } from '../lib/i18n';
import { Icon } from './icons';

export function Lightbox({ src, onClose }: { src: string | null; onClose: () => void }) {
  const t = useT();
  useEffect(() => {
    if (!src) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = '';
    };
  }, [src, onClose]);

  if (!src) return null;

  return createPortal(
    <div
      className="modal-fade fixed inset-0 z-[60] flex items-center justify-center bg-black/90 p-4"
      role="dialog"
      aria-label={t('close')}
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
        alt=""
        className="xn-pop-in max-h-[92vh] max-w-[92vw] rounded-[4px] object-contain"
        onClick={(e) => e.stopPropagation()}
      />
    </div>,
    document.body,
  );
}
