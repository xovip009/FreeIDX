/**
 * D1 PWA 安装引导：监听 beforeinstallprompt，展示可关闭的引导条；
 * 用户关闭或完成安装后写入 localStorage，冷静期 7 天内不再打扰。
 * 浏览器不支持时组件不渲染（渐进增强，与 sw 注册失败静默同口径）。
 */
import { useEffect, useState } from 'react';
import { useT } from '../lib/i18n';
import { Icon } from './icons';

interface InstallPrompt extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const DISMISS_KEY = 'freeidx:pwa-install-dismissed';
const COOLDOWN_MS = 7 * 24 * 3600_000;

function dismissed(): boolean {
  try {
    const v = Number(localStorage.getItem(DISMISS_KEY));
    return Boolean(v) && Date.now() - v < COOLDOWN_MS;
  } catch {
    return false;
  }
}

function rememberDismiss(): void {
  try {
    localStorage.setItem(DISMISS_KEY, String(Date.now()));
  } catch {
    /* 隐私模式不记忆 */
  }
}

export function PwaInstallBanner() {
  const t = useT();
  const [prompt, setPrompt] = useState<InstallPrompt | null>(null);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (dismissed()) return;
    const onBefore = (e: Event) => {
      e.preventDefault();
      setPrompt(e as InstallPrompt);
      setVisible(true);
    };
    const onInstalled = () => {
      setVisible(false);
      setPrompt(null);
      rememberDismiss();
    };
    window.addEventListener('beforeinstallprompt', onBefore);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBefore);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const close = () => {
    setVisible(false);
    rememberDismiss();
  };
  const install = async () => {
    if (!prompt) return;
    await prompt.prompt();
    await prompt.userChoice.catch(() => undefined);
    close();
  };

  if (!visible) return null;
  return (
    <div
      role="region"
      aria-label={t('pwa_install_title')}
      className="fixed bottom-4 left-1/2 z-[1040] flex w-[min(92vw,30rem)] -translate-x-1/2 items-center gap-3 rounded-lg border border-line bg-card px-4 py-3 shadow-lg"
    >
      <Icon name="plus_circle" className="size-5 shrink-0 text-brand" />
      <p className="min-w-0 flex-1 text-sm text-foreground">{t('pwa_install_hint')}</p>
      <button type="button" onClick={() => void install()} className="shrink-0 rounded bg-brand px-3 py-1 text-sm text-white">
        {t('pwa_install_btn')}
      </button>
      <button type="button" onClick={close} aria-label={t('pwa_install_close')} className="shrink-0 text-muted hover:text-foreground">
        <Icon name="close" className="size-4" />
      </button>
    </div>
  );
}
