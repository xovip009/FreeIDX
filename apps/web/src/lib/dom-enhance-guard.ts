/**
 * DOM 渐进增强的跨观察器静默窗口。
 *
 * 背景（百分浏览器/带 DOM 注入扩展的 Chromium 卡死根因）：
 * 页面上有多个 MutationObserver 监听整个 document.body 子树——代码块高亮（code-block）、
 * 存量图显示水印（DisplayWatermark）。它们的增强动作本身会改 DOM：
 *   - code-block 插 wrap/btn、replaceChildren 重建高亮；
 *   - watermark 插 span.wm-img、setAttribute('data-wm')。
 * 此前 code-block 只在「自己」扫描前后 disconnect/observe，挡住了自激；
 * 但 watermark 没有静默，两者互改 DOM → 跨观察器 ping-pong；
 * 扩展再持续注入 DOM → 全文档 querySelectorAll 反复执行 → 主线程被长任务堵死。
 *
 * 解法：所有增强 observer 统一注册到本模块。任一增强动作进入 withEnhancePaused() 时，
 * 一次性断开全部 observer；动作结束后统一恢复。于是任一增强产生的 DOM 变更，
 * 对任何 observer（含自己）都不可见，彻底切断互激链。
 *
 * 纯同步实现，不依赖 React、不做 DOM 操作，模块求值期即可用，无循环依赖。
 */
type EnhancerHandle = {
  obs: MutationObserver;
  target: Node;
  options: MutationObserverInit;
};

const handles = new Set<EnhancerHandle>();
/** 暂停深度：支持嵌套（一个增强里再调另一个）时只在最外层恢复 */
let pausedDepth = 0;

/** 注册一个增强 observer；返回注销函数（组件/模块卸载时调用，避免恢复已销毁的 observer） */
export function registerEnhancer(
  obs: MutationObserver,
  target: Node,
  options: MutationObserverInit,
): () => void {
  const handle: EnhancerHandle = { obs, target, options };
  // 若注册时正处于静默窗口，先保持断开，等窗口结束统一恢复
  if (pausedDepth > 0) obs.disconnect();
  handles.add(handle);
  return () => {
    obs.disconnect();
    handles.delete(handle);
  };
}

/** 当前是否处于增强静默窗口（observer 回调可用它做早退，避免窗口边界的竞态） */
export function isEnhancePaused(): boolean {
  return pausedDepth > 0;
}

/**
 * 在静默窗口内执行一个同步 DOM 增强动作。
 * 进入时断开所有注册 observer，退出时统一恢复 —— 窗口内的 DOM 变更不进任何观察队列。
 */
export function withEnhancePaused<T>(fn: () => T): T {
  pausedDepth += 1;
  for (const h of handles) h.obs.disconnect();
  try {
    return fn();
  } finally {
    pausedDepth -= 1;
    if (pausedDepth === 0) {
      for (const h of handles) {
        try {
          h.obs.observe(h.target, h.options);
        } catch {
          // 极端情况（目标节点已被卸载）忽略，等待下次注册/卸载清理
        }
      }
    }
  }
}

/**
 * 变更精过滤：判断本批 MutationRecord 里是否新增了匹配 selector 的元素（含其子树）。
 * 扩展注入的无关节点（翻译浮层、广告位、统计图标等）直接返回 false，
 * 避免每次外部 DOM 抖动都触发全文档 querySelectorAll。
 */
export function hasAddedMatching(
  records: MutationRecord[],
  selector: string,
): boolean {
  for (const r of records) {
    for (const node of Array.from(r.addedNodes)) {
      if (node.nodeType !== 1) continue; // 只关心元素节点
      const el = node as Element;
      if (el.matches?.(selector)) return true;
      if (el.querySelector?.(selector)) return true;
    }
  }
  return false;
}
