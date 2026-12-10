/**
 * 密码强度分级（A3）：纯函数、零依赖，前端实时校验与后端注册/改密共用同一口径。
 *
 * 前端入参是明文（提交前才 md5 预哈希），后端收到的是预哈希 32hex——因此强度只能在
 * **前端明文态**判断，后端只做「前端上报分数是否达标」的兜底校验（防绕过前端直接调 API）。
 * 规则显式、可单测，不依赖运行时推断。
 */

export const MIN_PASSWORD_LENGTH = 8;
/** 允许注册/改密的最低强度档：1=一般（长度达标且含两类字符） */
export const MIN_PASSWORD_SCORE = 1;

export interface PasswordStrength {
  /** 0=不合格 1=一般 2=良好 3=强 */
  score: number;
  /** 命中的规则键，前端据此取词条 */
  issues: PasswordIssue[];
}

export type PasswordIssue =
  | 'tooShort'
  | 'singleCase'
  | 'noDigit'
  | 'noLetter'
  | 'tooLong'
  | 'common'
  | 'repetitive';

/** 常见弱口令（小写化比对），命中直接判 0 分 */
const COMMON = new Set([
  'password', 'password123', '12345678', '123456789', 'qwerty123', 'qwertyuiop',
  'abc12345', 'admin123', 'adminadmin', 'iloveyou', 'letmein123', 'welcome123',
  '11111111', '00000000', '65432101', 'passw0rd', 'p@ssw0rd', '123123123',
]);

/** 连续重复数字/字母（如 aaaaaaaa / 12345678 已由 COMMON 覆盖，这里补通用重复与单调序列） */
function isRepetitive(lower: string): boolean {
  if (/^(.)\1+$/.test(lower)) return true;
  const digits = lower.match(/\d+/g)?.join('') ?? '';
  if (digits.length >= 6) {
    let asc = true;
    let desc = true;
    for (let i = 1; i < digits.length; i++) {
      const d = digits.charCodeAt(i) - digits.charCodeAt(i - 1);
      if (d !== 1) asc = false;
      if (d !== -1) desc = false;
    }
    if (asc || desc) return true;
  }
  return false;
}

/**
 * 按明文判定强度。空串返回 0 + tooShort；长度上限 128（防止超长口令把 PBKDF2 拖慢）。
 * 计分：达标长度 +1；同时含大小写 +1；含数字 +1；含符号 +1；命中 common/repetitive 归零。
 */
export function checkPasswordStrength(plain: string): PasswordStrength {
  const issues: PasswordIssue[] = [];
  const len = [...plain].length;
  if (len === 0 || len < MIN_PASSWORD_LENGTH) issues.push('tooShort');
  if (len > 128) issues.push('tooLong');
  const lower = plain.toLowerCase();
  if (COMMON.has(lower)) issues.push('common');
  if (isRepetitive(lower)) issues.push('repetitive');
  if (!/[a-z]/.test(plain) || !/[A-Z]/.test(plain)) issues.push('singleCase');
  if (!/\d/.test(plain)) issues.push('noDigit');
  if (!/[a-zA-Z]/.test(plain)) issues.push('noLetter');
  if (issues.includes('tooShort') || issues.includes('tooLong') || issues.includes('common') || issues.includes('repetitive')) {
    return { score: 0, issues };
  }
  let score = 1;
  if (!issues.includes('singleCase')) score++;
  if (/\d/.test(plain)) score++;
  if (/[^\w]/.test(plain)) score++;
  return { score: Math.min(3, score), issues };
}

/** 是否可用于注册/改密：分数 >= MIN_PASSWORD_SCORE */
export function isStrongEnough(plain: string): boolean {
  return checkPasswordStrength(plain).score >= MIN_PASSWORD_SCORE;
}
