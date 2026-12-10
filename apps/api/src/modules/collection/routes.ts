/**
 * C3 内容合集 / 专题：把若干主题手工聚合为专题页。
 *  - GET  /api/collections                 公开：启用专题列表（按 sort,id）
 *  - GET  /api/collections/:slug           公开：单个专题 + 其主题摘要（仅游客可读版块 + 已过审）
 *  - GET  /api/admin/collections           后台：全部专题（含未启用）
 *  - POST /api/admin/collections           后台：新增
 *  - PUT  /api/admin/collections/:id       后台：改
 *  - DELETE /api/admin/collections/:id     后台：删
 * 数据存 0046 bbs_collection；tids 为 JSON 数组文本，读取时过滤不可见主题。
 */
import { Hono } from 'hono';
import { Code, PageSize } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import { core, intParam, type ReadEnv } from '../shared';

const now = () => Math.floor(Date.now() / 1000);
import { loadForumlist, loadGrouplist } from '../../core/loaders';
import { forumListAccessFilter } from '../../core/access';

type Row = {
  id: number; name: string; slug: string; intro: string; tids: string;
  sort: number; enabled: number; create_date: number; update_date: number;
};

export function parseTids(raw: string): number[] {
  try {
    const v: unknown = JSON.parse(raw || '[]');
    return Array.isArray(v) ? [...new Set(v.map((x) => Math.trunc(Number(x))).filter((n) => n > 0))].slice(0, 200) : [];
  } catch { return []; }
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,60}$/;

/** 重复 slug 统一转 4xx 业务错误：预检命中与 DB UNIQUE 竞态兜底同口径，避免裸 500 打高错误率 */
function slugConflict(): AppError {
  return new AppError(Code.VALIDATION_ERROR, 'common.paramError', {}, 422);
}
function isSlugUniqueError(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /UNIQUE constraint failed/i.test(msg) && /slug|bbs_collection/i.test(msg);
}

function toDto(r: Row) {
  return {
    id: Number(r.id), name: String(r.name), slug: String(r.slug), intro: String(r.intro ?? ''),
    tids: parseTids(String(r.tids ?? '[]')), sort: Number(r.sort), enabled: Number(r.enabled) === 1,
    createDate: Number(r.create_date), updateDate: Number(r.update_date),
  };
}

export function collectionRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  app.get('/api/collections', async (c) => {
    const { db } = core(c);
    const r = await db.prepare<Row>('SELECT * FROM bbs_collection WHERE enabled = 1 ORDER BY sort ASC, id ASC').all();
    return ok(c, 'ok', { data: { list: (r.results ?? []).map(toDto) } });
  });

  app.get('/api/collections/:slug', async (c) => {
    const { db, cache } = core(c);
    const slug = (c.req.param('slug') ?? '').slice(0, 80);
    const page = Math.max(1, intParam(c.req.query('page'), 1));
    const size = PageSize.THREAD_LIST;
    const row = await db.prepare<Row>('SELECT * FROM bbs_collection WHERE slug = ? AND enabled = 1').bind(slug).first<Row>();
    if (!row) throw new AppError(Code.NOT_FOUND, 'collection.notFound', {}, 404);
    const tids = parseTids(String(row.tids ?? '[]'));
    let threads: unknown[] = [];
    if (tids.length) {
      const [forumlist, grouplist] = await Promise.all([loadForumlist(cache, db), loadGrouplist(cache, db)]);
      const visible = forumListAccessFilter(forumlist, 0, grouplist);
      const fids = Object.values(visible).map((f) => Number(f.fid));
      if (fids.length) {
        const ph = tids.map(() => '?').join(',');
        const fph = fids.map(() => '?').join(',');
        const r = await db.prepare<{ tid: number; subject: string; brief: string | null; last_date: number; username: string }>(
          // bbs_thread 只有 summary，没有 brief；列别名 brief 保持旧 DTO 形状不变
          `SELECT t.tid, t.subject, t.summary AS brief, t.last_date, u.username FROM bbs_thread t
           LEFT JOIN bbs_user u ON u.uid = t.uid
           WHERE t.ok = 1 AND t.tid IN (${ph}) AND t.fid IN (${fph}) ORDER BY t.last_date DESC`,
        ).bind(...tids, ...fids).all();
        threads = r.results.map((x) => ({
          tid: Number(x.tid), subject: String(x.subject ?? ''), brief: String(x.brief ?? ''),
          lastDate: Number(x.last_date), username: String(x.username ?? ''),
        }));
      }
    }
    const total = threads.length;
    return ok(c, 'ok', {
      data: {
        ...toDto(row),
        threads: threads.slice((page - 1) * size, page * size),
        page, size, total, totalPage: Math.max(1, Math.ceil(total / size)),
      },
    });
  });

  app.get('/api/admin/collections', async (c) => {
    const { db } = core(c);
    const r = await db.prepare<Row>('SELECT * FROM bbs_collection ORDER BY sort ASC, id ASC').all();
    return ok(c, 'ok', { data: { list: (r.results ?? []).map(toDto) } });
  });

  const validate = (b: Record<string, unknown>) => {
    const name = String(b.name ?? '').trim().slice(0, 80);
    const slug = String(b.slug ?? '').trim().toLowerCase().slice(0, 80);
    if (!name) throw new AppError(Code.VALIDATION_ERROR, 'collection.nameRequired');
    if (!SLUG_RE.test(slug)) throw new AppError(Code.VALIDATION_ERROR, 'collection.slugInvalid');
    return {
      name, slug,
      intro: String(b.intro ?? '').trim().slice(0, 500),
      tids: Array.isArray(b.tids) ? parseTids(JSON.stringify(b.tids)) : [],
      sort: Math.max(0, Math.min(9999, Math.trunc(Number(b.sort) || 0))),
      enabled: b.enabled === false || b.enabled === 0 ? 0 : 1,
    };
  };

  app.post('/api/admin/collections', async (c) => {
    const { db } = core(c);
    const v = validate(await c.req.json().catch(() => ({})));
    const dup = await db.prepare<{ id: number }>('SELECT id FROM bbs_collection WHERE slug = ?').bind(v.slug).first<{ id: number }>();
    if (dup) throw slugConflict();
    const ts = now();
    try {
      await db.prepare(
        `INSERT INTO bbs_collection (name,slug,intro,tids,sort,enabled,create_date,update_date) VALUES (?,?,?,?,?,?,?,?)`,
      ).bind(v.name, v.slug, v.intro, JSON.stringify(v.tids), v.sort, v.enabled, ts, ts).run();
    } catch (e) {
      // 预检与写入之间的并发 insert：唯一索引兜底，仍返回同一业务错误
      if (isSlugUniqueError(e)) throw slugConflict();
      throw e;
    }
    return ok(c, 'ok', { data: { slug: v.slug } });
  });

  app.put('/api/admin/collections/:id', async (c) => {
    const { db } = core(c);
    const id = Math.trunc(Number(c.req.param('id')) || 0);
    if (id <= 0) throw new AppError(Code.VALIDATION_ERROR, 'collection.idInvalid');
    const row = await db.prepare<{ id: number }>('SELECT id FROM bbs_collection WHERE id = ?').bind(id).first<{ id: number }>();
    if (!row) throw new AppError(Code.NOT_FOUND, 'collection.notFound', {}, 404);
    const v = validate(await c.req.json().catch(() => ({})));
    // 排除自身：仅改名/其它字段时同 slug 仍可保存
    const dup = await db.prepare<{ id: number }>('SELECT id FROM bbs_collection WHERE slug = ? AND id <> ?').bind(v.slug, id).first<{ id: number }>();
    if (dup) throw slugConflict();
    try {
      await db.prepare(
        `UPDATE bbs_collection SET name=?,slug=?,intro=?,tids=?,sort=?,enabled=?,update_date=? WHERE id=?`,
      ).bind(v.name, v.slug, v.intro, JSON.stringify(v.tids), v.sort, v.enabled, now(), id).run();
    } catch (e) {
      if (isSlugUniqueError(e)) throw slugConflict();
      throw e;
    }
    return ok(c, 'ok', { data: { slug: v.slug } });
  });

  app.delete('/api/admin/collections/:id', async (c) => {
    const { db } = core(c);
    const id = Math.trunc(Number(c.req.param('id')) || 0);
    if (id <= 0) throw new AppError(Code.VALIDATION_ERROR, 'collection.idInvalid');
    await db.prepare('DELETE FROM bbs_collection WHERE id = ?').bind(id).run();
    return ok(c, 'ok', { data: { id } });
  });

  return app;
}
