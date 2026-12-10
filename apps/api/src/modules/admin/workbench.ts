/**
 * B4 统一审核工作台：把主题/回帖/用户/举报四条待审队列聚合到单一接口。
 * 不新建队列表（避免双写不一致），直接读各源表；行内动作仍走既有 /api/check 与举报处理接口。
 * 按 B3 adminScope 过滤版块：超管全站，版主/运营仅可见授权版块（用户队列不带 fid，仅超管可见）。
 */
import { Hono, type Context } from 'hono';
import { ok } from '../../middleware/envelope';
import type { ReadEnv } from '../shared';
import { fidCond, scopeFids, totalPageOf } from '../shared';

type Ctx = Context<ReadEnv>;
const PAGE_SIZE = 20;
type Kind = 'all' | 'thread' | 'post' | 'user' | 'report';

interface Row {
  kind: Exclude<Kind, 'all'>;
  id: number;
  fid: number;
  summary: string;
  reason: string;
  status: number;
  create_date: number;
}

async function queueOf(c: Ctx, kind: Exclude<Kind, 'all'>, fids: number[] | undefined): Promise<Row[]> {
  const db = c.get('db');
  if (kind === 'thread') {
    const cond = fidCond(fids, 'fid');
    const rows = await db.prepare<Record<string, number | string>>(
      `SELECT tid AS id,fid,subject AS summary,ok AS status,create_date FROM bbs_thread WHERE ok = 0${cond.sql} ORDER BY tid DESC LIMIT ?`,
    ).bind(...cond.params, PAGE_SIZE).all();
    return (rows.results ?? []).map((r) => ({ kind, id: Number(r.id), fid: Number(r.fid), summary: String(r.summary), reason: '', status: Number(r.status), create_date: Number(r.create_date) }));
  }
  if (kind === 'post') {
    const cond = fidCond(fids, 't.fid');
    const rows = await db.prepare<Record<string, number | string>>(
      `SELECT p.pid AS id,t.fid AS fid,SUBSTR(p.message,1,120) AS summary,p.ok AS status,p.create_date
       FROM bbs_post p JOIN bbs_thread t ON t.tid = p.tid WHERE p.ok = 0 AND p.isfirst = 0${cond.sql} ORDER BY p.pid DESC LIMIT ?`,
    ).bind(...cond.params, PAGE_SIZE).all();
    return (rows.results ?? []).map((r) => ({ kind, id: Number(r.id), fid: Number(r.fid), summary: String(r.summary), reason: '', status: Number(r.status), create_date: Number(r.create_date) }));
  }
  if (kind === 'report') {
    const cond = fidCond(fids, 'r.fid');
    const rows = await db.prepare<Record<string, number | string>>(
      `SELECT r.id,r.fid,r.reason,r.status,r.create_date,SUBSTR(t.subject,1,120) AS summary
       FROM bbs_report r LEFT JOIN bbs_thread t ON t.tid = r.tid WHERE r.status = 0${cond.sql} ORDER BY r.id DESC LIMIT ?`,
    ).bind(...cond.params, PAGE_SIZE).all();
    return (rows.results ?? []).map((r) => ({ kind, id: Number(r.id), fid: Number(r.fid), summary: String(r.summary ?? ''), reason: String(r.reason), status: Number(r.status), create_date: Number(r.create_date) }));
  }
  // user 队列无 fid：仅超管可看
  if (fids !== undefined) return [];
  const rows = await db.prepare<Record<string, number | string>>(
    'SELECT uid AS id,0 AS fid,username AS summary,ok AS status,create_date FROM bbs_user WHERE ok = 0 ORDER BY uid DESC LIMIT ?',
  ).bind(PAGE_SIZE).all();
  return (rows.results ?? []).map((r) => ({ kind, id: Number(r.id), fid: 0, summary: String(r.summary), reason: '', status: Number(r.status), create_date: Number(r.create_date) }));
}

/** GET /api/admin/workbench?kind=&page= */
async function workbench(c: Ctx): Promise<Response> {
  const raw = String(c.req.query('kind') ?? 'all');
  const kind: Kind = ['all', 'thread', 'post', 'user', 'report'].includes(raw) ? (raw as Kind) : 'all';
  const page = Math.max(1, Number(c.req.query('page')) || 1);
  const fids = scopeFids(c);
  const kinds: Exclude<Kind, 'all'>[] = kind === 'all' ? ['thread', 'post', 'report', 'user'] : [kind];
  const groups = await Promise.all(kinds.map((k) => queueOf(c, k, fids)));
  const merged = groups.flat().sort((a, b) => b.create_date - a.create_date);
  const total = merged.length;
  const list = merged.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  return ok(c, 'ok', { data: { kind, page, size: PAGE_SIZE, total, totalPage: totalPageOf(total, PAGE_SIZE), list } });
}

export function workbenchRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.get('/api/admin/workbench', workbench);
  return app;
}
