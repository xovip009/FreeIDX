/**
 * A1 草稿云同步：登录用户的发帖/回帖草稿跨设备同步 + 最近 5 个历史版本。
 *  GET    /api/my/drafts?kind=compose|reply&target=tid  → { data: { draft, history } }
 *  PUT    /api/my/drafts                               → { data: { savedAt } }
 *  DELETE /api/my/drafts?kind=&target=                 → { data: { ok: true } }
 * 说明：payload 为前端草稿 JSON 文本，服务端不解释具体字段，只做长度上限与保存时间校验。
 * 写路径：主表 UPSERT（同 uid+kind+target 覆盖）+ 历史表插入（保留最近 5 条，超出删最旧）。
 */
import { Hono, type Context } from 'hono';
import { Code } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import { loadViewer } from '../../core/loaders';
import type { ReadEnv } from '../shared';
import { intParam } from '../shared';

type Ctx = Context<ReadEnv>;
export const DRAFT_KINDS = ['compose', 'reply'] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];
const PAYLOAD_MAX = 200_000; // 草稿 JSON 上限（字符），防止滥用写爆 D1
const HISTORY_KEEP = 5;

function normKind(raw: string | undefined): DraftKind {
  return raw === 'reply' ? 'reply' : 'compose';
}

async function viewer(c: Ctx) {
  const t = c.get('t');
  const db = c.get('db');
  const cache = c.get('cache');
  const v = await loadViewer(cache, db, c);
  if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
  return { db, uid: v.uid };
}

/** 草稿读取：主表当前快照 + 历史版本列表（新→旧，最多 5 条） */
async function getDraft(c: Ctx): Promise<Response> {
  const { db, uid } = await viewer(c);
  const kind = normKind(c.req.query('kind'));
  const target = Math.max(0, intParam(c.req.query('target'), 0));
  const cur = await db
    .prepare<{ payload: string; saved_at: number }>(
      'SELECT payload, saved_at FROM bbs_user_draft WHERE uid = ? AND kind = ? AND target = ?',
    )
    .bind(uid, kind, target)
    .first<{ payload: string; saved_at: number }>();
  const hist = await db
    .prepare<{ id: number; payload: string; saved_at: number }>(
      'SELECT id, payload, saved_at FROM bbs_user_draft_history WHERE uid = ? AND kind = ? AND target = ? ORDER BY saved_at DESC, id DESC LIMIT 5',
    )
    .bind(uid, kind, target)
    .all();
  return ok(c, 'ok', {
    data: {
      draft: cur ? { payload: String(cur.payload ?? ''), savedAt: Number(cur.saved_at ?? 0) } : null,
      history: (hist.results ?? []).map((h) => ({
        id: Number(h.id),
        payload: String(h.payload ?? ''),
        savedAt: Number(h.saved_at ?? 0),
      })),
    },
  });
}

/**
 * 草稿写入：乐观锁 + 主表 UPSERT + 历史插入 + 超限裁剪（批次内完成，失败整体回吐错误）。
 * 新前端带 baseSavedAt（上次见到的云端版本）/ clientSavedAt（本地保存时间）：
 *  - 云端当前版本 > baseSavedAt ⇒ 冲突，accepted=false，不写主表也不插历史，本地草稿原样保留；
 *  - 否则写入，savedAt 取客户端时间（至少比 base 前进 1ms），跨设备按客户端时钟推进版本；
 *  - 旧前端两个字段都不带 ⇒ 保持原行为（服务端 Date.now()，无锁），返回 accepted=true 兼容。
 */
async function putDraft(c: Ctx): Promise<Response> {
  const { db, uid } = await viewer(c);
  let body: Record<string, unknown>;
  try {
    body = (await c.req.json()) as Record<string, unknown>;
  } catch {
    throw new AppError(Code.VALIDATION_ERROR, 'invalid json');
  }
  const kind = normKind(typeof body.kind === 'string' ? body.kind : '');
  const target = Math.max(0, Number(body.target) || 0);
  const payload = typeof body.payload === 'string' ? body.payload : '';
  if (!payload || payload.length > PAYLOAD_MAX) {
    throw new AppError(Code.VALIDATION_ERROR, 'invalid payload');
  }
  /* 只有 clientSavedAt 时它同时充当基线：仅本地时间、不知道云端版本的调用方也能被锁住。
     两字段都缺 = 旧前端，跳过预读与锁条件。 */
  const rawBase = body.baseSavedAt ?? body.clientSavedAt;
  const hasBase = rawBase !== undefined && rawBase !== null && rawBase !== '';
  const baseSavedAt = hasBase ? Math.max(0, Number(rawBase) || 0) : 0;
  const rawClient = body.clientSavedAt;
  const hasClient = rawClient !== undefined && rawClient !== null && rawClient !== '';
  const savedAt = hasClient ? Math.max(Number(rawClient) || 0, baseSavedAt + 1) : Date.now();

  if (hasBase) {
    const cur = await db
      .prepare<{ saved_at: number }>('SELECT saved_at FROM bbs_user_draft WHERE uid = ? AND kind = ? AND target = ?')
      .bind(uid, kind, target)
      .first<{ saved_at: number }>();
    const current = Number(cur?.saved_at ?? 0);
    if (current > baseSavedAt) {
      return ok(c, 'ok', { data: { savedAt: current, accepted: false } });
    }
  }

  const results = await db.batch([
    db
      .prepare(
        `INSERT INTO bbs_user_draft (uid, kind, target, payload, saved_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(uid, kind, target) DO UPDATE SET payload = excluded.payload, saved_at = excluded.saved_at
         WHERE bbs_user_draft.saved_at <= ?`,
      )
      /* bbs_user_draft 没有 base_saved_at 列（schema 不改），用绑定参数实现同一条件；
         无基线的旧调用绑一个极大值，等价于原来的无条件覆盖。 */
      .bind(uid, kind, target, payload, savedAt, hasBase ? baseSavedAt : Number.MAX_SAFE_INTEGER),
    db
      .prepare('INSERT INTO bbs_user_draft_history (uid, kind, target, payload, saved_at) VALUES (?, ?, ?, ?, ?)')
      .bind(uid, kind, target, payload, savedAt),
    db
      .prepare(
        `DELETE FROM bbs_user_draft_history WHERE uid = ? AND kind = ? AND target = ? AND id NOT IN
         (SELECT id FROM bbs_user_draft_history WHERE uid = ? AND kind = ? AND target = ? ORDER BY id DESC LIMIT ${HISTORY_KEEP})`,
      )
      .bind(uid, kind, target, uid, kind, target),
  ]);
  /* 预读与写入之间的并发窗口由上面的 WHERE 条件兜底：changes=0 表示被别的写抢先，本次未落库。
     真实 D1 的 meta.changes 恒为 number；测试替身未声明 changes 时按成功处理。 */
  const changes = results[0]?.meta?.changes;
  const accepted = typeof changes === 'number' ? changes > 0 : true;
  return ok(c, 'ok', { data: { savedAt, accepted } });
}

/** 草稿删除：主表 + 历史一并清空（发布成功后调用） */
async function deleteDraft(c: Ctx): Promise<Response> {
  const { db, uid } = await viewer(c);
  const kind = normKind(c.req.query('kind'));
  const target = Math.max(0, intParam(c.req.query('target'), 0));
  await db.batch([
    db.prepare('DELETE FROM bbs_user_draft WHERE uid = ? AND kind = ? AND target = ?').bind(uid, kind, target),
    db.prepare('DELETE FROM bbs_user_draft_history WHERE uid = ? AND kind = ? AND target = ?').bind(uid, kind, target),
  ]);
  return ok(c, 'ok', { data: { ok: true } });
}

export function draftRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.get('/api/my/drafts', getDraft);
  app.put('/api/my/drafts', putDraft);
  app.delete('/api/my/drafts', deleteDraft);
  return app;
}
