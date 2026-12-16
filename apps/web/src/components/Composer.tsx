/**
 * 富文本编辑器（T2-10）：TipTap 产出 HTML（doctype=0，服务端写时定稿 sanitize）。
 * 工具栏：粗体/斜体/行内码/代码块/链接/图片上传（POST /api/attachments → 插 <img>，aid 计入 attachAids）/
 *         插入视频（B 站 / YouTube / Vimeo / 优酷，落成可播放 iframe，见 VideoEmbed.ts）。
 * 引用回复：父级传 quoted 摘要展示，提交时自行带 quotepid。
 * turnstile=1 时在提交按钮上方挂人机验证挂件（发帖/回帖用）；token 一次性，提交后一律重挂换发。
 */
import { useEffect, useRef, useState, lazy, Suspense, type ComponentProps, type MutableRefObject, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Image as TiptapImage } from '@tiptap/extension-image';
import Placeholder from '@tiptap/extension-placeholder';
import { htmlImageUrls, imageFilesFrom, replaceTextRange, toVideoEmbed, isSwitchHotkey, planSwitchPreview } from '@freeidx/shared';
import { deleteAttachment, uploadAttachment } from '../lib/api';
import { apiErrorMessage } from '../lib/errors';
import { fileToWebp, fileToWebpThumb, fileToWebpWide } from '../lib/image';
import { useT } from '../lib/i18n';
import { useAuth } from '../store/auth';
import { useLight } from '../store/theme';
import { mark, observeTick } from '../lib/ui-watchdog';
import { Turnstile, turnstileDisabled, type TurnstileStatus } from './Turnstile';
import { VideoEmbed } from './VideoEmbed';
import { Button, Modal } from './ui';
import { markdownToHtml, looksLikeMarkdown } from './MarkdownHelper';
import { AiAssistButtons } from './AiAssistButtons';
// Editor.md 替代：@uiw/react-md-editor（React 原生，工具栏 + 分屏实时预览，维护活跃、零 jQuery）。
// 体积大（~1MB），懒加载：仅进入 Markdown 模式才拉取，避免拖慢首屏；CSS 体积小可静态内联。
// 工具栏中文化：同 chunk 里并行加载 commands-cn（中文 title/aria-label），保持懒加载不进主 bundle。
import '@uiw/react-md-editor/markdown-editor.css';
const MDEditor = lazy(() =>
  Promise.all([import('@uiw/react-md-editor'), import('@uiw/react-md-editor/commands-cn')]).then(
    ([m, cn]) => ({
      default: (props: ComponentProps<typeof m.default>) => (
        <m.default {...props} commands={cn.getCommands()} extraCommands={cn.getExtraCommands()} />
      ),
    }),
  ),
);

/** 监听 <html class="dark"> 切换：MDEditor 的 data-color-mode 需要与前台深色主题联动 */
function useIsDark(): boolean {
  const [dark, setDark] = useState(() =>
    typeof document !== 'undefined' ? document.documentElement.classList.contains('dark') : false,
  );
  useEffect(() => {
    const el = document.documentElement;
    /* 值比较：扩展/主题脚本可能高频改 <html class>，setDark 同值会触发无谓重渲染，
       叠加编辑器输入即成卡顿源；只有 dark 真的翻转才更新 state。 */
    const mo = new MutationObserver(() => {
      observeTick('composer-dark-mo');
      const next = el.classList.contains('dark');
      setDark((prev) => (prev === next ? prev : next));
    });
    mo.observe(el, { attributes: true, attributeFilter: ['class'] });
    return () => mo.disconnect();
  }, []);
  return dark;
}

/** Mac 平台识别（SSR 安全：无 navigator 时按 Windows 处理，hydrate 后由 title 文案自然带上正确修饰键）。
 *  用于快捷键提示把 Ctrl 换成 ⌘；快捷键本身同时接受 ctrlKey 与 metaKey，两平台都能触发。 */
function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false;
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } };
  const platform = nav.userAgentData?.platform || nav.platform || '';
  return /mac|iphone|ipad|ipod/i.test(platform);
}

/** 从编辑器高度类提取像素（发帖页传 h-[700px]；默认 400） */
function parseEditorHeight(cls: string | undefined): number {
  const px = /h-\[(\d+)px\]/.exec(cls ?? '');
  if (px) return Number(px[1]);
  const rem = /min-h-\[([\d.]+)rem\]/.exec(cls ?? '');
  if (rem) return Math.round(Number(rem[1]) * 16);
  return 400;
}

export interface ComposerChange {
  html: string;
  attachAids: number[];
}
/** 提交载荷：发帖/回帖挂了人机验证时带上一次性 token（token 300s 过期且 siteverify 一次即消耗） */
export interface ComposerSubmit extends ComposerChange {
  turnstileToken: string;
}
export interface QuotedSummary {
  pid: number;
  username: string;
  snippet: string;
}
interface UploadItem {
  aid: number;
  name: string;
  isImage: boolean;
}

/** 表情总数（emoicon 1..126，共 126 张） */
const EMOJI_COUNT = 126;

interface ComposerProps {
  initialHtml?: string;
  quoted?: QuotedSummary | null;
  placeholder?: string;
  submitLabel?: string;
  busy?: boolean;
  /** 发帖/回帖挂 Turnstile；编辑已有内容不挂 */
  turnstile?: boolean;
  /** 收费帖组（allowsell）：工具栏出现「插入付费内容」按钮 */
  allowSell?: boolean;
  /** 正文区高度类（默认 min-h-[8rem]；发帖页传固定高，把编辑区拉长到 700px 并在内部滚动） */
  editorHeightClass?: string;
  /** 隐藏底部提交栏（发帖页把「发表主题」并入内容语言行，右对齐显示） */
  hideSubmitBar?: boolean;
  /** 隐藏提交栏时的外部入口：页面按钮调用该 ref 即触发内部 submit（空正文 / 人机验证校验保持一致） */
  submitRef?: MutableRefObject<(() => void) | null>;
  /** 显式重置令牌：只有 token 变化才允许用 initialHtml 覆盖正文（草稿恢复/历史版本回灌）。
   *  不传时保留旧行为（initialHtml 变化即 setContent），供编辑已有帖子等调用方继续使用。 */
  resetToken?: number;
  /** 上传忙状态上报：外部提交按钮据此与内置按钮共用 disabled 条件 */
  onBusyChange?: (busy: boolean) => void;
  /** AI 辅助：当前可用 provider 名（如 'deepseek'），传 null 隐藏 AI 按钮 */
  aiProvider?: string | null;
  onChange?: (c: ComposerChange) => void;
  onSubmit?: (c: ComposerSubmit) => void | Promise<unknown>;
  onCancel?: () => void;
}

/**
 * 剪贴板图片文件：富文本模式保留 text/html 混排文字的默认行为；源码模式必须放行
 * （textarea 只认纯文本，否则网页复制的图片粘贴后毫无反应）。
 */
function imageFilesOf(dt: DataTransfer | null, includeHtmlImages = false): File[] {
  return imageFilesFrom<File>(dt, includeHtmlImages);
}

function readDims(file: File): Promise<{ w: number; h: number }> {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve({ w: img.naturalWidth, h: img.naturalHeight });
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      resolve({ w: 0, h: 0 });
    };
    img.src = url;
  });
}

/* 工具栏按钮：无边框扁平灰字，hover 变蓝，激活态蓝底浅蓝胶囊 */
const btn =
  'rounded-[4px] px-2 py-1 text-xs text-muted-foreground outline-none transition-colors hover:text-brand disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-ring/30';

export function Composer(props: ComposerProps) {
  const t = useT();
  const isDark = useIsDark();
  /* 水印走 light 插件配置：开关关时水印文案为空 → 编码链路与原来完全一致；
     后台未填文案时回落站点名，站点名也未加载则回退品牌名。 */
  const siteName = useAuth((s) => s.setting?.sitename);
  const { imageWatermark, imageWatermarkText } = useLight();
  const watermark = imageWatermark ? imageWatermarkText.trim() || siteName || 'FreeIDX' : '';
  const {
    initialHtml = '',
    quoted,
    placeholder = t('body_placeholder'),
    submitLabel = t('publish_btn'),
    busy,
    turnstile = false,
    allowSell = false,
    editorHeightClass = 'min-h-[8rem]',
    hideSubmitBar = false,
    submitRef,
    resetToken,
    onBusyChange,
    aiProvider,
    onChange,
    onSubmit,
    onCancel,
  } = props;

  const attachRef = useRef<UploadItem[]>([]);
  const [attach, setAttach] = useState<UploadItem[]>([]);
  const [uploading, setUploading] = useState(false);
  /** 外部入口（submitRef）走的是渲染期闭包，用 ref 读最新上传态，避免按钮点击时拿到旧值。
   *  D2：由 beginBatch/endBatch 同步维护（不再逐渲染镜像 state），整批上传期间一直为 true。 */
  const uploadingRef = useRef(false);
  /** 整批上传引用计数：多图串行上传时每张之间不把 uploading 闪断为 false，最后一张完成才放行提交 */
  const pendingCountRef = useRef(0);
  const beginBatch = () => {
    if (pendingCountRef.current === 0) {
      uploadingRef.current = true;
      setUploading(true);
    }
    pendingCountRef.current += 1;
  };
  const endBatch = () => {
    if (pendingCountRef.current === 0) return;
    pendingCountRef.current -= 1;
    if (pendingCountRef.current === 0) {
      uploadingRef.current = false;
      setUploading(false);
    }
  };
  const [error, setError] = useState('');
  const [tsToken, setTsToken] = useState('');
  const [tsNonce, setTsNonce] = useState(0);
  /** 挂件加载状态：区分「用户还没验证」与「脚本加载失败」，后者给明确提示而不是让用户干等 */
  const [tsStatus, setTsStatus] = useState<TurnstileStatus>('loading');
  const [emojiOpen, setEmojiOpen] = useState(false);
  // #17 Markdown 双栏模式：mdMode=源码+预览双栏；mdText=源码内容（提交时 markdownToHtml 转 HTML）
  const [mdMode, setMdMode] = useState(false);
  const [mdText, setMdText] = useState('');
  /* 模式切换前的预览确认（编辑器铁律：切换先预览、不动源码）。
     'to-md'：富文本→源码，预览是转换后的 Markdown 源码文本；
     'to-rich'：源码→富文本，预览是 markdownToHtml 后的 HTML 渲染效果。
     确认前不修改 mdText，也不向富文本回填，取消则两边内容都保持原样。 */
  const [switchPreview, setSwitchPreview] = useState<null | { dir: 'to-md' | 'to-rich'; content: string }>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onBusyChangeRef = useRef(onBusyChange);
  onBusyChangeRef.current = onBusyChange;
  /* emit 被 editorProps / 上传回调闭包持有：用 ref 读取最新源码模式与源码文本，
     避免源码模式下传回空 HTML 覆盖父级草稿（附件上传等路径同样会调用 emit）。 */
  const mdModeRef = useRef(mdMode);
  mdModeRef.current = mdMode;
  const mdTextRef = useRef(mdText);
  mdTextRef.current = mdText;
  /** 源码模式粘贴/拖入图片后，用来把光标放回插入点 */
  const mdWrapRef = useRef<HTMLDivElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const rawRef = useRef<HTMLInputElement>(null);
  /* editorProps 只在实例创建时读取一次，闭包里拿到的会是首帧的 onPickImage（editor 仍为 null）。
     用 ref 转发每次渲染的最新实现，避免粘贴/拖入落空。 */
  const pasteImagesRef = useRef<(files: File[]) => void>(() => undefined);
  /* 编辑器工具栏吸顶（v2.6.9）：页面滚动时工具栏 stay 在视口顶部；MDEditor 工具栏以其高度为偏移，避免两层重叠 */
  const toolbarRef = useRef<HTMLDivElement>(null);
  const [toolbarH, setToolbarH] = useState(0);

  useEffect(() => {
    const el = toolbarRef.current;
    if (!el) return;
    const update = () => {
      observeTick('composer-toolbar-ro');
      const h = el.offsetHeight;
      setToolbarH((prev) => (prev === h ? prev : h));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const emit = (editor: Editor | null, list: UploadItem[]) => {
    const html = mdModeRef.current
      ? markdownToHtml(mdTextRef.current)
      : editor
        ? editor.getHTML()
        : '';
    onChangeRef.current?.({ html, attachAids: list.map((a) => a.aid) });
  };

  /** 源码模式下工具栏插入的内容必须落进 mdText，否则提交时（取 mdText）会整段丢失。 */
  const appendSource = (snippet: string) => {
    setMdText((prev) => (prev ? `${prev.replace(/\s*$/, '')}\n${snippet}\n` : `${snippet}\n`));
  };

  /**
   * TipTap 的 `content` 只在挂载时读取一次：同一实例被复用到另一篇帖子（编辑态跨 tid 切换、
   * 服务端刷新了 op.message）时，编辑器会继续显示旧内容，提交时把旧正文写到新 pid 上。
   * 这里监听 initialHtml 变化显式 setContent（emitUpdate:false 防止回调污染父级状态）。
   */
  const appliedHtmlRef = useRef(initialHtml);
  /** 脏检查基线：只在外部显式重置（恢复草稿/切换版本）或提交成功后更新，输入过程不动 */
  const cleanHtmlRef = useRef(initialHtml);
  const cleanAttachCountRef = useRef(0);
  /* v3 的 useEditor(options, deps)：不传 deps 时，每次渲染都会用「新建的 extensions / editorProps
     对象引用」与实例比对并强制 setOptions → view.setProps → 整棵编辑器重绘。发帖页每次输入、
     草稿回填、上传完成都会 setState，于是形成「渲染 → setOptions → 重绘」的风暴，表现为页面卡死。
     传入稳定的 deps 后，只有真正影响初始化的配置变化才重建编辑器；回调仍走 options.current
     转接，始终是最新的闭包，不会拿到旧值。 */
  const videoRemoveLabel = t('video_remove');
  mark('composer:useeditor-before');
  observeTick('composer:useeditor-rate', 8);
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ link: { openOnClick: false, autolink: true } }),
      TiptapImage,
      VideoEmbed.configure({ removeLabel: videoRemoveLabel }),
      Placeholder.configure({ placeholder }),
    ],
    content: initialHtml,
    editorProps: {
      attributes: {
        class: `${editorHeightClass} px-3 py-2 text-sm leading-6 text-foreground focus:outline-none break-words post-body`,
      },
      // 粘贴/拖入图片文件（截图、拷自其它应用）→ 直接上传 R2 并插入站内地址；顺序上传保证图片次序
      handlePaste: (_view, event) => {
        // Markdown 文本粘贴 → 转 HTML
        const text = event.clipboardData?.getData('text/plain');
        if (text && looksLikeMarkdown(text)) {
          event.preventDefault();
          const html = markdownToHtml(text);
          editor?.chain().focus().insertContent(html).run();
          emit(editor, attachRef.current);
          return true;
        }
        const files = imageFilesOf(event.clipboardData);
        if (!files.length) return false;
        event.preventDefault();
        pasteImagesRef.current(files);
        return true;
      },
      handleDrop: (_view, event) => {
        const files = imageFilesOf(event.dataTransfer);
        if (!files.length) return false;
        event.preventDefault();
        pasteImagesRef.current(files);
        return true;
      },
    },
    onUpdate: ({ editor: e }) => {
      mark('composer:typing');
      appliedHtmlRef.current = e.getHTML();
      emit(e, attachRef.current);
    },
  }, [editorHeightClass, placeholder, videoRemoveLabel]);

  /**
   * 传了 resetToken 时，只有令牌变化（显式恢复草稿/切换历史版本）才允许覆盖正文；
   * 用户 typing 后父级 state 变化引起的 initialHtml 变化一律忽略，防止云草稿异步回填回滚输入。
   * 未传 token 的调用方（编辑已有帖子等）保持原语义。
   */
  const appliedResetTokenRef = useRef(resetToken);
  useEffect(() => {
    if (!editor) return;
    /* 编辑器实例若被反复重建，这里会连续留痕，便于区分「重绘风暴」与「同步死循环」 */
    mark('composer:editor-ready');
    if (resetToken === undefined) {
      if (initialHtml === appliedHtmlRef.current) return;
    } else {
      if (appliedResetTokenRef.current === resetToken) return;
      appliedResetTokenRef.current = resetToken;
    }
    appliedHtmlRef.current = initialHtml;
    cleanHtmlRef.current = initialHtml;
    cleanAttachCountRef.current = 0;
    editor.commands.setContent(initialHtml, { emitUpdate: false });
  }, [editor, initialHtml, resetToken]);

  /** 未保存离开拦截：正文或附件相对基线有变化就提示；提交/显式重置后基线前移 */
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const html = mdModeRef.current ? markdownToHtml(mdTextRef.current) : (editor?.getHTML() ?? '');
      const dirty = html !== cleanHtmlRef.current || attachRef.current.length !== cleanAttachCountRef.current;
      if (!dirty) return;
      e.preventDefault();
      e.returnValue = ''; // Chrome/Firefox 需要显式赋值才会弹系统确认框
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [editor]);

  /* 外部提交按钮与内置按钮共用 disabled 条件：上传期间不允许提交 */
  useEffect(() => {
    onBusyChangeRef.current?.(uploading);
  }, [uploading]);

  /** 源码模式正文以 mdText 为准，父级草稿/字数统计也需要同一份 HTML。 */
  useEffect(() => {
    if (!mdMode) return;
    onChangeRef.current?.({
      html: markdownToHtml(mdText),
      attachAids: attachRef.current.map((a) => a.aid),
    });
  }, [mdMode, mdText]);

  const insertLink = () => {
    if (!editor) return;
    if (!mdMode && editor.isActive('link')) {
      editor.chain().focus().unsetLink().run();
      return;
    }
    const url = window.prompt(t('enter_link_url'), 'https://')?.trim();
    if (!url) return;
    // 协议白名单：只接受 http(s) 与站内绝对路径，阻断 javascript:/data: 等可执行伪协议
    if (!/^https?:\/\//i.test(url) && !url.startsWith('/')) return;
    if (mdMode) {
      appendSource(`[${url}](${url})`);
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: url }).run();
    emit(editor, attachRef.current);
  };

  /** 插入视频：分享链接 → 平台播放器 iframe（白名单与写时定稿共用 isVideoEmbedSrc） */
  const insertVideo = () => {
    if (!editor) return;
    const raw = window.prompt(t('enter_video_url'), 'https://')?.trim();
    if (!raw) return;
    const v = toVideoEmbed(raw);
    if (!v) {
      setError(t('unsupported_video_url'));
      return;
    }
    setError('');
    if (mdMode) {
      const tag = v.kind === 'file' ? 'video' : 'iframe';
      const extra = v.kind === 'file' ? 'controls="controls" preload="metadata"' : 'frameborder="0" allowfullscreen="true"';
      const title = String(v.title ?? '').replace(/"/g, '&quot;');
      appendSource(`<${tag} src="${v.src}" width="${v.width}" height="${v.height}" title="${title}" class="video-embed" ${extra}></${tag}>`);
      return;
    }
    editor.chain().focus().insertContent({ type: 'videoEmbed', attrs: { ...v } }).run();
    emit(editor, attachRef.current);
  };

  /** 上传单张图片 → 站内 URL + 附件条目；两种编辑器模式共用同一条上传链路。 */
  const uploadOneImage = async (file: File): Promise<{ url: string; displayUrl: string; name: string; item: UploadItem } | null> => {
    // uploading 由调用方 beginBatch/endBatch 按「整批」管理；单张上传自己不再翻状态，避免多图串行时闪断
    setError('');
    try {
      /* 尺寸/缩略图/原图 WebP 并行算，三者任一失败都不阻断上传：
       *  - 缩略图失败 → 列表回退原图；
       *  - 原图 WebP 失败（浏览器不支持编码等）→ 回退原始 File 上传。 */
      const [{ w, h }, thumb, webp, wide] = await Promise.all([
        readDims(file),
        fileToWebpThumb(file, undefined, watermark),
        fileToWebp(file, watermark),
        fileToWebpWide(file, watermark),
      ]);
      const uploadFile = webp ? new File([webp], file.name.replace(/\.[^.]+$/, '') + '.webp', { type: 'image/webp' }) : file;
      const r = await uploadAttachment(uploadFile, {
        isImage: true,
        width: w,
        height: h,
        thumb,
        wide,
        name: uploadFile.name,
      });
      return {
        url: r.url,
        /* C2：文件已烤水印，正文渲染用带 wm=1 的地址让显示层跳过，避免双层叠加；
           附件条目仍用原始 r.url，删除引用匹配和附件列表不受影响。 */
        displayUrl: `${r.url}${r.url.includes('?') ? '&' : '?'}wm=1`,
        name: r.orgfilename,
        item: { aid: r.aid, name: r.orgfilename, isImage: true },
      };
    } catch (e) {
      setError(apiErrorMessage(e, t('image_upload_failed')));
      return null;
    } finally {
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const onPickImage = async (file: File | undefined) => {
    if (!file || !editor) return;
    beginBatch();
    try {
      const up = await uploadOneImage(file);
      if (!up) return;
      if (mdMode) {
        // 源码模式必须把图片写进 mdText：尖括号包裹可保住查询串与括号，提交时不会丢图。
        appendSource(`![${up.name.replace(/[\[\]\n]/g, '')}](<${up.displayUrl}>)`);
      } else {
        editor.chain().focus().setImage({ src: up.displayUrl, alt: up.name }).run();
      }
      const next = [...attachRef.current, up.item];
      attachRef.current = next;
      setAttach(next);
      emit(editor, next);
    } finally {
      endBatch();
    }
  };

  /** 源码模式剪贴板/拖拽来源：优先图片文件，其次 html 里的外链图片。 */
  const mdPasteSources = (dt: DataTransfer | null): { files: File[]; urls: string[] } => {
    const files = imageFilesOf(dt, true);
    return { files, urls: files.length ? [] : htmlImageUrls(dt?.getData('text/html') ?? '') };
  };

  /**
   * 源码模式粘贴/拖入图片：上传完成后插到事件发生时记录的光标位置。
   * 多张截图按序插入；上传期间用户继续输入时以最新 mdTextRef 为准，不回退内容。
   * urls 是网页复制时从 text/html 兜底提取的外链图片（写库由服务端转存）。
   */
  const uploadMdImages = async (files: File[], urls: string[], start: number, end: number) => {
    if (!editor || (!files.length && !urls.length)) return;
    beginBatch();
    try {
      let cursor = start;
      let inserted = 0;
      const next = [...attachRef.current];
      const insert = (snippet: string) => {
        const from = inserted === 0 ? start : cursor;
        const to = inserted === 0 ? end : cursor;
        const r = replaceTextRange(mdTextRef.current, from, to, snippet);
        mdTextRef.current = r.text;
        setMdText(r.text);
        cursor = r.cursor;
        inserted++;
      };
      for (const url of urls) insert(`![](<${url}>)\n`);
      for (const file of files) {
        const up = await uploadOneImage(file);
        if (!up) continue;
        insert(`![${up.name.replace(/[\[\]\n]/g, '')}](<${up.displayUrl}>)\n`);
        next.push(up.item);
      }
      if (!inserted) return;
      attachRef.current = next;
      setAttach(next);
      emit(editor, next);
      requestAnimationFrame(() => {
        const ta = mdWrapRef.current?.querySelector('textarea');
        if (!ta) return;
        ta.focus();
        ta.setSelectionRange(cursor, cursor);
      });
    } finally {
      endBatch();
    }
  };
  // 每次渲染刷新粘贴/拖入的上传实现（editorProps 闭包只持有 ref，见上方说明）
  pasteImagesRef.current = (files) => {
    void (async () => {
      if (!files.length) return;
      // 整批包一层：内部 onPickImage 虽有独立 beginBatch/endBatch，引用计数保证图片之间 uploading 不闪断
      beginBatch();
      try {
        for (const f of files) await onPickImage(f);
      } finally {
        endBatch();
      }
    })();
  };

  /** 任意类型附件（§9 白名单由服务端把关，名单外自动改名 `_ext`）：仅入 attachAids，不插正文 */
  const onPickFile = async (file: File | undefined) => {
    if (!file || !editor) return;
    beginBatch();
    setError('');
    try {
      const r = await uploadAttachment(file, { isImage: false });
      const next = [...attachRef.current, { aid: r.aid, name: r.orgfilename, isImage: false }];
      attachRef.current = next;
      setAttach(next);
      emit(editor, next);
    } catch (e) {
      setError(apiErrorMessage(e, t('attach_upload_failed')));
    } finally {
      endBatch();
      if (rawRef.current) rawRef.current.value = '';
    }
  };

  const removeAttach = (aid: number) => {
    // 尽力而为地立即回收暂存附件（R2 对象 + 行；仅 status=0 可删）；失败静默——attachGc 24h 兜底，不阻断前端移除
    void deleteAttachment(aid).catch(() => undefined);
    // 同步清理正文引用：否则提交后图片指向已删除的附件，前台显示破图
    const url = `/api/attachments/${aid}/preview`;
    const escaped = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    /* C2：新上传图片带 ?wm=1 查询串，清理引用时要容忍可选 query，否则删附件后会留破图 */
    const query = '(?:[?&][^"\\s>)]*)?';
    const imgTag = new RegExp(`<img\\b[^>]*\\bsrc="(?:https?://[^"]*)?${escaped}${query}"[^>]*>`, 'gi');
    if (mdModeRef.current) {
      setMdText((prev) => {
        // Markdown 图片整行 `![alt](<url>)` / `![alt](url)` 一并移除
        const cleaned = prev
          .split('\n')
          .filter((line) => !new RegExp(`!\\[[^\\]]*\\]\\((?:<)?(?:https?://[^)]*)?${escaped}${query}(?:>)?\\)`).test(line))
          .join('\n');
        mdTextRef.current = cleaned;
        return cleaned;
      });
    } else if (editor) {
      const html = editor.getHTML();
      const cleaned = html.replace(imgTag, '');
      if (cleaned !== html) editor.commands.setContent(cleaned, { emitUpdate: false });
    }
    const next = attachRef.current.filter((a) => a.aid !== aid);
    attachRef.current = next;
    setAttach(next);
    emit(editor, next);
  };

  /**
   * 进入 Markdown 双栏：必须把富文本 HTML 反转换为源码，而不是取纯文本。
   * getText() 会丢掉 img/a/code/table/iframe 等全部非文本节点（图片链接因此被删除），
   * 往返统一走 shared 的 htmlToMarkdown / markdownToHtml，保证多轮切换稳定。
   */
  /** MDEditor 的 textarea 不转发 ref；切换后短轮询容器，覆盖 Suspense lazy 加载完成前的空窗 */
  const focusMdTextarea = (tries = 12): void => {
    if (typeof window === 'undefined') return;
    const ta = mdWrapRef.current?.querySelector('textarea');
    if (ta) {
      ta.focus();
      return;
    }
    if (tries > 0) window.setTimeout(() => focusMdTextarea(tries - 1), 25);
  };
  /** 富文本域由 EditorContent 重新挂载，等 DOM 真正回到文档后再聚焦，否则 focus 被丢弃 */
  const focusRichEditor = (): void => {
    if (typeof window === 'undefined' || !editor) return;
    window.requestAnimationFrame(() => {
      if (editor.view.dom && document.contains(editor.view.dom)) editor.commands.focus('end');
    });
  };

  /** 点切换按钮：先算出转换结果给用户预览，不落盘、不清空、不回填任何一侧内容。 
   *  转换只在此处算一次，确认时复用同一份 content，避免二次转换造成漂移。 */
  const requestSwitch = () => {
    if (!editor || switchPreview) return;
    setSwitchPreview(planSwitchPreview(mdMode, editor.getHTML() ?? appliedHtmlRef.current ?? '', mdText));
  };
  /** 用户确认预览：用 requestSwitch 缓存的 content 一次性落盘，取消则什么都不动。 */
  const confirmSwitch = () => {
    if (!switchPreview) return;
    if (switchPreview.dir === 'to-md') {
      setMdText(switchPreview.content);
      mdTextRef.current = switchPreview.content;
      setMdMode(true);
      setSwitchPreview(null);
      focusMdTextarea();
    } else {
      // 空源码也必须清空富文本：否则退出后 submit 取 editor.getHTML() 会把已删内容提交出去
      editor?.commands.setContent(switchPreview.content);
      emit(editor, attachRef.current);
      setMdMode(false);
      setSwitchPreview(null);
      focusRichEditor();
    }
  };

  /**
   * 模式切换快捷键。与点击按钮共用 requestSwitch → 依旧「先预览确认」，快捷键只开预览不改写内容。
   * 绑定根容器（onKeyDown 冒泡），焦点在编辑器内任意位置均可用，不劫持全局输入。
   *
   * 判定一律用 e.code（物理键位 KeyT/KeyE），不用 e.key —— Mac 上 Option+T 会把 e.key 变成「†」，
   * 旧版用 e.key.toLowerCase() === 't' 的判断永远失败，导致 Mac 专用键从未真正触发。
   *
   * 组合（主入口为三键，浏览器/系统均无保留；两键组合保留作尽力而为的兼容入口）：
   *   主（无冲突）: Ctrl+Shift+Alt+T / ⌘+Shift+Option+T
   *   兼容（尽力）: Ctrl/Cmd+Shift+T（浏览器「重开标签页」保留）、Ctrl/Cmd+Shift+E（Edge 侧栏搜索/Firefox 网络面板保留）
   */
  const handleSwitchHotkey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isSwitchHotkey({ code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey })) return;
    e.preventDefault();
    e.stopPropagation();
    requestSwitch();
  };

  const submit = async () => {
    if (!editor) return;
    /* C1：外部入口不能绕过内置按钮的上传门控。附件未传完就提交会丢附件，
       这里用 ref 读最新状态（外部入口是渲染期闭包），与内置按钮共用同一拦截。 */
    if (uploadingRef.current) {
      setError(t('uploading_dots'));
      return;
    }
    // #17：Markdown 模式下源码转 HTML 提交；否则直接取富文本 HTML（用 ref 取最新值，避免外部入口闭包陈旧）
    const html = mdModeRef.current ? markdownToHtml(mdTextRef.current) : editor.getHTML();
    const text = html.replace(/<[^>]*>/g, '').replace(/&nbsp;/g, ' ').trim();
    // 纯视频帖（正文只有一个播放器）也算有内容，不能被「请输入内容」拦下
    const hasVideo = /<iframe[^>]*\bsrc="[^"]+"/i.test(html);
    if (!text && !hasVideo) {
      setError(t('please_input_message'));
      return;
    }
    // 挂件在场却没 token（未加载/已过期/加载失败）⇒ 与服务端口径一致地拦下，省一次必然失败的请求。
    // 加载失败不静默放行：后端仍校验 token，用户需点挂件上的重试，成功后再提交。
    if (turnstile && !turnstileDisabled() && !tsToken) {
      setError(t(tsStatus === 'failed' ? 'captcha_load_failed' : 'please_complete_captcha'));
      return;
    }
    setError('');
    try {
      await onSubmit?.({ html, attachAids: attachRef.current.map((a) => a.aid), turnstileToken: tsToken });
      // 提交成功：前移脏检查基线，避免跳转到详情页时误弹「未保存」确认
      cleanHtmlRef.current = html;
      cleanAttachCountRef.current = attachRef.current.length;
    } catch (e) {
      setError(apiErrorMessage(e, t('submit_failed')));
    } finally {
      // token 一次性（官方口径：300s 过期、siteverify 校验一次即消耗）⇒ 不论成败都重挂换发
      if (turnstile) {
        setTsToken('');
        setTsStatus('loading');
        setTsNonce((n) => n + 1);
      }
    }
  };

  /**
   * 外部按钮入口（发帖页把「发表主题」并入内容语言行）：渲染期同步最新闭包，
   * 页面按钮调用 ref 即走本组件 submit —— 空正文 / 人机验证未完成的拦截与提示仍留在编辑器内。
   */
  if (submitRef) submitRef.current = () => void submit();

  const T = (name: string) => (editor?.isActive(name) ? 'bg-[rgba(41,151,247,0.1)] text-brand' : '');

  return (
    <div
      className="composer-root rounded-[4px] border border-input-line bg-card transition-colors focus-within:border-[#a0cfff] focus-within:ring-3 focus-within:ring-[rgba(64,158,255,0.25)]"
      /* 代码块高亮的全局 observer 跳过本容器：编辑器/源码预览内的 <pre> 随输入高频重建，
         增强会造成打字卡死（详见 lib/code-block.ts 的 EDIT_SCOPE 说明）。 */
      data-code-editor="1"
      style={{ ['--composer-toolbar-h' as string]: `${toolbarH}px` }}
      onKeyDown={handleSwitchHotkey}
    >
      {quoted && (
        <blockquote className="mx-3 mt-3 border-l-[5px] border-brand bg-zh-quote px-3 py-2 text-xs text-ink-soft">
          {t('reply')} <span className="font-medium">#{quoted.pid}</span> {quoted.username}：{quoted.snippet}
        </blockquote>
      )}
      <div ref={toolbarRef} className="composer-toolbar sticky top-0 z-30 flex flex-wrap gap-1 border-b border-zh-line bg-card px-2 py-1.5">
        <button type="button" className={`${btn} ${T('bold')}`} disabled={!editor} onClick={() => editor?.chain().focus().toggleBold().run()}>
          {t('bold_label')}
        </button>
        <button type="button" className={`${btn} ${T('italic')}`} disabled={!editor} onClick={() => editor?.chain().focus().toggleItalic().run()}>
          {t('italic_label')}
        </button>
        <button type="button" className={`${btn} ${T('code')}`} disabled={!editor} onClick={() => editor?.chain().focus().toggleCode().run()}>
          {t('inline_code')}
        </button>
        <button type="button" className={`${btn} ${T('codeBlock')}`} disabled={!editor} onClick={() => editor?.chain().focus().toggleCodeBlock().run()}>
          {t('code_block')}
        </button>
        <button type="button" className={`${btn} ${T('link')}`} disabled={!editor} onClick={insertLink}>
          {t('link_label')}
        </button>
        <button type="button" className={`${btn} ${T('blockquote')}`} disabled={!editor} onClick={() => editor?.chain().focus().toggleBlockquote().run()}>
          {t('quote')}
        </button>
        <button type="button" className={btn} disabled={!editor || uploading} onClick={() => fileRef.current?.click()}>
          {uploading ? t('uploading_dots') : t('insert_image')}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          className="hidden"
          onChange={(e) => void onPickImage(e.target.files?.[0])}
        />
        <button type="button" className={btn} disabled={!editor || uploading} onClick={() => rawRef.current?.click()}>
          {uploading ? t('uploading_dots') : t('attach_short')}
        </button>
        <input ref={rawRef} type="file" className="hidden" onChange={(e) => void onPickFile(e.target.files?.[0])} />
        {/* 插入视频：粘贴/输入 B 站、YouTube 等分享链接，正文里落成可播放的 iframe */}
        <button type="button" className={btn} disabled={!editor} onClick={insertVideo}>
          {t('insert_video')}
        </button>
        {/* 表情面板：126 张 emoicon，插入 <img class="em_icon"> */}
        <button type="button" className={`${btn} ${emojiOpen ? 'bg-[rgba(41,151,247,0.1)] text-brand' : ''}`} disabled={!editor} onClick={() => setEmojiOpen((v) => !v)}>
          {t('emoji_label')}
        </button>
        {/* AI 辅助写作（续写/润色/摘要/翻译） */}
        {aiProvider && editor && (
          <AiAssistButtons editor={editor} provider={aiProvider} />
        )}
        {/* 插入付费内容（正文中插入 [ttPay] 标记段） */}
        {allowSell && (
          <button
            type="button"
            className={btn}
            disabled={!editor}
            onClick={() => {
              const paid = `[ttPay]${t('paid_content_placeholder')}[/ttPay]`;
              if (mdMode) {
                appendSource(paid);
                return;
              }
              editor?.chain().focus().insertContent(paid).run();
              emit(editor, attachRef.current);
            }}
          >
            {t('insert_paid_content')}
          </button>
        )}
        {/* #17 Markdown 源码/预览双栏模式切换（左写右预览，提交时 markdownToHtml 转 HTML） */}
        <button
          type="button"
          className={`${btn} ${mdMode ? 'bg-[rgba(41,151,247,0.1)] text-brand' : ''}`}
          disabled={!editor}
          title={t('md_switch_hotkey_hint', { combo: isMacPlatform() ? '⌘+Shift+Option+T（或 ⌘+Shift+T/E）' : 'Ctrl+Shift+Alt+T（或 Ctrl+Shift+T/E）' })}
          onClick={requestSwitch}
        >
          {mdMode ? t('md_editor_mode') : t('md_source_mode')}
        </button>
      </div>
      {/* 表情面板（高 145px 滚动，hover 放大 1.5） */}
      {emojiOpen && editor && (
        <div className="qqface-panel mx-3 mt-2 grid grid-cols-9 gap-1.5 rounded-[5px] bg-lt-aid p-2.5" role="group" aria-label={t('emoji_label')}>
          {Array.from({ length: EMOJI_COUNT }, (_, i) => i + 1).map((n) => (
            <button
              key={n}
              type="button"
              className="flex items-center justify-center rounded-[3px] p-0.5 transition-transform hover:scale-125"
              aria-label={`${t('emoji_index')} ${n}`}
              onClick={() => {
                if (mdMode) {
                  appendSource(`![em_${n}](/emoicon/${n}.png)`);
                  return;
                }
                editor.chain().focus().insertContent(`<img src="/emoicon/${n}.png" alt="em_${n}" class="em_icon">`).run();
                emit(editor, attachRef.current);
              }}
            >
              <img src={`/emoicon/${n}.png`} alt="" className="size-6" loading="lazy" />
            </button>
          ))}
        </div>
      )}
      {/* #17 Markdown 双栏：@uiw/react-md-editor（工具栏 + 左源码右实时预览；提交时 markdownToHtml 转 HTML） */}
      {mdMode ? (
        <div
          ref={mdWrapRef}
          data-color-mode={isDark ? 'dark' : 'light'}
          className="composer-md px-3 py-2"
          onDragOver={(e) => {
            // 拖拽文件必须先允许 drop，否则浏览器不会派发 drop 事件
            if (Array.from(e.dataTransfer.types).includes('Files')) e.preventDefault();
          }}
          onDrop={(e) => {
            const { files, urls } = mdPasteSources(e.dataTransfer);
            if (!files.length && !urls.length) return;
            e.preventDefault();
            const ta = mdWrapRef.current?.querySelector('textarea');
            const start = ta?.selectionStart ?? mdTextRef.current.length;
            void uploadMdImages(files, urls, start, ta?.selectionEnd ?? start);
          }}
          onPasteCapture={(e) => {
            /* 源码模式的粘贴统一在容器捕获阶段接管：
             * 1) 焦点可能在预览区/工具栏而不是 textarea，冒泡监听会漏掉；
             * 2) 网页复制的图片同时带 text/html，textarea 只认纯文本，需兜底取 <img src>；
             * 3) 只有图片来源才拦截，普通文本继续走 MDEditor 默认粘贴。 */
            const { files, urls } = mdPasteSources(e.clipboardData);
            if (!files.length && !urls.length) return;
            e.preventDefault();
            e.stopPropagation();
            const ta = mdWrapRef.current?.querySelector('textarea');
            const start = ta?.selectionStart ?? mdTextRef.current.length;
            void uploadMdImages(files, urls, start, ta?.selectionEnd ?? start);
          }}
        >
          <Suspense
            fallback={
              <div className={`${editorHeightClass} flex items-center justify-center text-sm text-muted-foreground`}>
                {t('md_loading')}
              </div>
            }
          >
            <MDEditor
              value={mdText}
              onChange={(v) => setMdText(v ?? '')}
              height={parseEditorHeight(editorHeightClass)}
              preview="live"
              textareaProps={{ placeholder }}
              visibleDragbar={false}
            />
          </Suspense>
        </div>
      ) : (
        <EditorContent editor={editor} />
      )}
      {attach.length > 0 && (
        <div className="flex flex-wrap gap-2 px-3 pb-2">
          {attach.map((a) => (
            <span key={a.aid} className="rounded-md bg-muted px-2 py-1 text-xs text-muted-foreground">
              {a.isImage ? t('image_short') : t('file_short')} {a.name}
              <button type="button" className="ml-1.5 text-muted-foreground transition-colors hover:text-destructive" onClick={() => removeAttach(a.aid)}>
                ×
              </button>
            </span>
          ))}
        </div>
      )}
      {turnstile && <Turnstile key={tsNonce} onToken={setTsToken} onStatus={setTsStatus} />}
      {/* 模式切换预览确认（编辑器铁律：切换先预览、不动源码）。确认前 mdText 与富文本都不变；
          取消只关弹窗。预览内容与 confirmSwitch 落盘内容是同一份缓存，避免二次转换漂移。 */}
      {switchPreview && (
        <Modal
          title={t('md_switch_preview_title')}
          onClose={() => setSwitchPreview(null)}
          width="max-w-[720px]"
          footer={
            <>
              <Button type="button" variant="outline" onClick={() => setSwitchPreview(null)}>{t('cancel_label')}</Button>
              <Button type="button" onClick={confirmSwitch}>{t('md_switch_confirm')}</Button>
            </>
          }
        >
          <p className="mb-3 text-xs leading-5 text-muted-foreground">
            {t(switchPreview.dir === 'to-md' ? 'md_switch_to_md_hint' : 'md_switch_to_rich_hint')}
          </p>
          {switchPreview.dir === 'to-md' ? (
            <pre className="post-body max-h-[45vh] overflow-auto whitespace-pre-wrap break-words rounded-[4px] border border-zh-line bg-muted/40 p-3 text-xs leading-5">
              {switchPreview.content || t('body_placeholder')}
            </pre>
          ) : (
            <div
              className="post-body max-h-[45vh] overflow-auto rounded-[4px] border border-zh-line bg-muted/40 p-3 text-sm"
              dangerouslySetInnerHTML={{ __html: switchPreview.content }}
            />
          )}
        </Modal>
      )}
      {error && <p role="alert" className="px-3 pb-2 text-xs text-destructive">{error}</p>}
      {!hideSubmitBar && onSubmit && (
        <div className="flex items-center gap-2 border-t border-border px-3 py-2">
          <Button
            type="button"
            loading={busy}
            loadingText={t('submitting_dots')}
            disabled={busy || uploading || !editor}
            onClick={() => void submit()}
          >
            {submitLabel}
          </Button>
          {onCancel && (
            <Button type="button" variant="outline" onClick={onCancel}>
              {t('cancel_label')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
