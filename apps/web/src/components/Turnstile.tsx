/**
 * Cloudflare Turnstile 挂件（T2-10，人机验证替代图形验证码）。
 * 无 VITE_TURNSTILE_SITEKEY ⇒ 本地/测试现实：不渲染、token 直接以 '' 回调（后端无 TURNSTILE_SECRET 时直通，铁律 8）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../lib/i18n';

const SCRIPT_SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js';

declare global {
  interface Window {
    turnstile?: {
      render: (
        el: HTMLElement | string,
        opts: {
          sitekey: string;
          callback: (token: string) => void;
          'expired-callback'?: () => void;
          'error-callback'?: () => void;
          theme?: 'light' | 'dark' | 'auto';
        },
      ) => string;
      remove?: (id: string) => void;
    };
  }
}

function turnstileSitekey(): string {
  return import.meta.env.VITE_TURNSTILE_SITEKEY ?? '';
}

export function turnstileDisabled(): boolean {
  return !turnstileSitekey();
}

/** 全局加载 Promise：同一脚本只注入一次；失败后必须清缓存并移除失败节点，重试才能重新发起加载 */
let scriptPromise: Promise<boolean> | null = null;

/** 失败重试：清掉失败的 script 节点（readyState 已是 loaded，留着会被误判为已就绪）+ 清 Promise 缓存 */
function resetScript(): void {
  scriptPromise = null;
  if (typeof document !== 'undefined') {
    for (const el of document.querySelectorAll<HTMLScriptElement>(`script[src^="${SCRIPT_SRC}"]`)) el.remove();
  }
}

function loadScript(): Promise<boolean> {
  if (typeof document === 'undefined') return Promise.resolve(false);
  if (window.turnstile) return Promise.resolve(true);
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise((resolve) => {
    const existing = document.querySelector<HTMLScriptElement>(`script[src^="${SCRIPT_SRC}"]`);
    const onReady = () => resolve(true);
    if (existing) {
      // 已存在 script：若它已加载完毕，load 事件不会再触发，只挂监听会让 Promise 永不 resolve
      // → turnstile.render 不执行 → 表单被「请完成验证」永久拦下；故先按 readyState 判定。
      // TS lib.dom 的 HTMLScriptElement 未声明 readyState（运行时存在），故按结构读取
      const ready = (existing as { readyState?: string }).readyState;
      const done = ready === 'complete' || ready === 'loaded';
      if (done || window.turnstile) {
        resolve(true);
        return;
      }
      existing.addEventListener('load', onReady, { once: true });
      existing.addEventListener('error', () => resolve(false), { once: true });
      return;
    }
    const s = document.createElement('script');
    s.src = `${SCRIPT_SRC}?render=explicit`;
    s.async = true;
    s.defer = true;
    s.onload = onReady;
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
  // 失败不缓存：下一次 loadScript（点重试）会重新注入脚本
  void scriptPromise.then((ok) => {
    if (!ok) scriptPromise = null;
  });
  return scriptPromise;
}

export type TurnstileStatus = 'loading' | 'ready' | 'failed';

interface TurnstileProps {
  onToken: (token: string) => void;
  /** 加载/渲染状态上报：调用方据此区分「未完成验证」与「加载失败」，给出不同提示 */
  onStatus?: (status: TurnstileStatus) => void;
  /** 表单 tab 缓存时隐藏的一方不渲染挂件（隐藏容器尺寸为 0 会让 Turnstile 初始化失败） */
  active?: boolean;
}

export function Turnstile({ onToken, onStatus, active = true }: TurnstileProps) {
  const t = useT();
  const sitekey = turnstileSitekey();
  const ref = useRef<HTMLDivElement>(null);
  const tokenCb = useRef(onToken);
  tokenCb.current = onToken;
  const statusCb = useRef(onStatus);
  statusCb.current = onStatus;
  const [status, setStatus] = useState<TurnstileStatus>('loading');
  const [nonce, setNonce] = useState(0);

  const report = useCallback((s: TurnstileStatus) => {
    setStatus(s);
    statusCb.current?.(s);
  }, []);

  useEffect(() => {
    if (!active) {
      // tab 切换缓存：隐藏的表单不初始化挂件，并清掉上一轮 token（切回需重新验证）
      tokenCb.current('');
      return;
    }
    if (!sitekey) {
      // 禁用态：占位表单仍需 token ⇒ 以空串放行
      tokenCb.current('');
      report('ready');
      return;
    }
    let widgetId = '';
    let cancelled = false;
    report('loading');
    void loadScript().then((ok) => {
      if (cancelled) return;
      if (!ok || !ref.current || !window.turnstile) {
        report('failed');
        return;
      }
      try {
        widgetId = window.turnstile.render(ref.current, {
          sitekey,
          callback: (tok) => {
            tokenCb.current(tok);
            report('ready');
          },
          'expired-callback': () => tokenCb.current(''),
          'error-callback': () => {
            tokenCb.current('');
            report('failed');
          },
        });
        report('ready');
      } catch {
        report('failed');
      }
    });
    return () => {
      cancelled = true;
      if (widgetId && window.turnstile?.remove) window.turnstile.remove(widgetId);
    };
  }, [sitekey, nonce, report, active]);

  if (!sitekey) return null;

  const retry = () => {
    // 关键：失败后必须移除失败节点并清 Promise 缓存，否则重试只会复用旧的失败结果
    resetScript();
    report('loading');
    setNonce((n) => n + 1);
  };

  return (
    <div className="my-2" hidden={!active}>
      <div ref={ref} className="cf-turnstile" hidden={status === 'failed'} />
      {status === 'failed' && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-2 rounded-[4px] border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive"
        >
          <span>{t('captcha_load_failed')}</span>
          <button
            type="button"
            className="rounded-[4px] border border-destructive/40 px-2 py-1 font-medium hover:bg-destructive/10"
            onClick={retry}
          >
            {t('retry_btn')}
          </button>
        </div>
      )}
    </div>
  );
}
