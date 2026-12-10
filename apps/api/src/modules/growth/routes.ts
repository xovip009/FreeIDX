/**
 * 成长激励路由（零迁移）：
 *  GET  /api/my/tasks              每日任务：定义 + 今日进度 + 可领取态（登录）
 *  POST /api/my/tasks/:key/claim   领取任务奖励（登录，幂等，point_log.biz_key 去重）
 *  POST /api/threads/:tid/tip      用经验值打赏主题作者（登录，档位限定，60s 幂等）
 *
 * 进度数据源全部现成：发帖/回帖取 bbs_point_log(reason=thread|reply, create_date 当日)，
 * 签到取 bbs_checkin(day=today)；领取奖励走 core/points 的 applyPointChange（含流水 + biz_key 幂等）。
 * 打赏走 chargePoints(incomeTo=作者)，复用 bbs_user_pay 流水（type=15/16，现有词条）。
 */
import { Hono, type Context } from 'hono';
import { Code } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import type { ReadEnv } from '../shared';
import { intParam } from '../shared';
import type { D1b } from '../../core/db';
import { loadViewer, reqIp } from '../../core/loaders';
import { ipToLong } from '../../core/auth/session';
import { ACTION_LIMITS, actionRateAllow } from '../../core/rate-limit';
import { dayNo, applyPointChange, chargePoints } from '../../core/points';
import { noticeSend, escapeHtml, NoticeType } from '../../core/notice';
import {
  DAILY_TASK_KEYS,
  parseDailyTasks,
  taskBizKey,
  normalizeTip,
  tipBizKey,
  type DailyTaskKey,
} from './core';

type Ctx = Context<ReadEnv>;
const now = () => Math.floor(Date.now() / 1000);
const ipLongOf = (c: Ctx): number => ipToLong(reqIp(c));

async function requireUid(c: Ctx): Promise<number> {
  const v = await loadViewer(c.get('cache'), c.get('db'), c);
  if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, c.get('t')('common.pleaseLogin'));
  return v.uid;
}

/**
 * 今日各项进度（UTC 日序号口径）。
 * 发帖/回帖读**真实行为表**而非 bbs_point_log：后台关停积分或用户当日触顶时
 * grantForPost 不写流水，若按流水计数会导致「发了帖却永远完不成任务」。
 * 发帖 = bbs_thread，回帖 = bbs_post(isfirst=0)（首帖与 thread 同步插入，不计回帖）。
 */
async function taskProgress(db: D1b, uid: number, day: number): Promise<Record<DailyTaskKey, number>> {
  const dayStart = day * 86400;
  const dayEnd = dayStart + 86400;
  const [threadRow, replyRow, checkinRow] = await Promise.all([
    db.prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_thread WHERE uid = ? AND create_date >= ? AND create_date < ?')
      .bind(uid, dayStart, dayEnd).first<{ c: number }>(),
    db.prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_post WHERE uid = ? AND isfirst = 0 AND create_date >= ? AND create_date < ?')
      .bind(uid, dayStart, dayEnd).first<{ c: number }>(),
    db.prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_checkin WHERE uid = ? AND day = ?')
      .bind(uid, day).first<{ c: number }>(),
  ]);
  return {
    thread: Number(threadRow?.c ?? 0),
    reply: Number(replyRow?.c ?? 0),
    checkin: Number(checkinRow?.c ?? 0),
  };
}

/** GET /api/my/tasks */
async function myTasks(c: Ctx): Promise<Response> {
  const uid = await requireUid(c);
  const db = c.get('db');
  const day = dayNo(now());
  const cfgRow = await db.prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?').bind('tt_daily_tasks').first<{ v: string }>();
  const defs = parseDailyTasks(cfgRow?.v);
  const progress = await taskProgress(db, uid, day);
  // 已领取态：查当日 task:{uid}:{key}:{day} 幂等键是否已入 point_log
  const claimedRows = await db
    .prepare<{ biz_key: string }>("SELECT biz_key FROM bbs_point_log WHERE uid = ? AND biz_key LIKE ?")
    .bind(uid, `task:${uid}:%:${day}`)
    .all();
  const claimed = new Set((claimedRows.results ?? []).map((r) => String(r.biz_key)));
  const list = defs.map((d) => ({
    key: d.key,
    target: d.target,
    reward: d.reward,
    progress: Math.min(progress[d.key], d.target),
    done: progress[d.key] >= d.target,
    claimed: claimed.has(taskBizKey(uid, d.key, day)),
  }));
  return ok(c, 'ok', { data: { day, list } });
}

/** POST /api/my/tasks/:key/claim */
async function claimTask(c: Ctx): Promise<Response> {
  const uid = await requireUid(c);
  // F1：任务领取分钟闸。biz_key 幂等保证只发一次，本闸挡高频无效请求。
  if (!(await actionRateAllow(c.get('db'), 'task_claim', uid, ipLongOf(c), ACTION_LIMITS.task_claim))) {
    throw new AppError(Code.RATE_LIMITED, c.get('t')('write.tooFast'));
  }
  const key = String(c.req.param('key') ?? '') as DailyTaskKey;
  if (!DAILY_TASK_KEYS.includes(key)) throw new AppError(Code.VALIDATION_ERROR, c.get('t')('common.paramError'));
  const db = c.get('db');
  const day = dayNo(now());
  const cfgRow = await db.prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?').bind('tt_daily_tasks').first<{ v: string }>();
  const def = parseDailyTasks(cfgRow?.v).find((d) => d.key === key)!;
  const progress = await taskProgress(db, uid, day);
  if (progress[key] < def.target) throw new AppError(Code.VALIDATION_ERROR, c.get('t')('common.paramError'));
  const granted = await applyPointChange(
    { db, cache: c.get('cache') },
    { uid, change: def.reward, reason: 'admin', bizKey: taskBizKey(uid, key, day), ts: now() },
  );
  return ok(c, 'ok', { data: { granted, reward: granted ? def.reward : 0 } });
}

/** POST /api/threads/:tid/tip —— 经验值打赏主题作者 */
async function tipThread(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const uid = await requireUid(c);
  // F1：打赏分钟闸。tipBizKey 按分钟幂等，本闸挡跨帖高频打赏。
  if (!(await actionRateAllow(c.get('db'), 'tip', uid, ipLongOf(c), ACTION_LIMITS.tip))) {
    throw new AppError(Code.RATE_LIMITED, t('write.tooFast'));
  }
  const tid = intParam(c.req.param('tid'));
  if (tid <= 0) throw new AppError(Code.VALIDATION_ERROR, t('common.paramError'));
  const body: Record<string, unknown> = await c.req.json<Record<string, unknown>>().catch(() => ({} as Record<string, unknown>));
  const amount = normalizeTip(body.amount);
  if (amount === null) throw new AppError(Code.VALIDATION_ERROR, t('common.paramError'));
  const db = c.get('db');
  const row = await db.prepare<{ uid: number; subject: string; ok: number }>('SELECT uid,subject,ok FROM bbs_thread WHERE tid = ?')
    .bind(tid).first<{ uid: number; subject: string; ok: number }>();
  if (!row || Number(row.ok) !== 1) throw new AppError(Code.NOT_FOUND, t('common.threadNotFound'));
  if (Number(row.uid) === uid) throw new AppError(Code.VALIDATION_ERROR, t('common.paramError'));
  const minute = Math.floor(now() / 60);
  const result = await chargePoints(
    { db, cache: c.get('cache') },
    { uid, price: amount, reason: 'admin', bizKey: tipBizKey(uid, tid, minute), ts: now(), incomeTo: Number(row.uid), incomeReason: 'admin' },
  );
  if (result !== 'charged') {
    const msg = result === 'insufficient'
      ? t('credits.insufficient')
      : result === 'already'
        ? t('credits.tipRepeat')
        : t('common.paramError');
    throw new AppError(Code.VALIDATION_ERROR, msg);
  }
  // 通知作者（fail-soft）：消息体是服务端生成，用户主题名经 escapeHtml 转义
  try {
    await noticeSend(db, {
      fromuid: uid,
      recvuid: Number(row.uid),
      message: t('notice.tipReceived', { tid, subject: escapeHtml(String(row.subject)), amount }),
      type: NoticeType.SYSTEM,
    });
  } catch {
    /* 通知失败不回滚打赏 */
  }
  return ok(c, 'ok', { data: { amount, tid } });
}

export function growthRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.get('/api/my/tasks', myTasks);
  app.post('/api/my/tasks/:key/claim', claimTask);
  app.post('/api/threads/:tid/tip', tipThread);
  return app;
}
