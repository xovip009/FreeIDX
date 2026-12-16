/**
 * 正文代码块增强（A2）：语法高亮 + 一键复制。
 *
 * 设计约束（编辑器铁律）：只做 DOM 层渐进增强，绝不改服务端写时定稿的 message_fmt，
 * 也不碰 Markdown ⇄ 富文本互转链路 —— 故对编辑器零影响，且覆盖存量文章。
 *
 * - 高亮：shared tokenizeCode 返回 token 序列，用 createTextNode/createElement 重建，
 *   全程不经 innerHTML，代码内容即便是 <script> 也只是纯文本节点，天然免疫 XSS。
 * - 复制：按钮读回原始 textContent（高亮前的代码），navigator.clipboard 失败时静默提示。
 * - 幂等：增强过的 <pre> 打 data 标记，MutationObserver 反复触发不会重复挂按钮/重复高亮。
 * - 覆盖：全局监听 body 子树，PostCard / ThreadPage / 私信 / 后台等所有 dangerouslySetInnerHTML 渲染点通吃，
 *   包括 React Query 异步回填后的二次渲染。
 */
import { tokenizeCode, CODE_EDITOR_SELECTOR } from '@freeidx/shared';
import { uiT } from './api';
import { observeTick } from './ui-watchdog';
import {
  registerEnhancer,
  isEnhancePaused,
  withEnhancePaused,
  hasAddedMatching,
} from './dom-enhance-guard';

const ENHANCED = 'data-code-enhanced';
const WRAP = 'code-block-wrap';
const BTN = 'code-copy-btn';
/** language-xxx → xxx */
const LANG_RE = /language-([\w+#-]+)/;

/**
 * 编辑态排除：发帖/编辑页的源码预览 (<pre class="post-body">) 与 TipTap 编辑器会随每次按键
 * 重写 DOM。若全局 observer 对这些节点做增强，扫描 + 重建会在打字时高频重入，浏览器扩展
 * （翻译/广告拦截等）再注入 DOM 时进一步放大，最终把主线程占满 → Chrome 报「页面无响应」。
 * 代码块高亮的价值在阅读态；编辑态一律跳过，既消除卡顿源，也不触碰编辑器铁律。
 */
const isEditRegion = (el: Element): boolean => !!el.closest(CODE_EDITOR_SELECTOR);

/** 把 code 元素的纯文本按 token 重建为高亮 DOM（无 innerHTML） */
function paint(code: HTMLElement, text: string, lang: string): void {
  const tokens = tokenizeCode(text, lang);
  const frag = document.createDocumentFragment();
  for (const tk of tokens) {
    if (tk.kind === 'plain') {
      frag.appendChild(document.createTextNode(tk.text));
    } else {
      const span = document.createElement('span');
      span.className = `code-tk-${tk.kind}`;
      span.textContent = tk.text;
      frag.appendChild(span);
    }
  }
  code.replaceChildren(frag);
}

/** 单个 <pre> 增强：外层 relative 容器 + 复制按钮 + 代码高亮 */
function enhance(pre: HTMLElement): void {
  if (pre.hasAttribute(ENHANCED)) return;
  const code = pre.querySelector('code');
  if (!code) return;
  // 先标记，避免高亮过程中 MutationObserver 重入
  pre.setAttribute(ENHANCED, '1');
  const text = code.textContent ?? '';
  const lang = LANG_RE.exec(code.className)?.[1] ?? '';

  // 外层容器：pre 本身 position 由 CSS 控制，这里包一层 relative 以定位按钮
  const wrap = document.createElement('div');
  wrap.className = WRAP;
  pre.parentNode?.insertBefore(wrap, pre);
  wrap.appendChild(pre);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = BTN;
  btn.textContent = uiT('order_copy');
  btn.setAttribute('aria-label', uiT('order_copy'));
  btn.addEventListener('click', () => {
    void navigator.clipboard?.writeText(text).then(
      () => {
        btn.textContent = uiT('order_copied');
        window.setTimeout(() => {
          btn.textContent = uiT('order_copy');
        }, 1500);
      },
      () => {
        // 复制失败（无权限/非安全上下文）：按钮短暂提示失败，不改变代码内容
        btn.textContent = uiT('operation_failed');
        window.setTimeout(() => {
          btn.textContent = uiT('order_copy');
        }, 1500);
      },
    );
  });
  wrap.appendChild(btn);

  try {
    paint(code, text, lang);
  } catch {
    // 高亮是渐进增强：任何异常都保留原代码文本，不影响阅读
    code.textContent = text;
  }
}

/** 扫描当前 DOM 中所有未增强的代码块（编辑态排除，防止打字时增强重入） */
function scan(root: ParentNode = document): void {
  root.querySelectorAll('pre').forEach((el) => {
    if (el instanceof HTMLElement && !el.hasAttribute(ENHANCED) && !isEditRegion(el)) enhance(el);
  });
}

/**
 * 模块求值期启动：首屏即时扫一次 + 子树变化增量扫。
 *
 * 性能加固（针对带 DOM 注入类扩展的 Chrome 出现的「页面无响应」）：
 *  1) 防抖：一个任务周期内多次 DOM 变化合并为一次 rAF 扫描，扩展高频注入不再逐次全页 querySelectorAll；
 *  2) 自变更过滤：增强自身产生的节点增删（wrap/btn/replaceChildren）先 disconnect  observer，
 *     避免自己触发自己形成 ping-pong；
 *  3) 编辑态排除：见 isEditRegion，发帖页源码预览/编辑器内的 pre 永不增强。
 */
export function installCodeBlocks(): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return () => undefined;
  withEnhancePaused(() => scan()); // 首屏即时扫一次，纳入统一静默窗口
  let scheduled = false;
  const schedule = () => {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      // 统一静默窗口：断开所有增强 observer（含 watermark），scan 产生的 DOM 变更不进任何队列
      withEnhancePaused(() => scan());
    });
  };
  const obs = new MutationObserver((records) => {
    observeTick('codeblock-mo'); // 保留原始唤醒频率打点，供风暴诊断
    if (isEnhancePaused()) return; // 静默窗口边界的排队记录早退
    /* 精过滤：只对「新增了 <pre>」的变更做全文档 scan。
       扩展注入的翻译浮层、广告节点、水印 span 等无关 DOM 直接忽略，
       这是百分浏览器卡死的关键——此前任何 body 子树抖动都会触发全页 querySelectorAll。 */
    if (!hasAddedMatching(records, 'pre')) return;
    schedule();
  });
  const options: MutationObserverInit = { childList: true, subtree: true };
  obs.observe(document.body, options);
  const unregister = registerEnhancer(obs, document.body, options);
  return () => {
    unregister();
  };
}
