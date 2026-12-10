/**
 * C1 即时邮件通知：订阅开关（bbs_kv `notify:mail:{uid}`='1'，默认关）+ 旁路发信。
 *
 * 触发场景：回帖（含 @提及/引用）与私信——与站内通知同源，用户可自主订阅。
 * 全链路 fail-soft：邮件配置缺失、provider 不可用、收件人无邮箱、发信失败一律只记日志，
 * 绝不影响主写请求（站内通知才是权威触达，邮件只是增强）。
 * 发信经调用方 waitUntil 排队，不阻塞回帖/私信响应。
 */
import type { D1b } from './db';
import type { Cache } from './cache';
import type { Env } from '../types/env';
import type { ApiT } from './i18n';
import { getEmailProvider } from './email';
import { t0 } from './i18n';

const ON_KEY = (uid: number) => `notify:mail:${uid}`;

export interface MailNoticeItem {
  recvuid: number;
  /** 站内通知 HTML（服务端生成，含转义后的用户内容）；发信时转纯文本 */
  message: string;
  type: number;
  /** 去重键（同一 nid 不重复发） */
  nid?: number;
}

/** 已订阅即时邮件（缺省 false：尊重用户，默认只收站内通知） */
export async function getMailNotify(db: D1b, uid: number): Promise<boolean> {
  const row = await db.prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?').bind(ON_KEY(uid)).first<{ v: string }>();
  return String(row?.v ?? '') === '1';
}

/** 切换订阅：on=true 写 '1'（永不过期），false 删行 */
export async function setMailNotify(db: D1b, uid: number, on: boolean): Promise<boolean> {
  if (on) await db.prepare('REPLACE INTO bbs_kv (k,v,expiry) VALUES (?,?,0)').bind(ON_KEY(uid), '1').run();
  else await db.prepare('DELETE FROM bbs_kv WHERE k = ?').bind(ON_KEY(uid)).run();
  return on;
}

/** 站内通知 HTML → 邮件纯文本：去标签、常见实体还原、压缩空白 */
export function noticeToText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 给一批站内通知的收件人发即时邮件（仅已订阅者）。
 * 同一 recvuid 在同一批内只发一封（避免一帖多 @ 触达轰炸）；收件人邮箱缺失跳过。
 */
export async function sendNoticeMails(
  deps: { db: D1b; cache: Cache; env: Env },
  items: MailNoticeItem[],
  t: ApiT = t0,
): Promise<number> {
  if (!items.length) return 0;
  // 按 uid 去重，保留首条（主题作者/被@者同批只收一封）
  const byUid = new Map<number, MailNoticeItem>();
  for (const it of items) {
    if (it.recvuid > 0 && !byUid.has(it.recvuid)) byUid.set(it.recvuid, it);
  }
  if (!byUid.size) return 0;

  try {
    const provider = await getEmailProvider(deps.env, deps.db, deps.cache);
    if (!provider) return 0; // 未配置邮件池：静默跳过（与周报同口径）
    let sent = 0;
    for (const [uid, item] of byUid) {
      try {
        const subscribed = await getMailNotify(deps.db, uid);
        if (!subscribed) continue;
        const u = await deps.db
          .prepare<{ email: string; ok: number }>('SELECT email, ok FROM bbs_user WHERE uid = ?')
          .bind(uid)
          .first<{ email: string; ok: number }>();
        if (!u?.email || Number(u.ok) !== 1) continue;
        const body = noticeToText(item.message);
        if (!body) continue;
        const title = item.type === 7 ? t('notice.typePm') : item.type === 1 ? t('notice.typeAt') : t('notice.typeComment');
        const ok = await provider.send(u.email, `${t('mail.notifyPrefix')} ${title}`, body);
        if (ok) sent++;
      } catch (e) {
        console.warn(`[mail-notify] uid=${uid} failed:`, e instanceof Error ? e.message : String(e));
      }
    }
    return sent;
  } catch (e) {
    console.warn('[mail-notify] skipped:', e instanceof Error ? e.message : String(e));
    return 0;
  }
}

/**
 * 把发信排入 waitUntil（纯旁路）。无执行上下文时直接跳过：
 *  - Workers 真实请求一定有 executionCtx，邮件正常发；
 *  - 单测裸 app.request / MCP 工具无 waitUntil，跳过可避免给主链路平白增加 D1 探测，
 *    也不让「发信」这种不可见副作用拖慢或污染非 HTTP 场景。
 */
export function scheduleNoticeMails(
  deps: { db: D1b; cache: Cache; env: Env; waitUntil?: (p: Promise<unknown>) => void },
  items: MailNoticeItem[],
  t: ApiT = t0,
): void {
  if (!items.length || !deps.waitUntil) return;
  deps.waitUntil(sendNoticeMails(deps, items, t).catch((e) => console.warn('[mail-notify] task failed:', e)));
}
