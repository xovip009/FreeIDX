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
import { tokenizeCode } from '@freeidx/shared';
import { uiT } from './api';

const ENHANCED = 'data-code-enhanced';
const WRAP = 'code-block-wrap';
const BTN = 'code-copy-btn';
/** language-xxx → xxx */
const LANG_RE = /language-([\w+#-]+)/;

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

/** 扫描当前 DOM 中所有未增强的代码块 */
function scan(root: ParentNode = document): void {
  root.querySelectorAll('pre').forEach((el) => {
    if (el instanceof HTMLElement && !el.hasAttribute(ENHANCED)) enhance(el);
  });
}

/** 模块求值期启动：首屏即时扫一次 + 子树变化增量扫 */
export function installCodeBlocks(): () => void {
  if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return () => undefined;
  scan();
  const obs = new MutationObserver(() => scan());
  obs.observe(document.body, { childList: true, subtree: true });
  return () => obs.disconnect();
}
