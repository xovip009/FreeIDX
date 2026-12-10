import { useEffect, useRef, useState } from 'react';
import { checkPasswordStrength } from '@freeidx/shared';
import { useAuth } from '../store/auth';
import { useLight } from '../store/theme';
import { Turnstile } from './Turnstile';
import { sendEmailCode } from '../lib/api';
import { apiErrorMessage } from '../lib/errors';
import { useT } from '../lib/i18n';
import { IconInput } from './ui';
import { Icon } from './icons';

/** 登录/注册/找回页公告（light.loginAnnouncement）；留空不渲染 */
export function AuthAnnouncement() {
  const light = useLight();
  if (!light.loginAnnouncement) return null;
  return (
    <div role="note" className="mt-4 whitespace-pre-line rounded-[6px] bg-[rgba(0,132,255,0.08)] px-4 py-2.5 text-sm leading-6 text-foreground">
      {light.loginAnnouncement}
    </div>
  );
}

/** 提交按钮：44px 高、整行宽、6px 圆角、#409EFF 底，hover #006fe6 */
export const authSubmitCls =
  'h-[44px] w-full rounded-[6px] border-0 bg-brand text-base text-white transition-colors hover:bg-brand-hover disabled:pointer-events-none disabled:opacity-50';

/** 发送验证码按钮：38px 高、4px 圆角、主色描边字 */
const sendCodeCls =
  'h-[38px] shrink-0 rounded-[4px] border border-brand px-3 text-sm text-brand transition-colors hover:bg-[#ecf5ff] disabled:cursor-not-allowed disabled:opacity-50';

/**
 * D3 前端即时校验（与后端 core/auth/validate.ts 同口径）：
 * 用户名 ≤16 码点、无空格、仅字母数字下划线+中日韩；密码明文 ≥6 位。
 * 只做「明显非法」的提前提示，最终仍以后端校验为准（前后端同口径，不放宽）。
 */
const USERNAME_RE = /^[\p{L}\p{N}_\u4E00-\u9FA5\u1100-\u11FF\u3130-\u318F\uAC00-\uD7AF]+$/u;
type UsernameIssue = '' | 'tooLong' | 'hasSpace' | 'badFormat';
type PasswordIssue = '' | 'tooShort' | 'weak';
function checkUsername(name: string): UsernameIssue {
  const v = name.trim();
  if ([...v].length > 16) return 'tooLong';
  if (v.includes(' ') || v.includes('\u3000')) return 'hasSpace';
  if (v && !USERNAME_RE.test(v)) return 'badFormat';
  return '';
}
/**
 * A3 前端强度校验：明文态用共享纯函数判定，>=1 分（长度达标 + 字母数字）才允许提交。
 * 与后端 passwordScore 上报口径一致，防止绕过前端直接调 API 用弱口令。
 */
function checkPassword(pw: string): PasswordIssue {
  if (!pw) return '';
  if (checkPasswordStrength(pw).score === 0) return [...pw].length < 8 ? 'tooShort' : 'weak';
  return '';
}

/** 提交按钮内容（busy 时前置旋转图标 + 提交中） */
function SubmitInner({ busy, children }: { busy: boolean; children: React.ReactNode }) {
  const t = useT();
  if (!busy) return <>{children}</>;
  return (
    <span className="inline-flex items-center justify-center gap-1.5">
      <Icon name="refresh" className="size-4 animate-spin" />
      {t('submitting')}
    </span>
  );
}

/**
 * 登录表单（§4.5）：独立页（LoginPage）与弹窗（AuthModal）共用。
 * 每字段 = 图标前缀 + 输入框，提交为整行主色大按钮。
 * 成功后仅回调 onSuccess（页面模式跳首页，弹窗模式关弹窗），鉴权态刷新由 store.signIn 内部完成。
 */
export function LoginForm({ onSuccess, active = true }: { onSuccess: () => void; active?: boolean }) {
  const signIn = useAuth((s) => s.signIn);
  const t = useT();
  const [account, setAccount] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState('');
  const [tsNonce, setTsNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  /* A1：口令通过但需二步校验 → 保存票据，切到二步表单；此时无任何会话签发 */
  const [mfaTicket, setMfaTicket] = useState('');
  const [mfaCode, setMfaCode] = useState('');
  const verifyMfa = useAuth((s) => s.verifyMfa);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const r = await signIn({ account, password, turnstileToken: token || undefined });
      if (r.mfaRequired && r.ticket) {
        setMfaTicket(r.ticket);
        setMfaCode('');
      } else {
        onSuccess();
      }
    } catch (ex) {
      setErr(apiErrorMessage(ex));
    } finally {
      // token 一次性（siteverify 校验即消耗）⇒ 不论成败都重挂换发，否则密码错一次后无法重试
      setToken('');
      setTsNonce((n) => n + 1);
      setBusy(false);
    }
  };

  const submitMfa = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      await verifyMfa(mfaTicket, mfaCode);
      onSuccess();
    } catch (ex) {
      setErr(apiErrorMessage(ex));
    } finally {
      setBusy(false);
    }
  };

  // 二步表单：票据 5min 有效，失败留在此页可重试；码错误不会清票据（频控 5 次锁 15min）
  if (mfaTicket) {
    return (
      <form className="mt-5 space-y-3" onSubmit={(e) => void submitMfa(e)}>
        <p className="text-sm text-lt-grey">{t('mfa_verify_hint')}</p>
        <IconInput
          icon="key"
          id="mfa-code"
          placeholder={t('mfa_code_placeholder')}
          autoComplete="one-time-code"
          inputMode="numeric"
          value={mfaCode}
          onChange={(e) => setMfaCode(e.target.value)}
        />
        {err && <p role="alert" className="text-sm text-destructive">{err}</p>}
        <button type="submit" disabled={!mfaCode || busy} className={authSubmitCls}>
          <SubmitInner busy={busy}>{t('mfa_verify_title')}</SubmitInner>
        </button>
        <button type="button" className="w-full text-sm text-brand" onClick={() => { setMfaTicket(''); setMfaCode(''); setErr(''); }}>
          {t('cancel')}
        </button>
      </form>
    );
  }

  return (
    <form className="mt-5 space-y-3" onSubmit={(e) => void submit(e)}>
      <IconInput
        icon="user"
        id="login-account"
        placeholder={t('email_or_username')}
        autoComplete="username"
        value={account}
        onChange={(e) => setAccount(e.target.value)}
      />
      {/* 明文仅存于此，提交前由 store 走 md5 预哈希（§8.4） */}
      <IconInput
        icon="lock"
        id="login-password"
        type="password"
        placeholder={t('password')}
        autoComplete="current-password"
        value={password}
        onChange={(e) => setPassword(e.target.value)}
      />
      <Turnstile key={tsNonce} onToken={setToken} active={active} />
      {err && <p className="text-sm text-destructive">{err}</p>}
      <button type="submit" disabled={!account || !password || busy} className={authSubmitCls}>
        <SubmitInner busy={busy}>{t('login')}</SubmitInner>
      </button>
    </form>
  );
}

/**
 * 注册表单（§4.6）：Email/用户名/密码(/验证码) + 发送验证码 60s 倒计时。
 * 站点关闭注册（userCreateOn=false）时仅渲染闭站提示。
 */
export function RegisterForm({ onSuccess, active = true }: { onSuccess: () => void; active?: boolean }) {
  const setting = useAuth((s) => s.setting);
  const signUp = useAuth((s) => s.signUp);
  const t = useT();

  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [emailCode, setEmailCode] = useState('');
  const [token, setToken] = useState('');
  const [tsNonce, setTsNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [notice, setNotice] = useState('');
  const [touched, setTouched] = useState({ username: false, password: false });
  const nameIssue = checkUsername(username);
  const pwIssue = checkPassword(password);
  const nameHint = nameIssue
    ? nameIssue === 'tooLong' ? t('username_too_long')
      : nameIssue === 'hasSpace' ? t('username_no_space')
      : t('err_invalid_username')
    : '';
  const pwHint = pwIssue === 'weak' ? t('pwd_weak_hint') : pwIssue ? t('password_too_short') : '';
  const pwScore = checkPasswordStrength(password).score;
  const [cooldown, setCooldown] = useState(0);
  const [sending, setSending] = useState(false);
  const timer = useRef<number | null>(null);

  // 验证码框按「实际生效」口径渲染：后台开关打开但没有邮件账号池时，后端按验证关闭降级（§11.3），
  // 此时仍显示验证码输入框会给出「必填但发码永远失败」的死路。mailOn 缺省（旧缓存/未下发）视为可用。
  const emailOn = Boolean(setting?.userCreateEmailOn) && setting?.mailOn !== false;
  const createOn = setting?.userCreateOn !== false;

  /** 倒计时由发码成功启动一次 interval（不再依赖 cooldown，避免每秒重建定时器） */
  const startCooldown = () => {
    setCooldown(60);
    if (timer.current) window.clearInterval(timer.current);
    timer.current = window.setInterval(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
  };

  // 归零即停表；卸载清理（两处都幂等）
  useEffect(() => {
    if (cooldown === 0 && timer.current) {
      window.clearInterval(timer.current);
      timer.current = null;
    }
  }, [cooldown]);
  useEffect(
    () => () => {
      if (timer.current) window.clearInterval(timer.current);
    },
    [],
  );

  const sendCode = async () => {
    setErr('');
    setNotice('');
    setSending(true);
    try {
      await sendEmailCode({ scene: 'user_create', email, turnstileToken: token || undefined });
      setNotice(t('code_sent_notice'));
      startCooldown();
    } catch (ex) {
      setErr(apiErrorMessage(ex));
    } finally {
      // token 一次性：发码即消耗 ⇒ 不论成败都重挂换发，注册提交需重新获取
      setToken('');
      setTsNonce((n) => n + 1);
      setSending(false);
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setErr('');
    setTouched({ username: true, password: true });
    if (nameIssue || pwIssue) { setBusy(false); return; } // D3：前端先拦，避免无谓发码/请求
    try {
      await signUp({ username, email, password, emailCode: emailOn ? emailCode : undefined, turnstileToken: token || undefined, passwordScore: pwScore });
      onSuccess();
    } catch (ex) {
      setErr(apiErrorMessage(ex));
    } finally {
      // token 一次性 ⇒ 不论成败都重挂换发
      setToken('');
      setTsNonce((n) => n + 1);
      setBusy(false);
    }
  };

  if (!createOn) {
    return <p className="text-sm text-lt-grey">{t('registration_closed')}</p>;
  }

  return (
    <form className="mt-5 space-y-3" onSubmit={(e) => void submit(e)}>
      <IconInput
        icon="envelope"
        id="reg-email"
        type="email"
        placeholder={t('email')}
        autoComplete="email"
        value={email}
        onChange={(e) => setEmail(e.target.value)}
      />
      <IconInput
        icon="user"
        id="reg-username"
        placeholder={t('username_label')}
        autoComplete="username"
        value={username}
        aria-invalid={touched.username && Boolean(nameHint)}
        aria-describedby={touched.username && nameHint ? 'reg-username-hint' : undefined}
        onChange={(e) => setUsername(e.target.value)}
        onBlur={() => setTouched((s) => ({ ...s, username: true }))}
      />
      {touched.username && nameHint && <p id="reg-username-hint" role="alert" className="-mt-1 text-xs text-destructive">{nameHint}</p>}
      {/* 明文仅存于此，提交前由 store 走 md5 预哈希（§8.4） */}
      <IconInput
        icon="lock"
        id="reg-password"
        type="password"
        placeholder={t('password')}
        autoComplete="new-password"
        value={password}
        aria-invalid={touched.password && Boolean(pwHint)}
        aria-describedby={touched.password && pwHint ? 'reg-password-hint' : undefined}
        onChange={(e) => setPassword(e.target.value)}
        onBlur={() => setTouched((s) => ({ ...s, password: true }))}
      />
      {touched.password && pwHint && <p id="reg-password-hint" role="alert" className="-mt-1 text-xs text-destructive">{pwHint}</p>}
      {/* A3 强度条：4 档色块，实时反映明文强度；色块 UI 不依赖后端 */}
      {password && (
        <div className="-mt-1 flex items-center gap-2" aria-label={t('pwd_strength')}>
          <div className="flex flex-1 gap-1">
            {[1, 2, 3].map((n) => (
              <span key={n} className={`h-1 flex-1 rounded-full ${pwScore >= n ? (pwScore <= 1 ? 'bg-destructive' : pwScore === 2 ? 'bg-warning' : 'bg-success') : 'bg-muted'}`} />
            ))}
          </div>
          <span className="text-xs text-lt-grey">{t(`pwd_strength_${pwScore}` as 'pwd_strength_0')}</span>
        </div>
      )}
      {emailOn && (
        <div className="flex items-stretch gap-2">
          <div className="min-w-0 flex-1">
            <IconInput
              icon="key"
              id="reg-code"
              placeholder={t('verify_code')}
              value={emailCode}
              onChange={(e) => setEmailCode(e.target.value)}
            />
          </div>
          <button
            type="button"
            className={sendCodeCls}
            disabled={cooldown > 0 || !email || sending}
            onClick={() => void sendCode()}
          >
            {sending ? t('sending') : cooldown > 0 ? t('send_code_success', { cooldown }) : t('send_verification_code')}
          </button>
        </div>
      )}
      <Turnstile key={tsNonce} onToken={setToken} active={active} />
      {notice && <p className="text-sm text-success">{notice}</p>}
      {err && <p className="text-sm text-destructive">{err}</p>}
      <button type="submit" disabled={!username || !email || !password || Boolean(nameIssue || pwIssue) || busy} className={authSubmitCls}>
        <SubmitInner busy={busy}>{t('next_step')}</SubmitInner>
      </button>
    </form>
  );
}