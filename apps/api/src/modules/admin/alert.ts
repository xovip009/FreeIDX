/**
 * C2 告警投递状态（后台自查）：
 *   GET /api/admin/alert-status
 * 让管理员无需读 Worker 日志就能确认「告警真能发出去」还是「只落 KV」。
 *
 * 安全：ALERT_EMAIL_TO / ALERT_WEBHOOK_URL 是 secret，绝不回显原文——
 * 收件人只回数量与首个邮箱的掩码（a***@x.com），webhook 只回布尔。
 * 邮件池可用账号数来自 getEmailSettingState（Key 永不回显），与真实发信通道同源。
 */
import { Hono } from 'hono';
import type { Context } from 'hono';
import { ok } from '../../middleware/envelope';
import { alertRecipients, alertWebhookUrl, type AlertWindow } from '../../core/cron';
import { getEmailSettingState } from '../../core/email';
import { core, type ReadEnv } from '../shared';

type Ctx = Context<ReadEnv>;

/** 邮箱掩码：保留首字符与域名，中间打码；空/非法输入返回空串 */
function maskEmail(email: string): string {
  const at = email.indexOf('@');
  if (at <= 0) return '';
  const name = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (!domain.includes('.')) return '';
  return `${name[0]}***@${domain}`;
}

/** 读最近一次告警记录（两窗口），只回摘要字段，不回整段 body */
async function readLastAlert(db: import('../../core/db').D1b, window: AlertWindow) {
  const row = await db
    .prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?')
    .bind(`alert:last:${window}`)
    .first<{ v: string }>();
  if (!row?.v) return null;
  try {
    const rec = JSON.parse(row.v) as Record<string, unknown>;
    return {
      at: Number(rec.at ?? 0),
      window: String(rec.window ?? window),
      channel: String(rec.channel ?? 'pending'),
      sent: Number(rec.sent ?? 0),
      breaches: Array.isArray(rec.breaches) ? rec.breaches.length : 0,
    };
  } catch {
    return null;
  }
}

export function adminAlertRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  app.get('/api/admin/alert-status', async (c: Ctx) => {
    const { db, cache } = core(c);
    // core() 只返回 db/cache，secret 必须从 Hono context 的 bindings 取（否则恒为 undefined）
    const env = c.env;
    const [mail, last5m, last1d] = await Promise.all([
      getEmailSettingState(env, db, cache),
      readLastAlert(db, '5m'),
      readLastAlert(db, '1d'),
    ]);
    const recipients = alertRecipients(env);
    const webhook = alertWebhookUrl(env);
    const mailAccounts = mail.pool.filter((a) => a.hasKey && a.provider).length;
    let channel: 'email' | 'webhook' | 'kv-only';
    if (recipients.length && mailAccounts) channel = 'email';
    else if (webhook) channel = 'webhook';
    else channel = 'kv-only';
    return ok(c, 'ok', {
      data: {
        channel,
        recipients: recipients.length,
        maskedRecipient: recipients.length ? maskEmail(recipients[0] ?? '') : '',
        webhookConfigured: Boolean(webhook),
        mailAccounts,
        last5m,
        last1d,
      },
    });
  });

  return app;
}
