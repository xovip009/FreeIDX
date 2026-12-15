/**
 * 代码块高亮的「编辑态排除」选择器（web 侧与测试共用，单点真相源）。
 *
 * 背景：全局 MutationObserver 对 body 子树做代码块增强时，若扫到编辑器内的 <pre>
 * （发帖源码预览、TipTap/MDEditor 预览），每次输入都会重建这些节点，增强逻辑随之高频
 * 重入；叠加浏览器扩展注入 DOM，会把主线程占满 → Chrome「页面无响应」。
 *
 * 约定：编辑态容器用 data-code-editor 标记（Composer 根容器），或带 ProseMirror/tiptap/
 * contenteditable 等编辑器特征。web 侧用 el.closest(CODE_EDITOR_SELECTOR) 判定并跳过。
 */
export const CODE_EDITOR_SELECTOR = '[data-code-editor],[contenteditable="true"],.ProseMirror,.tiptap';

/** 编辑态特征 token，供回归测试断言选择器未被改漏/改宽 */
export const CODE_EDITOR_TOKENS = ['data-code-editor', 'contenteditable="true"', 'ProseMirror', 'tiptap'] as const;
