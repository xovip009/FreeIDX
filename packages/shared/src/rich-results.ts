/**
 * FAQ / HowTo 结构化数据提取（C1）：纯函数、无 DOM。
 *
 * 从写时定稿的正文 HTML（sanitize 后、受控标签）里识别两类富媒体结构：
 *  - FAQ：`<h2|h3>含问号的标题</h2|h3>` 紧跟 `<p>答案</p>`，至少 2 组；
 *  - HowTo：`<h2|h3>步骤序号标题</h2|h3>` 紧跟段落/列表，至少 2 步。
 *
 * 判定刻意保守（宁缺毋滥）：普通文章的标题不会被误判成问答或步骤，
 * 只有显式问号 / 序号词才命中。任何情况下都不改变正文，仅输出结构化数据候选。
 */

export interface FaqEntry {
  name: string;
  text: string;
}
export interface HowToStep {
  name: string;
  text: string;
}
export interface RichResults {
  faq: FaqEntry[];
  howTo: HowToStep[];
}

/** 基础实体解码：写时定稿只产生这几种，够用且确定性 */
function decode(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

/** 去标签 + 解码 + 压缩空白 */
function textOf(html: string): string {
  return decode(String(html ?? '').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
}

/** 步骤标题：中文「步骤/第N步/第N步：」或英文 Step N */
const STEP_RE = /^(?:步骤[一二三四五六七八九十0-9]*[：:、.\s]|第\s*[0-9一二三四五六七八九十]+\s*步|step\s*\d+)/i;
/** FAQ 标题：含中英文问号 */
const QUESTION_RE = /[?？]/;

interface Block {
  heading: string;
  body: string;
}

/** 提取 `<h2|h3>标题</h2|h3>` + 紧随的 `<p|ol|ul>内容</...>` 配对 */
function blocksOf(html: string): Block[] {
  const src = String(html ?? '');
  const re = /<h([23])\b[^>]*>([\s\S]*?)<\/h\1>\s*<(p|ol|ul)\b[^>]*>([\s\S]*?)<\/\3>/gi;
  const out: Block[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(src))) {
    const heading = textOf(m[2] ?? '');
    const body = textOf(m[4] ?? '');
    if (heading && body) out.push({ heading, body });
  }
  return out;
}

/**
 * 从正文 HTML 提取 FAQ/HowTo 候选。
 * 空值/无匹配一律返回空数组，不抛错；结果可无损判定（纯函数）。
 */
export function extractRichResults(html: string): RichResults {
  const blocks = blocksOf(html);
  const faq: FaqEntry[] = [];
  const howTo: HowToStep[] = [];
  for (const b of blocks) {
    if (QUESTION_RE.test(b.heading)) faq.push({ name: b.heading, text: b.body });
    else if (STEP_RE.test(b.heading)) howTo.push({ name: b.heading, text: b.body });
  }
  // 至少 2 组才输出，避免单条问答/单步被当富媒体
  return {
    faq: faq.length >= 2 ? faq : [],
    howTo: howTo.length >= 2 ? howTo : [],
  };
}
