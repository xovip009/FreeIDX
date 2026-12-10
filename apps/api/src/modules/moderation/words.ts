/**
 * B2 敏感词库后台管理（结构化 CRUD + 命中日志）：
 *  GET    /api/admin/moderation/words/v2?q=&page=&size=   词表（搜索 + 分页）
 *  POST   /api/admin/moderation/words/v2                  新增词
 *  PUT    /api/admin/moderation/words/v2/:id              编辑（词/启停/级别/备注）
 *  DELETE /api/admin/moderation/words/v2/:id              删除
 *  GET    /api/admin/moderation/words/hits?page=           命中日志
 *
 * 兼容策略：每次写后从 bbs_sensitive_word(enabled=1) 重建 bbs_kv.mod_words，
 * 写侧闸门 assertNoBadWord() 继续读 KV，零改动生效。
 */
import { Hono, type Context } from 'hono';
import { Code } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import type { D1b, Stmt } from '../../core/db';
import { intParam, readJsonObject, totalPageOf, type ReadEnv } from '../shared';
import { adminUidOf } from '../shared';

type Ctx = Context<ReadEnv>;
const now = () => Math.floor(Date.now() / 1000);
/** 读缓存上限：5000 词（KV 单值 ~几十 KB，远低于限制）；超限在新增时显式拒绝，避免静默失效。 */
const MAX_WORDS = 5000;

/** 当前启用的敏感词数（新增前校验，超限返回 false 由调用方报错）。 */
export async function enabledWordCount(db: D1b): Promise<number> {
  const row = await db.prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_sensitive_word WHERE enabled = 1').first<{ c: number }>();
  return Number(row?.c ?? 0);
}

/**
 * mod_words 读缓存的**唯一写入口**（B6）：旧版全量保存与 v2 CRUD 都必须经此构造 REPLACE 语句，
 * 两条路径不再各写一份 SQL。写侧闸门 assertNoBadWord 读的就是这个 KV。
 * 返回 Stmt 而非直接执行，便于调用方放进同一个 db.batch() 事务，保证「词库表 + KV」要么同成要么同败。
 */
export function wordCacheReplaceStmt(db: D1b, words: string[]): Stmt {
  return db.prepare('REPLACE INTO bbs_kv (k,v,expiry) VALUES (?,?,0)').bind('mod_words', JSON.stringify(words)) as unknown as Stmt;
}

/** 重建 bbs_kv.mod_words 读缓存（v2 CRUD 用；词表从权威表读出后经同一写入口落 KV）。 */
async function syncWordCache(db: D1b): Promise<void> {
  const rows = await db.prepare<{ word: string }>('SELECT word FROM bbs_sensitive_word WHERE enabled = 1 ORDER BY id LIMIT ?')
    .bind(MAX_WORDS).all();
  const words = (rows.results ?? []).map((r) => String(r.word));
  await db.batch([wordCacheReplaceStmt(db, words)]);
}

function normalizeWord(raw: unknown): string {
  return String(raw ?? '').trim().replace(/[,，\s]/g, '').slice(0, 32);
}

/** GET 词表 */
async function listWords(c: Ctx): Promise<Response> {
  const db = c.get('db');
  const q = String(c.req.query('q') ?? '').trim().slice(0, 32);
  const page = Math.max(1, Number(c.req.query('page')) || 1);
  const size = Math.max(1, Math.min(100, Number(c.req.query('size')) || 20));
  const where = q ? 'WHERE word LIKE ?' : '';
  const params = q ? [`%${q}%`] : [];
  const cnt = await db.prepare<{ c: number }>(`SELECT COUNT(*) AS c FROM bbs_sensitive_word ${where}`).bind(...params).first<{ c: number }>();
  const total = Number(cnt?.c ?? 0);
  const rows = await db
    .prepare<Record<string, unknown>>(`SELECT id,word,level,enabled,note,operator_uid,create_date,update_date FROM bbs_sensitive_word ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
    .bind(...params, size, (page - 1) * size)
    .all();
  return ok(c, 'ok', { data: { total, page, size, totalPage: totalPageOf(total, size), list: rows.results } });
}

/** POST 新增词 */
async function createWord(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const db = c.get('db');
  const b = await readJsonObject(c);
  const word = normalizeWord(b.word);
  if (!word) throw new AppError(Code.VALIDATION_ERROR, t('moderation.badWords'));
  const uid = await adminUidOf(c);
  if (b.enabled !== 0 && (await enabledWordCount(db)) >= MAX_WORDS) {
    throw new AppError(Code.VALIDATION_ERROR, t('moderation.tooManyWords'));
  }
  await db
    .prepare('INSERT OR IGNORE INTO bbs_sensitive_word (word,level,enabled,note,operator_uid,create_date,update_date) VALUES (?,?,?,?,?,?,?)')
    .bind(word, Math.max(1, Math.min(2, Number(b.level) || 1)), b.enabled === 0 ? 0 : 1, String(b.note ?? '').slice(0, 100), uid, now(), now())
    .run();
  await syncWordCache(db);
  return ok(c, t('moderation.saved'), { data: { word } });
}

/** PUT 编辑词 */
async function updateWord(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const db = c.get('db');
  const id = intParam(c.req.param('id'));
  const b = await readJsonObject(c);
  const uid = await adminUidOf(c);
  const sets: string[] = [];
  const vals: (number | string)[] = [];
  if ('word' in b) { const w = normalizeWord(b.word); if (w) { sets.push('word = ?'); vals.push(w); } }
  if ('level' in b) { sets.push('level = ?'); vals.push(Math.max(1, Math.min(2, Number(b.level) || 1))); }
  if ('enabled' in b) { sets.push('enabled = ?'); vals.push(b.enabled === 0 ? 0 : 1); }
  if ('note' in b) { sets.push('note = ?'); vals.push(String(b.note ?? '').slice(0, 100)); }
  if (!sets.length) throw new AppError(Code.VALIDATION_ERROR, t('common.noFieldsToUpdate'));
  sets.push('operator_uid = ?', 'update_date = ?');
  vals.push(uid, now(), id);
  // 改成已存在的词会撞 uk_sensitive_word 唯一索引：捕获后给友好错误，而非 500
  try {
    await db.prepare(`UPDATE bbs_sensitive_word SET ${sets.join(',')} WHERE id = ?`).bind(...vals).run();
  } catch {
    throw new AppError(Code.VALIDATION_ERROR, t('moderation.duplicateWord'));
  }
  await syncWordCache(db);
  return ok(c, t('moderation.saved'), { data: { ok: true } });
}

/** DELETE 删词 */
async function deleteWord(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const db = c.get('db');
  const id = intParam(c.req.param('id'));
  await db.prepare('DELETE FROM bbs_sensitive_word WHERE id = ?').bind(id).run();
  await syncWordCache(db);
  return ok(c, t('common.deleted'), { data: { ok: true } });
}

/** GET 命中日志 */
async function listHits(c: Ctx): Promise<Response> {
  const db = c.get('db');
  const page = Math.max(1, Number(c.req.query('page')) || 1);
  const size = Math.max(1, Math.min(100, Number(c.req.query('size')) || 20));
  const cnt = await db.prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_sensitive_hit').first<{ c: number }>();
  const total = Number(cnt?.c ?? 0);
  const rows = await db
    .prepare<Record<string, unknown>>('SELECT id,word,uid,scene,tid,create_date FROM bbs_sensitive_hit ORDER BY id DESC LIMIT ? OFFSET ?')
    .bind(size, (page - 1) * size)
    .all();
  return ok(c, 'ok', { data: { total, page, size, totalPage: totalPageOf(total, size), list: rows.results } });
}

export function sensitiveWordsRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.get('/api/admin/moderation/words/v2', listWords);
  app.post('/api/admin/moderation/words/v2', createWord);
  app.put('/api/admin/moderation/words/v2/:id', updateWord);
  app.delete('/api/admin/moderation/words/v2/:id', deleteWord);
  app.get('/api/admin/moderation/words/hits', listHits);
  return app;
}
