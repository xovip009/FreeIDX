/**
 * 代码块轻量语法高亮（A2）：纯函数、不依赖 DOM。
 *
 * 输出 token 序列而非 HTML 字符串，web 侧据此用 createTextNode/createElement 重建，
 * 全程不经 innerHTML —— 天然免疫 XSS，即便代码内容含 <script> 也只是文本节点。
 *
 * 词法规则刻意通用（不做完整语法解析）：覆盖注释 / 字符串 / 数字 / 关键字 / 内置名 / 函数名。
 * 目标是「看起来像高亮」而非编译器级准确，故单一规则集跨语言复用，仅关键字表按语言族微调。
 */

export type CodeTokenKind = 'plain' | 'keyword' | 'string' | 'comment' | 'number' | 'builtin' | 'func';

export interface CodeToken {
  kind: CodeTokenKind;
  text: string;
}

/** 语言别名归一：tsx/jsx 并入 ts/js，shell/zsh 并入 bash 等 */
export function normalizeLang(lang: string): string {
  const l = String(lang || '').toLowerCase().trim();
  if (/^(js|jsx|javascript|mjs|cjs)$/.test(l)) return 'js';
  if (/^(ts|tsx|typescript)$/.test(l)) return 'ts';
  if (/^(py|python)$/.test(l)) return 'python';
  if (/^(sh|shell|zsh|bash)$/.test(l)) return 'bash';
  if (/^(c\+\+|cpp|cxx|cc)$/.test(l)) return 'cpp';
  if (/^(csharp|cs)$/.test(l)) return 'csharp';
  if (/^(html|htm|xml|svg)$/.test(l)) return 'html';
  if (/^(yml)$/.test(l)) return 'yaml';
  return l;
}

/** 通用关键字：绝大多数语言共有的控制流/声明词 */
const COMMON_KEYWORDS =
  'if else for while do break continue return switch case default try catch finally throw new delete typeof instanceof void ' +
  'class extends super this static public private protected import export from as const let var function async await yield ' +
  'true false null undefined nil none and or not in is of then end endif function def lambda pass raise except with del global nonlocal';
/** 语言特有关键字（追加） */
const LANG_KEYWORDS: Record<string, string> = {
  sql: 'select insert update delete create drop alter table from where join left right inner outer on group by order having limit offset union distinct as and or not null is exists between values into set primary key foreign references index view transaction commit rollback',
  css: 'important media supports keyframes import charset namespace',
  bash: 'then fi elif esac function local echo export source alias unset set read',
  yaml: 'true false null yes no on off',
  go: 'package func struct interface map chan go defer range type var const',
  rust: 'fn let mut match impl trait struct enum pub use mod crate self where move ref',
};
/** 内置名：常见 API / 类型（高亮为 builtin，弱于关键字） */
const BUILTINS =
  'console window document Math JSON Object Array String Number Boolean Promise Date RegExp Map Set Symbol Error ' +
  'print len range dict list tuple str int float bool open input super self cls ' +
  'System Console String Integer Boolean List Dictionary var int string bool float double long char void auto nullptr true false';

const KW = new Set(COMMON_KEYWORDS.split(/\s+/));
const BI = new Set(BUILTINS.split(/\s+/));
const KW_BY_LANG: Record<string, Set<string>> = Object.fromEntries(
  Object.entries(LANG_KEYWORDS).map(([k, v]) => [k, new Set(v.split(/\s+/))]),
);

/** 标识符起始/延续字符（含 $ 与 _，兼顾 JS 与多数语言） */
function isIdStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch);
}
function isIdPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch);
}
function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9';
}

/**
 * 把代码切成高亮 token。相邻同类 token 合并，减少 DOM 节点。
 * 纯函数：相同输入恒得相同输出，无副作用。
 */
export function tokenizeCode(code: string, lang = ''): CodeToken[] {
  const src = String(code ?? '');
  const language = normalizeLang(lang);
  const hashComment = language === 'python' || language === 'bash' || language === 'yaml' || language === 'ruby' || language === 'sql';
  const out: CodeToken[] = [];
  const push = (kind: CodeTokenKind, text: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.kind === kind) last.text += text;
    else out.push({ kind, text });
  };

  let i = 0;
  let lineStart = true;
  const n = src.length;
  while (i < n) {
    const ch = src[i] as string;

    // 行尾注释：// 与 /* */（C 系 / JS / CSS / Go / Rust / Java 等）
    if (ch === '/' && src[i + 1] === '/') {
      let j = i + 2;
      while (j < n && src[j] !== '\n') j++;
      push('comment', src.slice(i, j));
      i = j;
      continue;
    }
    if (ch === '/' && src[i + 1] === '*') {
      let j = i + 2;
      while (j < n && !(src[j] === '*' && src[j + 1] === '/')) j++;
      j = j < n ? j + 2 : n;
      push('comment', src.slice(i, j));
      i = j;
      continue;
    }
    // # 行注释：仅 python/bash/yaml/ruby/sql，且必须在行首（忽略前导空白）
    if (hashComment && ch === '#' && lineStart) {
      let j = i + 1;
      while (j < n && src[j] !== '\n') j++;
      push('comment', src.slice(i, j));
      i = j;
      continue;
    }
    // -- SQL 行注释
    if (language === 'sql' && ch === '-' && src[i + 1] === '-') {
      let j = i + 2;
      while (j < n && src[j] !== '\n') j++;
      push('comment', src.slice(i, j));
      i = j;
      continue;
    }

    // 字符串：' " `，处理反斜杠转义
    if (ch === "'" || ch === '"' || ch === '`') {
      const quote = ch;
      let j = i + 1;
      while (j < n) {
        if (src[j] === '\\') {
          j += 2;
          continue;
        }
        if (src[j] === quote) {
          j++;
          break;
        }
        j++;
      }
      push('string', src.slice(i, j));
      i = j;
      lineStart = false;
      continue;
    }

    // 数字：整数/小数/十六进制
    if (isDigit(ch)) {
      let j = i + 1;
      while (j < n && (isDigit(src[j] as string) || src[j] === '.' || /[a-fA-FxX]/.test(src[j] as string))) j++;
      push('number', src.slice(i, j));
      i = j;
      lineStart = false;
      continue;
    }

    // 标识符：关键字 / 内置名 / 函数名 / 普通
    if (isIdStart(ch)) {
      let j = i + 1;
      while (j < n && isIdPart(src[j] as string)) j++;
      const word = src.slice(i, j);
      const lower = word.toLowerCase();
      let kind: CodeTokenKind = 'plain';
      if (KW.has(lower) || KW_BY_LANG[language]?.has(lower)) kind = 'keyword';
      else if (BI.has(word) || BI.has(lower)) kind = 'builtin';
      else {
        // 函数名：后面（可含空白）紧跟 '('
        let k = j;
        while (k < n && (src[k] === ' ' || src[k] === '\t')) k++;
        if (src[k] === '(') kind = 'func';
      }
      push(kind, word);
      i = j;
      lineStart = false;
      continue;
    }

    // 其余单字符
    push('plain', ch);
    if (ch === '\n') lineStart = true;
    else if (ch !== ' ' && ch !== '\t' && ch !== '\r') lineStart = false;
    i++;
  }
  return out;
}
