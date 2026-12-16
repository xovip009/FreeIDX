/**
 * 存量正文图片的显示层水印。
 *
 * 上传时的 canvas 水印只覆盖开启后新传的图；存量附件已落 R2，Workers 无图像编解码器，
 * 服务端无法批量重编码。这里在渲染层给 .post-body 里的图片套一层带 data-wm 的 span，
 * 用 CSS ::after 画同款右下角半透明底白字，让存量内容在站内的展示效果与新图一致。
 *
 * 与 dangerouslySetInnerHTML 共存：React 只在 html 串变化时整体替换 innerHTML，
 * MutationObserver 负责在新节点插入后重新包裹；检查 class 保证幂等，不会出现嵌套。
 */
import { useEffect } from 'react';
import { useAuth } from '../store/auth';
import { useLight } from '../store/theme';
import { observeTick } from '../lib/ui-watchdog';
import {
  registerEnhancer,
  isEnhancePaused,
  withEnhancePaused,
  hasAddedMatching,
} from '../lib/dom-enhance-guard';

export function DisplayWatermark() {
  const { imageWatermark, imageWatermarkText } = useLight();
  const siteName = useAuth((s) => s.setting?.sitename);
  const text = imageWatermark ? imageWatermarkText.trim() || siteName || 'FreeIDX' : '';

  useEffect(() => {
    let raf = 0;
    /* C1：Composer 的 TipTap 编辑区也带 post-body；给 ProseMirror 节点套 span 会破坏
       光标/撤销/删图。C2：上传时已把水印烤进文件的图片带 ?wm=1 标记，不再叠显示层。 */
    const isEditor = (el: Element | null) =>
      !!el?.closest('[contenteditable="true"], .tiptap, [data-watermark-skip]');
    const skipImage = (img: HTMLImageElement) =>
      isEditor(img) || img.classList.contains('em_icon') || /[?&]wm=1(?:&|$)/.test(img.getAttribute('src') ?? '');

    /* 所有 DOM 改动放进统一静默窗口：本组件插 span/设属性产生的变更，
       对 code-block 等所有增强 observer 一律不可见，彻底切断跨观察器 ping-pong。 */
    const apply = () =>
      withEnhancePaused(() => {
        raf = 0;
        if (text) {
          document.querySelectorAll<HTMLImageElement>('.post-body img').forEach((img) => {
            if (skipImage(img)) return;
            const parent = img.parentElement;
            if (!parent || parent.classList.contains('wm-img')) return;
            const wrap = document.createElement('span');
            wrap.className = 'wm-img';
            parent.insertBefore(wrap, img);
            wrap.appendChild(img);
          });
        }
        /* 配置改文字即时同步；关闭开关时还原 DOM，避免旧水印留在页面上 */
        document.querySelectorAll<HTMLElement>('.post-body .wm-img').forEach((wrap) => {
          if (text) {
            wrap.setAttribute('data-wm', text);
            return;
          }
          const img = wrap.querySelector('img');
          if (img) wrap.replaceWith(img);
          else wrap.remove();
        });
      });
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(apply);
    };
    schedule();
    /* 精过滤：只对正文区域「新增了图片」的变更重扫。
       扩展注入的浮层/广告/水印节点不再触发全文档 querySelectorAll。 */
    const obs = new MutationObserver((records) => {
      observeTick('watermark-mo'); // 保留原始唤醒频率打点
      if (isEnhancePaused()) return; // 静默窗口边界的排队记录早退
      if (!hasAddedMatching(records, 'img')) return;
      if (records.some((r) => {
        const target = r.target;
        return target instanceof Element && !!target.closest('.post-body') && !isEditor(target);
      })) schedule();
    });
    const options: MutationObserverInit = { childList: true, subtree: true };
    obs.observe(document.body, options);
    const unregister = registerEnhancer(obs, document.body, options);
    return () => {
      unregister();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [text]);

  return null;
}
