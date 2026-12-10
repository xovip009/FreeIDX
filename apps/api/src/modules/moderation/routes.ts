/**
 * B3 内容治理路由：
 *  POST /api/moderation/report          举报主题/回帖（登录，防重复，30 字以上理由）
 *  GET  /api/moderation/blocks          我的屏蔽列表（登录）
 *  POST /api/moderation/block/:uid      屏蔽/取消屏蔽 toggle（登录，不能屏蔽自己）
 *  GET  /api/admin/moderation/reports   举报列表（admin，status 过滤 + 分页）
 *  POST /api/admin/moderation/reports/:id/handle  处理举报（admin，status=1 通过 / 2 驳回）
 *  GET  /api/admin/moderation/words     敏感词列表（admin）
 *  POST /api/admin/moderation/words     保存敏感词（admin，JSON 数组）
 *
 * 屏蔽只影响「前台展示过滤」，不改动被屏蔽者的数据；敏感词在发帖/回帖写侧校验（见 modules/write/core.ts）。
 */
import { Hono, type Context } from 'hono';
import { Code } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import type { Stmt } from '../../core/db';
import { loadViewer } from '../../core/loaders';
import { noticeSend, NoticeType } from '../../core/notice';
import { fidCond, intParam, readJsonObject, scopeFids, type ReadEnv } from '../shared';
import { normalizeReason, parseModWords } from './core';
import { wordCacheReplaceStmt } from './words';

type Ctx = Context<ReadEnv>;
const now = () => Math.floor(Date.now() / 1000);

async function requireUid(c: Ctx): Promise<number> {
  const t = c.get('t');
  const v = await loadViewer(c.get('cache'), c.get('db'), c);
  if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
  return v.uid;
}

/** POST /api/moderation/report */
async function submitReport(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const db = c.get('db');
  const uid = await requireUid(c);
  const b = await readJsonObject(c);
  const tid = Number(b.tid ?? 0) | 0;
  const pid = Number(b.pid ?? 0) | 0;
  if (tid <= 0 || pid < 0) throw new AppError(Code.VALIDATION_ERROR, t('moderation.badTarget'));
  const reason = normalizeReason(String(b.reason ?? ''), t('moderation.defaultReason'));
  // 防重复：同一人对同一目标 24h 内只允许一条待处理举报
  const dup = await db
    .prepare<{ id: number }>('SELECT id FROM bbs_report WHERE uid = ? AND tid = ? AND pid = ? AND status = 0 AND create_date > ? LIMIT 1')
    .bind(uid, tid, pid, now() - 86400)
    .first<{ id: number }>();
  if (dup) throw new AppError(Code.VALIDATION_ERROR, t('moderation.duplicate'));
  // B1：举报单带版块归属，供后台按版块授权过滤（B3）；主题不存在按 NOT_FOUND 处理。
  const th = await db.prepare<{ fid: number }>('SELECT fid FROM bbs_thread WHERE tid = ?').bind(tid).first<{ fid: number }>();
  if (!th) throw new AppError(Code.NOT_FOUND, t('common.threadNotFound'));
  // B4：前置查重 + 落库侧部分唯一索引（uk_report_pending，WHERE status=0）双保险。
  // 并发下两个请求可能同时通过前置 SELECT，由索引兜底；捕获 UNIQUE 冲突转成既有「已举报」业务错误，
  // 不新增 i18n key，也不把唯一约束异常泄漏成 500。
  try {
    await db
      .prepare('INSERT INTO bbs_report (uid,tid,pid,reason,status,fid,create_date) VALUES (?,?,?,?,0,?,?)')
      .bind(uid, tid, pid, reason, Number(th.fid) || 0, now())
      .run();
  } catch (e) {
    if (e instanceof Error && /UNIQUE constraint failed/i.test(e.message)) {
      throw new AppError(Code.VALIDATION_ERROR, t('moderation.duplicate'));
    }
    throw e;
  }
  return ok(c, t('moderation.reportDone'), { data: { ok: true } });
}

/** GET /api/moderation/blocks */
async function listBlocks(c: Ctx): Promise<Response> {
  const uid = await requireUid(c);
  const r = await c.get('db')
    .prepare<{ block_uid: number; create_date: number }>('SELECT block_uid,create_date FROM bbs_block WHERE uid = ? ORDER BY create_date DESC LIMIT 200')
    .bind(uid)
    .all();
  return ok(c, 'ok', { data: { list: r.results } });
}

/** POST /api/moderation/block/:uid — toggle */
async function toggleBlock(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const uid = await requireUid(c);
  const target = intParam(c.req.param('uid'));
  if (target <= 0 || target === uid) throw new AppError(Code.VALIDATION_ERROR, t('moderation.badTarget'));
  const db = c.get('db');
  const exists = await db.prepare<{ block_uid: number }>('SELECT block_uid FROM bbs_block WHERE uid = ? AND block_uid = ?').bind(uid, target).first<{ block_uid: number }>();
  if (exists) {
    await db.prepare('DELETE FROM bbs_block WHERE uid = ? AND block_uid = ?').bind(uid, target).run();
    return ok(c, t('moderation.unblockDone'), { data: { blocked: false } });
  }
  await db.prepare('INSERT INTO bbs_block (uid,block_uid,create_date) VALUES (?,?,?)').bind(uid, target, now()).run();
  return ok(c, t('moderation.blockDone'), { data: { blocked: true } });
}

/** GET /api/admin/moderation/reports */
async function adminReports(c: Ctx): Promise<Response> {
  const db = c.get('db');
  const statusRaw = c.req.query('status');
  const status = statusRaw === undefined ? 0 : Math.max(0, Math.min(2, Number(statusRaw) || 0));
  const page = Math.max(1, Math.min(10000, Number(c.req.query('page')) || 1));
  const size = Math.max(1, Math.min(100, Number(c.req.query('size')) || 20));
  // B3 版块隔离：超管全站，版主/运营仅可见授权版块的举报
  const cond = fidCond(scopeFids(c), 'r.fid');
  const rows = await db
    .prepare<Record<string, number | string>>(
      `SELECT r.id,r.uid,r.tid,r.pid,r.reason,r.status,r.handle_note,r.create_date,r.handle_date,u.username AS reporter FROM bbs_report r LEFT JOIN bbs_user u ON u.uid = r.uid WHERE r.status = ?${cond.sql} ORDER BY r.id DESC LIMIT ? OFFSET ?`,
    )
    .bind(status, ...cond.params, size, (page - 1) * size)
    .all();
  return ok(c, 'ok', { data: { list: rows.results, page, size, status } });
}

/** POST /api/admin/moderation/reports/:id/handle */
async function handleReport(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const db = c.get('db');
  const v = await loadViewer(c.get('cache'), db, c);
  const id = intParam(c.req.param('id'));
  const b = await readJsonObject(c);
  const status = Number(b.status ?? 2) === 1 ? 1 : 2;
  const note = String(b.note ?? '').slice(0, 200);
  const row = await db
    .prepare<{ id: number; uid: number; tid: number; fid: number; notify_status: number }>('SELECT id,uid,tid,fid,notify_status FROM bbs_report WHERE id = ?')
    .bind(id)
    .first<{ id: number; uid: number; tid: number; fid: number; notify_status: number }>();
  if (!row) throw new AppError(Code.NOT_FOUND, t('common.routeNotFound'));
  // B3 越权防护：版主/运营只能处理授权版块的举报；fid=0 的举报仅超管可处理
  const allowed = scopeFids(c);
  if (allowed !== undefined && !allowed.includes(Number(row.fid))) {
    throw new AppError(Code.NO_PERMISSION, t('guard.denied'), {}, 403);
  }
  // 并发保护：仅当 notify_status=0 时抢占并置 1，changes>0 者才是首次处理者，避免重复通知
  const claim = await db
    .prepare('UPDATE bbs_report SET status = ?, handle_uid = ?, handle_note = ?, handle_date = ?, notify_status = 1 WHERE id = ? AND notify_status = 0')
    .bind(status, v.uid, note, now(), id)
    .run();
  // D1 run() 返回 D1Result，changes 在 meta 下
  const firstHandle = Number((claim as { meta?: { changes?: number } } | undefined)?.meta?.changes ?? 0) > 0;
  // B1 闭环：首次处理时通知举报人（fail-soft，通知失败不回滚处理）。notify_status 保证幂等。
  if (firstHandle && Number(row.uid) > 0 && Number(row.uid) !== v.uid) {
    try {
      await noticeSend(db, {
        fromuid: v.uid,
        recvuid: Number(row.uid),
        type: NoticeType.SYSTEM,
        message: t('notice.reportResult', { result: status === 1 ? t('notice.reportAccepted') : t('notice.reportRejected') }),
      });
    } catch {
      /* 通知失败不回滚主操作 */
    }
  }
  return ok(c, t('moderation.handleDone'), { data: { ok: true } });
}

/** GET /api/admin/moderation/words */
async function getWords(c: Ctx): Promise<Response> {
  const row = await c.get('db').prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?').bind('mod_words').first<{ v: string }>();
  return ok(c, 'ok', { data: { words: parseModWords(row?.v) } });
}

/**
 * POST /api/admin/moderation/words（旧接口，保留兼容）
 * 与 v2 词库双写：全量替换 bbs_sensitive_word 后再重建 KV，
 * 否则任意一次 v2 写操作的 syncWordCache 会把这里写入的词静默清掉。
 */
async function saveWords(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const b = await readJsonObject(c);
  const raw = b.words;
  if (!Array.isArray(raw)) throw new AppError(Code.VALIDATION_ERROR, t('moderation.badWords'));
  const words = parseModWords(JSON.stringify(raw)).slice(0, 2000);
  const db = c.get('db');
  const ts = now();
  const uid = (await loadViewer(c.get('cache'), db, c)).uid;
  // B6：DELETE → 逐条 INSERT → 重建 KV 三步合入单个 batch 事务。
  // 中途任一步失败则词库表与 KV 一起回滚，不会出现「表已换、KV 还是旧词」或反之。
  // KV 写入经 words.ts 的单一入口，与 v2 CRUD 的 syncWordCache 同一口径，避免两条路径互相覆盖。
  const stmts: Stmt[] = [db.prepare('DELETE FROM bbs_sensitive_word') as unknown as Stmt];
  for (const word of words) {
    stmts.push(
      db
        .prepare('INSERT OR IGNORE INTO bbs_sensitive_word (word,level,enabled,note,operator_uid,create_date,update_date) VALUES (?,1,1,?,?,?,?)')
        .bind(word, '', uid, ts, ts) as unknown as Stmt,
    );
  }
  stmts.push(wordCacheReplaceStmt(db, words));
  await db.batch(stmts);
  return ok(c, t('moderation.saved'), { data: { count: words.length } });
}

export function moderationRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.post('/api/moderation/report', submitReport);
  app.get('/api/moderation/blocks', listBlocks);
  app.post('/api/moderation/block/:uid', toggleBlock);
  app.get('/api/admin/moderation/reports', adminReports);
  app.post('/api/admin/moderation/reports/:id/handle', handleReport);
  app.get('/api/admin/moderation/words', getWords);
  app.post('/api/admin/moderation/words', saveWords);
  return app;
}
