/**
 * 邮件周报 Digest（C3）纯函数：把「新帖 + 热帖」渲染为纯文本邮件正文。
 * 无 D1/无网络副作用，便于单测；收件人筛选与发送在 routes/cron 侧完成。
 */

export interface DigestThread {
  tid: number;
  subject: string;
  views?: number;
  posts?: number;
  create_date?: number;
}

/** 转义文本里的控制字符，避免邮件正文注入（纯文本，不含 HTML） */
const clean = (s: string): string => s.replace(/[\r\n\t]+/g, ' ').trim().slice(0, 160);

/**
 * 生成周报正文。
 * @param newThreads 窗口内新主题（按 tid 倒序）
 * @param hotThreads 热帖（按 views/digest 排序）
 * @param labels 多语言标签（由 t0 提供，避免后端词条与文案耦合）
 */
export function buildDigestText(
  newThreads: DigestThread[],
  hotThreads: DigestThread[],
  labels: { title: string; newSection: string; hotSection: string; empty: string; footer: string },
): { subject: string; text: string } {
  const lines: string[] = [labels.title, ''];
  lines.push(labels.newSection);
  if (newThreads.length === 0) {
    lines.push(labels.empty);
  } else {
    for (const th of newThreads.slice(0, 20)) {
      lines.push(`- ${clean(th.subject)} (#${th.tid})`);
    }
  }
  lines.push('', labels.hotSection);
  if (hotThreads.length === 0) {
    lines.push(labels.empty);
  } else {
    for (const th of hotThreads.slice(0, 10)) {
      lines.push(`- ${clean(th.subject)} (#${th.tid}, ${Number(th.views) || 0}v)`);
    }
  }
  lines.push('', labels.footer);
  return { subject: labels.title, text: lines.join('\n') };
}

/** 汇总收件人：把订阅标记（bbs_kv key=digest:sub:{uid}）与用户邮箱配对，去重、限长 */
export function collectRecipients(
  emails: { uid: number; email: string }[],
  subscribedUids: Set<number>,
  limit = 40,
): { uid: number; email: string }[] {
  const seen = new Set<string>();
  const out: { uid: number; email: string }[] = [];
  for (const u of emails) {
    if (out.length >= limit) break;
    if (!subscribedUids.has(u.uid)) continue;
    const email = String(u.email ?? '').trim().toLowerCase();
    if (!email || !email.includes('@') || seen.has(email)) continue;
    seen.add(email);
    out.push({ uid: u.uid, email });
  }
  return out;
}
