/**
 * B2 前端遥测采集（全局挂载）：脚本错误 / Promise 拒绝 / 核心网页指标（LCP/FCP/CLS）。
 * 设计约束：
 *  - 只读采集、批量上报，采集与上报异常一律静默，绝不影响页面；
 *  - 同 vid 60 秒冷却由服务端控制，前端只在页面卸载/定时（30s）时 flush 一次；
 *    冷却拒绝（accepted=0）的批次整批回滚入队，等下一次 flush 重试，不丢数据；
 *  - 不在客户端暴露任何服务端密钥，vid 为本地随机 ID。
 */
import { useEffect } from 'react';
import { apiSend } from '../lib/api';
import { drain, pushItem, rollback } from '../lib/telemetry-queue';
import { visitorId } from '../lib/telemetry-id';

interface Metric {
  kind: 'js_error' | 'promise_error' | 'lcp' | 'cls' | 'fcp' | 'inp';
  value: number;
}

const MAX_QUEUE = 20;

/** 安装全局采集器；返回卸载函数 */
export function installTelemetry(): () => void {
  const queue: Metric[] = [];
  const vid = visitorId();
  let timer = 0;
  /** INP 峰值收割钩子：由下方的 event observer 注入，flush 前调用一次 */
  let inpFlush: (() => void) | undefined;

  const push = (m: Metric) => pushItem(queue, m, MAX_QUEUE);

  const flush = () => {
    inpFlush?.(); // 先把本周期 INP 峰值入队，再一起 drain
    if (queue.length === 0) return;
    const items = drain(queue);
    /* 服务端 60s 冷却会回 accepted:0；前端 30s flush 必须把整批放回队列，
       否则冷却窗口内的错误/指标永久丢失。accepted 缺失按旧服务端语义视为已接收。 */
    void apiSend<{ accepted: number; retryAfterMs?: number }>('POST', '/api/telemetry', { vid, items })
      .then((r) => {
        if (r.accepted === 0) rollback(queue, items, MAX_QUEUE);
      })
      .catch(() => {
        /* 网络失败同样回滚，下一次 flush 重试；整体仍保持 fail-soft 不打扰用户 */
        rollback(queue, items, MAX_QUEUE);
      });
  };

  const onError = (e: ErrorEvent) => {
    push({ kind: 'js_error', value: 0 });
    void e;
  };
  const onRejection = (_e: PromiseRejectionEvent) => {
    push({ kind: 'promise_error', value: 0 });
  };
  window.addEventListener('error', onError);
  window.addEventListener('unhandledrejection', onRejection);
  window.addEventListener('pagehide', flush);
  timer = window.setInterval(flush, 30_000);

  /* 核心网页指标：LCP/FCP/CLS/INP，用浏览器原生 PerformanceObserver，缺失则跳过 */
  const observers: PerformanceObserver[] = [];
  try {
    if (typeof PerformanceObserver !== 'undefined') {
      const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
      if (nav) push({ kind: 'fcp', value: Math.round(nav.responseEnd - nav.startTime) });

      const lcp = new PerformanceObserver((list) => {
        const entries = list.getEntries();
        const last = entries[entries.length - 1];
        if (last) push({ kind: 'lcp', value: Math.round(last.startTime) });
      });
      lcp.observe({ type: 'largest-contentful-paint', buffered: true });
      observers.push(lcp);

      const cls = new PerformanceObserver((list) => {
        let score = 0;
        for (const e of list.getEntries()) {
          if (!(e as PerformanceEntry & { hadRecentInput?: boolean }).hadRecentInput) score += (e as PerformanceEntry & { value?: number }).value ?? 0;
        }
        if (score > 0) push({ kind: 'cls', value: score });
      });
      cls.observe({ type: 'layout-shift', buffered: true });
      observers.push(cls);

      /**
       * D2 INP（Interaction to Next Paint）：替换旧 FID 的核心指标，反映最坏交互响应。
       * 浏览器只在 `event` 条目里给 `duration`（含处理+渲染），取页面生命周期内的最大值上报。
       * 注意：INP 不是每帧 push（会把 60s 冷却窗口占满），而是在 flush/pagehide 时取一次历史最大值，
       * 与 LCP「只报最终值」同口径。Safari 尚不支持 event 条目 observe，catch 跳过即可。
       */
      let inpMax = 0;
      const flushInp = () => {
        if (inpMax > 0) {
          push({ kind: 'inp', value: Math.round(inpMax) });
          inpMax = 0; // 已入队，重置避免下一次 flush 重复上报同一峰值
        }
      };
      try {
        const inp = new PerformanceObserver((list) => {
          for (const e of list.getEntries()) {
            const d = (e as PerformanceEntry & { duration?: number }).duration ?? 0;
            if (d > inpMax) inpMax = d;
          }
        });
        inp.observe({ type: 'event', buffered: true, durationThreshold: 40 } as PerformanceObserverInit);
        observers.push(inp);
        /* 把 INP 峰值收割接进现有 flush/pagehide 链路，不新增定时器 */
        inpFlush = flushInp;
      } catch {
        /* 浏览器不支持 event 条目（如 Safari）：INP 静默跳过 */
      }
    }
  } catch {
    /* 浏览器不支持的性能条目：跳过 */
  }

  return () => {
    window.removeEventListener('error', onError);
    window.removeEventListener('unhandledrejection', onRejection);
    window.removeEventListener('pagehide', flush);
    window.clearInterval(timer);
    flush();
    observers.forEach((o) => o.disconnect());
  };
}

/** 挂载点组件：仅在客户端安装一次，不渲染任何 DOM */
export function Telemetry() {
  useEffect(() => installTelemetry(), []);
  return null;
}
