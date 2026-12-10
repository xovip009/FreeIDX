/**
 * 私信会话（A1）路由：
 *  GET  /api/my/pm/conversations                 会话列表（末条摘要 + 未读数）
 *  GET  /api/my/pm/conversations/:cid/messages   会话内消息（游标按 nid 倒序，自动标记已读）
 *  cid 由 uid 对生成（小的在前），归属校验防越权；消息本体仍存 bbs_notice(type=7)。
 */
import { Hono, type Context } from 'hono';
import { Code } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import { loadViewer, reqIp } from '../../core/loaders';
import { ipToLong } from '../../core/auth/session';
import { ACTION_LIMITS, actionRateAllow } from '../../core/rate-limit';
import { escapeHtml, NoticeType, noticeSend } from '../../core/notice';
import { scheduleNoticeMails } from '../../core/mail-notify';
import { getExecCtx, intParam, type ReadEnv } from '../shared';
import { cidPair, pmSummary } from './core';

type Ctx = Context<ReadEnv>;

async function requireUid(c: Ctx): Promise<number> {
  const v = await loadViewer(c.get('cache'), c.get('db'), c);
  if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, c.get('t')('common.pleaseLogin'));
  return v.uid;
}

/** 会话列表：B1 单条 SQL 聚合取会话 + 对方 UID + 末条摘要 + 未读数（原来 1+2×50 条 D1） */
async function listConversations(c: Ctx): Promise<Response> {
  const uid = await requireUid(c);
  const db = c.get('db');
  const r = await db.prepare<{
    cid: number; peer: number; last_date: number; last_message: string | null; last_fromuid: number | null; unread: number;
  }>(
    `SELECT p.cid,
            CASE WHEN p.uid_low = ? THEN p.uid_high ELSE p.uid_low END AS peer,
            p.last_date,
            (SELECT n.message FROM bbs_notice n WHERE n.cid = p.cid ORDER BY n.nid DESC LIMIT 1) AS last_message,
            (SELECT n.fromuid FROM bbs_notice n WHERE n.cid = p.cid ORDER BY n.nid DESC LIMIT 1) AS last_fromuid,
            (SELECT COUNT(*) FROM bbs_notice n WHERE n.cid = p.cid AND n.recvuid = ? AND n.isread = 0) AS unread
     FROM bbs_pm_conversation p
     WHERE p.uid_low = ? OR p.uid_high = ?
     ORDER BY p.last_date DESC LIMIT 50`,
  ).bind(uid, uid, uid, uid).all();
  const list = (r.results ?? []).map((row) => ({
    cid: Number(row.cid), peer: Number(row.peer), lastDate: Number(row.last_date),
    summary: pmSummary(String(row.last_message ?? '')), outgoing: Number(row.last_fromuid ?? 0) === uid,
    unread: Number(row.unread ?? 0),
  }));
  return ok(c, 'ok', { data: { list } });
}

/** 会话内消息：nid 倒序游标；读取后把对方发来的本页消息标记已读（batch，fail-soft） */
async function listMessages(c: Ctx): Promise<Response> {
  const uid = await requireUid(c);
  const db = c.get('db');
  const cid = intParam(c.req.param('cid'));
  const before = intParam(c.req.query('before_nid')) || undefined;
  // 归属校验：会话双方必须含当前 uid
  const conv = await db.prepare<{ cid: number }>('SELECT cid FROM bbs_pm_conversation WHERE cid = ? AND (uid_low = ? OR uid_high = ?)')
    .bind(cid, uid, uid).first<{ cid: number }>();
  if (!conv) throw new AppError(Code.NOT_FOUND, c.get('t')('common.routeNotFound'));
  const size = 30;
  const rows = await db.prepare<{
    nid: number; fromuid: number; message: string; create_date: number; isread: number;
  }>(
    before
      ? 'SELECT nid,fromuid,message,create_date,isread FROM bbs_notice WHERE cid = ? AND nid < ? ORDER BY nid DESC LIMIT ?'
      : 'SELECT nid,fromuid,message,create_date,isread FROM bbs_notice WHERE cid = ? ORDER BY nid DESC LIMIT ?',
  ).bind(...(before ? [cid, before, size] : [cid, size])).all();
  const unreadNids = (rows.results ?? []).filter((r) => Number(r.isread) === 0 && Number(r.fromuid) !== uid).map((r) => Number(r.nid));
  if (unreadNids.length) {
    await db.batch(unreadNids.map((nid) => db.prepare('UPDATE bbs_notice SET isread = 1 WHERE nid = ? AND recvuid = ?').bind(nid, uid) as never));
  }
  return ok(c, 'ok', {
    data: {
      list: (rows.results ?? []).map((r) => ({
        nid: Number(r.nid), fromuid: Number(r.fromuid), outgoing: Number(r.fromuid) === uid,
        message: String(r.message), date: Number(r.create_date),
      })),
      nextCursor: (rows.results ?? []).length >= size ? Number(rows.results!.at(-1)!.nid) : undefined,
    },
  });
}

/** POST /api/my/pm/conversations：发私信（会话化版本；旧端点 /api/my/notices/pm 也复用本实现） */
export async function sendPmThread(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const uid = await requireUid(c);
  const db = c.get('db');
  // F1：私信分钟闸。挡脚本批量灌水/骚扰，freq 与 notice 的 /api/my/notices/pm 入口共用。
  if (!(await actionRateAllow(db, 'pm', uid, ipToLong(reqIp(c)), ACTION_LIMITS.pm))) {
    throw new AppError(Code.RATE_LIMITED, t('write.tooFast'));
  }
  let b: { uid?: number; message?: string; replyTo?: number };
  try {
    b = await c.req.json<{ uid?: number; message?: string; replyTo?: number }>();
  } catch {
    throw new AppError(Code.VALIDATION_ERROR, t('common.invalidJson'));
  }
  const toUid = Math.max(0, Math.trunc(Number(b.uid ?? 0)));
  if (toUid <= 0 || toUid === uid) throw new AppError(Code.VALIDATION_ERROR, t('notice.pmSelf'));
  const message = String(b.message ?? '').trim();
  if (!message) throw new AppError(Code.VALIDATION_ERROR, t('notice.pmEmpty'));
  if ([...message].length > 1000) throw new AppError(Code.VALIDATION_ERROR, t('notice.pmTooLong'));
  const target = await db.prepare<{ uid: number }>('SELECT uid FROM bbs_user WHERE uid = ?').bind(toUid).first<{ uid: number }>();
  if (!target) throw new AppError(Code.NOT_FOUND, t('common.userNotFound'));

  const { low, high } = cidPair(uid, toUid);
  const ts = Math.floor(Date.now() / 1000);
  let conv = await db.prepare<{ cid: number }>('SELECT cid FROM bbs_pm_conversation WHERE uid_low = ? AND uid_high = ?').bind(low, high).first<{ cid: number }>();
  if (!conv) {
    const inserted = await db.prepare<{ cid: number }>(
      'INSERT OR IGNORE INTO bbs_pm_conversation (uid_low,uid_high,last_date) VALUES (?,?,?) RETURNING cid',
    ).bind(low, high, ts).first<{ cid: number }>();
    conv = inserted ?? await db.prepare<{ cid: number }>('SELECT cid FROM bbs_pm_conversation WHERE uid_low = ? AND uid_high = ?').bind(low, high).first<{ cid: number }>();
  }
  const cid = Number(conv?.cid ?? 0);
  if (!cid) throw new AppError(Code.SYSTEM_ERROR, t('common.serverError'));

  const html = `<div class="comment-info">${t('notice.pmReceived')}</div><div class="single-comment">${escapeHtml(message).replace(/\n/g, '<br/>')}</div>`;
  // A1：消息本体必须带 cid，否则会话摘要/unread/详情的 `WHERE n.cid = p.cid` 永远读不到。
  const nid = await noticeSend(db, { fromuid: uid, recvuid: toUid, type: NoticeType.PM, message: html, ts, cid });
  if (!nid) throw new AppError(Code.SYSTEM_ERROR, t('common.serverError'));
  // C1 即时邮件：私信触达 subscriber，waitUntil 旁路 fail-soft
  const ex = await getExecCtx(c);
  scheduleNoticeMails(
    { db, cache: c.get('cache'), env: c.env, waitUntil: ex?.waitUntil },
    [{ recvuid: toUid, message: html, type: NoticeType.PM, nid }],
    t,
  );
  // B2 单调守卫：并发/乱序送达时只有 nid 严格大于当前 last_nid 才覆盖会话尾指针。
  await db.prepare('UPDATE bbs_pm_conversation SET last_nid = ?, last_date = ? WHERE cid = ? AND last_nid < ?').bind(nid, ts, cid, nid).run();
  return ok(c, t('notice.pmSent'), { data: { cid, nid, uid: toUid } });
}

export function pmRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.get('/api/my/pm/conversations', listConversations);
  app.get('/api/my/pm/conversations/:cid/messages', listMessages);
  app.post('/api/my/pm/conversations', sendPmThread);
  return app;
}
