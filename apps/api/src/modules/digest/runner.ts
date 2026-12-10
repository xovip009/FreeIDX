/**
 * 邮件周报 runner（C3）：在每日 cron 的周一档调用。
 * 订阅存 bbs_kv `digest:sub:{uid}`='1'；全局开关 `digest:on`='1'（缺省关）。
 * 全部 fail-soft：邮件/DB 异常只记日志，绝不影响 cron 其它任务。
 * 单次最多发 40 人（子请求预算），水位用 cron:last:digest 保证一周一次。
 */
import type { D1b } from '../../core/db';
import type { Cache } from '../../core/cache';
import type { Env } from '../../types/env';
import type { ApiT } from '../../core/i18n';
import { getEmailProvider } from '../../core/email';
import { collectRecipients, buildDigestText, type DigestThread } from './core';

interface DigestDeps { db: D1b; cache: Cache; env: Env; now: number; t: ApiT }

const ON_KEY = 'digest:on';
const WATERMARK_KEY = 'cron:last:digest';
const WEEK = 7 * 86400;
const MAX_SEND = 40;
/** G2：订阅 key 枚举上限，留 2.5 倍冗余避免枚举先于收件人表截断导致少发。 */
const SUB_ENUM_LIMIT = 100;

/** 周报是否启用（缺省 false：站长需在后台打开） */
export async function digestEnabled(db: D1b): Promise<boolean> {
  const row = await db.prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?').bind(ON_KEY).first<{ v: string }>();
  return String(row?.v ?? '') === '1';
}

/** 切换订阅：sub=true 写入 '1'，false 删行。返回当前是否已订阅 */
export async function setSubscription(db: D1b, uid: number, sub: boolean): Promise<boolean> {
  if (sub) {
    await db.prepare('REPLACE INTO bbs_kv (k,v,expiry) VALUES (?,?,0)').bind(`digest:sub:${uid}`, '1').run();
  } else {
    await db.prepare('DELETE FROM bbs_kv WHERE k = ?').bind(`digest:sub:${uid}`).run();
  }
  return sub;
}

/** 查询某用户订阅状态 */
export async function getSubscription(db: D1b, uid: number): Promise<boolean> {
  const row = await db.prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?').bind(`digest:sub:${uid}`).first<{ v: string }>();
  return String(row?.v ?? '') === '1';
}

/** 执行一次周报发送：返回实际发送数（失败隔离，不抛） */
export async function runWeeklyDigest(deps: DigestDeps): Promise<number> {
  const { db, cache, env, now, t } = deps;
  let claimed = false;
  let expected = '';
  /** 发信全失败/中途异常时归还水位，让下一次 cron 仍可重试（占位本身用 CAS 防重叠） */
  const releaseClaim = async () => {
    if (!claimed) return;
    claimed = false;
    try {
      if (expected) {
        await db.prepare('UPDATE bbs_kv SET v=? WHERE k=? AND v=?').bind(expected, WATERMARK_KEY, String(now)).run();
      } else {
        await db.prepare('DELETE FROM bbs_kv WHERE k=? AND v=?').bind(WATERMARK_KEY, String(now)).run();
      }
    } catch {
      /* fail-soft：归还失败只影响本周重试，不影响主流程 */
    }
  };
  try {
    if (!(await digestEnabled(db))) return 0;
    // 水位：上次发送不足 6 天则跳过（允许周一有 ±1 天调度抖动）
    const wm = await db.prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?').bind(WATERMARK_KEY).first<{ v: string }>();
    const last = Number(wm?.v ?? 0);
    if (last > 0 && now - last < 6 * 86400) return 0;
    expected = String(wm?.v ?? '');

    const provider = await getEmailProvider(env, db, cache);
    if (!provider) return 0;

    const since = now - WEEK;
    // 新帖 + 热帖（各一条；权限只取 ok=1 公开主题）
    const [newRows, hotRows, emailRows, subRows] = await Promise.all([
      db.prepare<DigestThread>('SELECT tid,subject FROM bbs_thread WHERE ok = 1 AND create_date >= ? ORDER BY tid DESC LIMIT 20')
        .bind(since).all(),
      db.prepare<DigestThread>('SELECT tid,subject,views FROM bbs_thread WHERE ok = 1 ORDER BY digest DESC, views DESC, tid DESC LIMIT 10')
        .all(),
      db.prepare<{ uid: number; email: string }>('SELECT uid,email FROM bbs_user WHERE email <> ? ORDER BY uid LIMIT 500')
        .bind('').all(),
      // G2：枚举加显式上限（MAX_SEND 的 2.5 倍冗余），防订阅量增长后每次发信全表扫 key。
      // 按 k 升序稳定截断，配合收件人表 LIMIT 500 → 实际发信上限仍由 MAX_SEND 决定。
      db.prepare<{ k: string }>("SELECT k FROM bbs_kv WHERE k LIKE 'digest:sub:%' ORDER BY k ASC LIMIT ?")
        .bind(SUB_ENUM_LIMIT).all(),
    ]);
    const subscribed = new Set<number>(
      (subRows.results ?? []).map((r) => Number(String(r.k).replace('digest:sub:', ''))).filter((n) => n > 0),
    );
    const recipients = collectRecipients(emailRows.results ?? [], subscribed, MAX_SEND);
    if (!recipients.length) return 0;

    // C4：发信前 CAS 占位水位。两个 cron 实例同时读到旧水位时只有一个能占位成功，
    // 败者直接返回 0，避免向同一批人重复发信；changes=0 时不发任何邮件。
    const claim = await db
      .prepare(
        `INSERT INTO bbs_kv (k,v,expiry) VALUES (?,?,0)
         ON CONFLICT(k) DO UPDATE SET v=excluded.v, expiry=0 WHERE bbs_kv.v=?`,
      )
      .bind(WATERMARK_KEY, String(now), expected)
      .run();
    if (Number((claim.meta as { changes?: number } | undefined)?.changes ?? 1) === 0) return 0;
    claimed = true;

    const labels = {
      title: t('digest.subject', { site: 'FreeIDX' }),
      newSection: t('digest.newSection'),
      hotSection: t('digest.hotSection'),
      empty: t('digest.empty'),
      footer: t('digest.footer'),
    };
    const { text } = buildDigestText(newRows.results ?? [], hotRows.results ?? [], labels);
    let sent = 0;
    for (const r of recipients) {
      try {
        if (await provider.send(r.email, labels.title, text)) sent++;
      } catch (e) {
        console.warn('[digest] send failed:', e instanceof Error ? e.message : e);
      }
    }
    // 水位已在发信前落库；全部发信失败则归还，保留本周重试机会
    if (sent === 0) await releaseClaim();
    return sent;
  } catch (err) {
    await releaseClaim();
    console.warn('[digest] run failed (fail-soft):', err instanceof Error ? err.message : err);
    return 0;
  }
}
