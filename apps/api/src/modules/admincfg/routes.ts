/**
 * D1 后台配置搜索 + D2 配置审计查询（挂载于 adminGuard 之后）。
 *  - GET /api/admin/config/search?q=xxx  —— 在插件 schema 字段里搜 key/label，返回可跳转结果；
 *  - GET /api/admin/config/audit?scope=&target=&page=  —— 配置变更记录（脱敏后 diff）。
 */
import { Hono } from 'hono';
import { ok } from '../../middleware/envelope';
import { ADMIN_CATALOG, extSchemaOf } from '../../core/extensions';
import { core, type ReadEnv } from '../shared';
import { rebuildSeoBatch, resetSeoRebuild } from '../seo/generate';
import { isValidWideWebp, wideKey } from '../attach/core';
import { searchConfigFields, type SchemaField } from './core';

interface AuditRow {
  id: number;
  scope: string;
  target: string;
  uid: number;
  action: string;
  before: string;
  after: string;
  create_date: number;
}

export function adminConfigRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  app.get('/api/admin/config/search', async (c) => {
    const q = c.req.query('q') ?? '';
    const cat = ADMIN_CATALOG.flatMap((mod) => {
      const schema = extSchemaOf(mod);
      if (!schema) return [];
      return [{
        id: mod.manifest.id,
        name: typeof mod.manifest.name === 'string' ? mod.manifest.name : (Object.values(mod.manifest.name ?? {})[0] ?? mod.manifest.id),
        fields: schema.fields as SchemaField[],
      }];
    });
    return ok(c, 'ok', { data: { hits: searchConfigFields(cat, q) } });
  });

  app.get('/api/admin/config/audit', async (c) => {
    const { db } = core(c);
    const scope = (c.req.query('scope') ?? '').slice(0, 20);
    const target = (c.req.query('target') ?? '').slice(0, 80);
    const page = Math.max(1, Math.min(10000, Math.trunc(Number(c.req.query('page')) || 1)));
    const size = 20;
    const where: string[] = [];
    const args: unknown[] = [];
    if (scope) { where.push('scope = ?'); args.push(scope); }
    if (target) { where.push('target = ?'); args.push(target); }
    const clause = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const total = await db.prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_config_audit' + clause)
      .bind(...args)
      .first<{ c: number }>();
    const rows = await db.prepare<AuditRow>(
      'SELECT id,scope,target,uid,action,before,after,create_date FROM bbs_config_audit' + clause + ' ORDER BY id DESC LIMIT ? OFFSET ?',
    )
      .bind(...args, size, (page - 1) * size)
      .all();
    const list = (rows.results ?? []).map((r) => ({
      id: Number(r.id),
      scope: r.scope,
      target: r.target,
      uid: Number(r.uid),
      action: r.action,
      before: safeJson(r.before),
      after: safeJson(r.after),
      createDate: Number(r.create_date),
    }));
    return ok(c, 'ok', { data: { list, total: Number(total?.c) || 0, page, size } });
  });


  /** D3 高风险操作审计列表（0041）：仅管理员可达，分页有界。 */
  app.get('/api/admin/action-audit', async (c) => {
    const { db } = core(c);
    const page = Math.max(1, Math.min(10000, Math.trunc(Number(c.req.query('page')) || 1)));
    const size = 20;
    const total = await db.prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_admin_action_audit').first<{ c: number }>();
    const rows = await db.prepare<{ id: number; uid: number; action: string; target: string; detail: string; create_date: number }>(
      'SELECT id,uid,action,target,detail,create_date FROM bbs_admin_action_audit ORDER BY id DESC LIMIT ? OFFSET ?',
    ).bind(size, (page - 1) * size).all();
    return ok(c, 'ok', {
      data: {
        list: (rows.results ?? []).map((r) => ({
          id: Number(r.id), uid: Number(r.uid), action: r.action, target: r.target,
          detail: safeJson(r.detail), createDate: Number(r.create_date),
        })),
        total: Number(total?.c) || 0, page, size,
      },
    });
  });

  /**
   * B1 存量 SEO 产物有界回填：每调用处理一批（默认 20 条，上限 50），
   * 游标存 bbs_kv，重复调用直到 done=true。adminGuard 已覆盖 /api/admin/*，
   * adminActionAudit 对 /api/admin/seo/* 不在高危正则内（只读游标 + 生成静态页，非破坏性写）。
   */
  app.post('/api/admin/seo/rebuild', async (c) => {
    const { db, cache } = core(c);
    if (!c.env.FILES || typeof c.env.FILES.put !== 'function') {
      return ok(c, 'ok', { data: { done: true, lastCount: 0, total: 0, cursor: 0, skipped: true } });
    }
    const body: { limit?: number; reset?: boolean } = await c.req.json<{ limit?: number; reset?: boolean }>().catch(() => ({}));
    if (body.reset === true) await resetSeoRebuild(db);
    const progress = await rebuildSeoBatch({ db, cache, env: c.env }, body.limit ?? 20);
    return ok(c, 'ok', { data: progress });
  });

  /**
   * C1 存量附件中尺寸回填：服务端只做「扫描缺失 + 校验落盘」，WebP 缩放由浏览器 canvas 完成
   * （Workers 无图像编解码能力）。列表按 aid 游标分页，批内 R2 并发 5 探测 wide 是否已存在。
   */
  app.get('/api/admin/attach/wide/pending', async (c) => {
    const { db } = core(c);
    const bucket = c.env.FILES;
    if (!bucket || typeof bucket.get !== 'function') {
      return ok(c, 'ok', { data: { list: [], cursor: 0, done: true, skipped: true } });
    }
    const cursor = Math.max(0, Math.trunc(Number(c.req.query('cursor')) || 0));
    const limit = Math.max(1, Math.min(50, Math.trunc(Number(c.req.query('limit')) || 20)));
    const rows = await db
      .prepare<{ aid: number; filename: string }>(
        'SELECT aid,filename FROM bbs_attach WHERE aid > ? AND isimage = 1 AND status = 0 ORDER BY aid ASC LIMIT ?',
      )
      .bind(cursor, limit)
      .all();
    const candidates = rows.results ?? [];
    const hasWide = await Promise.all(
      candidates.map(async (r) => {
        try {
          return (await bucket.get(wideKey(Number(r.aid)))) !== null;
        } catch {
          return true; // 探测失败视为已存在，避免重复生成造成覆盖
        }
      }),
    );
    const list = candidates.filter((_, i) => !hasWide[i]).map((r) => Number(r.aid));
    const last = candidates.length ? Number(candidates[candidates.length - 1]!.aid) : cursor;
    return ok(c, 'ok', { data: { list, cursor: last, done: candidates.length < limit } });
  });

  /** 接收浏览器生成的 800px WebP；校验魔数/体积与附件类型后落 R2，重复上传同 key 覆盖（幂等） */
  app.post('/api/admin/attach/wide', async (c) => {
    const { db } = core(c);
    const bucket = c.env.FILES;
    if (!bucket || typeof bucket.put !== 'function') {
      return ok(c, 'storage unavailable', { data: { ok: false } });
    }
    const body: { aid?: number; wide?: string } = await c.req.json<{ aid?: number; wide?: string }>().catch(() => ({}));
    const aid = Math.trunc(Number(body.aid));
    if (!Number.isFinite(aid) || aid <= 0 || typeof body.wide !== 'string' || body.wide.length > 250_000) {
      return ok(c, 'invalid payload', { data: { ok: false } });
    }
    let bytes: Uint8Array;
    try {
      const bin = atob(body.wide);
      bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    } catch {
      return ok(c, 'invalid payload', { data: { ok: false } });
    }
    if (!isValidWideWebp(bytes)) return ok(c, 'invalid payload', { data: { ok: false } });
    const row = await db
      .prepare<{ aid: number }>('SELECT aid FROM bbs_attach WHERE aid = ? AND isimage = 1 AND status = 0')
      .bind(aid)
      .first<{ aid: number }>();
    if (!row) return ok(c, 'attachment not found', { data: { ok: false } });
    await bucket.put(wideKey(aid), bytes, { httpMetadata: { contentType: 'image/webp' } });
    return ok(c, 'ok', { data: { ok: true, aid } });
  });

  return app;
}

function safeJson(raw: string | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v: unknown = JSON.parse(raw);
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
  } catch {
    return {};
  }
}
