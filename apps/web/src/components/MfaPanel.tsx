/**
 * 两步验证管理面板（A1）：登录后在「个人中心 → 安全设置」使用。
 * 流程：查询状态 → setup 拿 secret/otpauth URI → 用户用验证器 App 生成 6 位码 → enable 拿一次性恢复码。
 * 关闭需密码 + 当前码双要素。全程错误就地提示，不阻断其它设置。
 */
import { useEffect, useState } from 'react';
import { useT } from '../lib/i18n';
import { apiErrorMessage } from '../lib/errors';
import { mfaDisable, mfaEnable, mfaRegenerateRecovery, mfaSetup, mfaStatus, type MfaSetup } from '../lib/api';
import { Button, IconInput } from './ui';

export function MfaPanel() {
  const t = useT();
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [recoveryLeft, setRecoveryLeft] = useState<number | null>(null);
  const [setup, setSetup] = useState<MfaSetup | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [recovery, setRecovery] = useState<string[]>([]);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    void mfaStatus()
      .then((r) => {
        setEnabled(r.enabled);
        setRecoveryLeft(r.recoveryCount ?? 0);
      })
      .catch((e) => setErr(apiErrorMessage(e, t('operation_failed'))));
  }, [t]);

  const startSetup = async () => {
    setBusy(true);
    setErr('');
    try {
      setSetup(await mfaSetup());
      setCode('');
    } catch (e) {
      setErr(apiErrorMessage(e, t('operation_failed')));
    } finally {
      setBusy(false);
    }
  };

  const confirmEnable = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await mfaEnable(code);
      setRecovery(r.recoveryCodes);
      setRecoveryLeft(r.recoveryCodes.length);
      setSetup(null);
      setCode('');
      setEnabled(true);
    } catch (e) {
      setErr(apiErrorMessage(e, t('operation_failed')));
    } finally {
      setBusy(false);
    }
  };

  const confirmDisable = async () => {
    setBusy(true);
    setErr('');
    try {
      await mfaDisable(password, code);
      setEnabled(false);
      setRecoveryLeft(0);
      setCode('');
      setPassword('');
      setRecovery([]);
    } catch (e) {
      setErr(apiErrorMessage(e, t('operation_failed')));
    } finally {
      setBusy(false);
    }
  };

  const regenerate = async () => {
    setBusy(true);
    setErr('');
    try {
      const r = await mfaRegenerateRecovery(password, code);
      setRecovery(r.recoveryCodes);
      setRecoveryLeft(r.recoveryCodes.length);
      setPassword('');
      setCode('');
    } catch (e) {
      setErr(apiErrorMessage(e, t('operation_failed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-medium">{t('mfa_title')}</p>
          <p className="text-xs text-muted-foreground">{enabled === null ? '…' : t(enabled ? 'mfa_status_on' : 'mfa_status_off')}</p>
        </div>
        {enabled === false && !setup && (
          <Button size="sm" loading={busy} onClick={() => void startSetup()}>{t('mfa_enable')}</Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">{t('mfa_desc')}</p>
      {err && <p role="alert" className="text-xs text-destructive">{err}</p>}

      {setup && (
        <div className="rounded border border-border/60 p-3">
          <p className="text-xs text-muted-foreground">{t('mfa_secret_hint')}</p>
          <p className="mt-1 break-all font-mono text-sm tracking-wider">{setup.secret}</p>
          <div className="mt-3 flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <IconInput icon="key" id="mfa-setup-code" placeholder={t('mfa_code_placeholder')} inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} />
            </div>
            <Button size="sm" loading={busy} disabled={!/^\d{6}$/.test(code)} onClick={() => void confirmEnable()}>{t('mfa_enable')}</Button>
          </div>
        </div>
      )}

      {recovery.length > 0 && (
        <div className="rounded border border-success/40 bg-success/5 p-3">
          <p className="text-sm font-medium text-success">{t('mfa_recovery_title')}</p>
          <p className="mt-1 text-xs text-muted-foreground">{t('mfa_recovery_hint')}</p>
          <ul className="mt-2 grid grid-cols-2 gap-1 font-mono text-sm">
            {recovery.map((c) => <li key={c}>{c}</li>)}
          </ul>
        </div>
      )}

      {enabled === true && (
        <>
          <div className="flex items-center justify-between rounded border border-border/60 p-3">
            <p className="text-xs text-muted-foreground">
              {t('mfa_recovery_left')}
              <span className="ml-1 font-medium text-foreground">{recoveryLeft ?? '…'}</span>
            </p>
          </div>

          <div className="rounded border border-border/60 p-3">
            <p className="text-xs text-muted-foreground">{t('mfa_regen_hint')}</p>
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <IconInput icon="lock" id="mfa-regen-password" type="password" placeholder={t('password')} value={password} onChange={(e) => setPassword(e.target.value)} />
              <IconInput icon="key" id="mfa-regen-code" placeholder={t('mfa_code_placeholder')} inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} />
              <Button size="sm" loading={busy} disabled={!password || !code} onClick={() => void regenerate()}>{t('mfa_regen')}</Button>
            </div>
          </div>

          <div className="rounded border border-border/60 p-3">
            <p className="text-xs text-muted-foreground">{t('mfa_disabled_hint')}</p>
            <div className="mt-2 flex flex-col gap-2 sm:flex-row">
              <IconInput icon="lock" id="mfa-disable-password" type="password" placeholder={t('password')} value={password} onChange={(e) => setPassword(e.target.value)} />
              <IconInput icon="key" id="mfa-disable-code" placeholder={t('mfa_code_placeholder')} inputMode="numeric" value={code} onChange={(e) => setCode(e.target.value)} />
              <Button size="sm" loading={busy} disabled={!password || !code} onClick={() => void confirmDisable()}>{t('mfa_disable')}</Button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
