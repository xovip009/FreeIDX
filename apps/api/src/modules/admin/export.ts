/**
 * 后台数据导出（M1）：按条件把 用户/主题/回帖 导成 CSV 或 JSON。
 *   GET /api/admin/export/users   ?format=csv|json&fid=&page=&size=
 *   GET /api/admin/export/threads ?format=csv|json&fid=&page=&size=
 *   GET /api/admin/export/posts   ?format=csv|json&fid=&page=&size=
 *
 * 设计取舍（D1 预算铁律，HARD=50）：
 *  - 每请求固定 2 条语句（一条 COUNT + 一条分页 SELECT），size 上限 100；
 *    前端按 total/totalPage 循环推进即可全量导出，单请求不爆预算。
 *  - 显式投影列（§7 禁 SELECT *）：用户走 USER_ADMIN_LIST_COLS、主题 THREAD_LIST_COLS、
 *    回帖 POST_PAGE_COLS（不含大正文 message，避免单响应过大；正文按需在详情页看）。
 *  - CSV：表头 = 列名，值做 CSV 转义（引号/换行/逗号）；JSON：原样对象数组。
 *  - fid 过滤：主题按 fid；回帖按首帖所属主题 fid（JOIN bbs_thread）；用户不支持 fid（忽略）。
 *  全部挂在 adminGuard + CSRF（GET 读不触发 CSRF，与后台列表一致）。
 */
import { Hono, type Context } from 'hono';
import { ok } from '../../middleware/envelope';
import {
  POST_PAGE_COLS,
  THREAD_LIST_COLS,
  USER_ADMIN_LIST_COLS,
} from '../../core/db/columns';
import { ipToStr } from '../../core/auth/session';
import { core, intParam, totalPageOf, type ReadEnv } from '../shared';

type Ctx = Context<ReadEnv>;

const SIZES = (v: number): number => Math.min(100, Math.max(1, v));

/**
 * CSV 字段转义：含 逗号/引号/换行 时加引号并转义内嵌引号。
 * B1 防公式注入：首字符为 `= + - @ \t \r` 的用户可控值（username/nickname/subject 等）
 * 前置单引号，使其被 Excel/WPS 当文本而非公式；前置后再走原有 CSV 转义。
 */
function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** 渲染行对象为 CSV（首行表头）；列顺序 = cols 入参顺序（与 SELECT 投影一致） */
function toCsv(cols: string[], rows: Record<string, unknown>[]): string {
  const lines = [cols.map(csvCell).join(',')];
  for (const r of rows) lines.push(cols.map((c) => csvCell(r[c])).join(','));
  return lines.join('\r\n');
}

function pageArgs(c: Ctx): { page: number; size: number } {
  const page = Math.max(1, intParam(c.req.query('page'), 1));
  const size = SIZES(intParam(c.req.query('size'), 100));
  return { page, size };
}

function formatOf(c: Ctx): 'csv' | 'json' {
  const f = (c.req.query('format') ?? 'json').toLowerCase();
  return f === 'csv' ? 'csv' : 'json';
}

export function adminExportRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  // ---------------- 用户导出 ----------------
  app.get('/api/admin/export/users', async (c) => {
    const { db } = core(c);
    const { page, size } = pageArgs(c);
    const cols = USER_ADMIN_LIST_COLS.split(',');
    // 用户无 fid 维度；email/create_ip 为后台敏感列，导出保留（管理员已鉴权），create_ip 转点分
    const cnt = await db.prepare<{ n: number }>('SELECT COUNT(*) AS n FROM bbs_user').first<{ n: number }>();
    const total = Number(cnt?.n ?? 0);
    const rows = await db
      .prepare<Record<string, unknown>>(
        `SELECT ${USER_ADMIN_LIST_COLS} FROM bbs_user ORDER BY uid DESC LIMIT ? OFFSET ?`,
      )
      .bind(size, (page - 1) * size)
      .all();
    const list = rows.results.map((r) => ({ ...r, create_ip_fmt: ipToStr(Number(r.create_ip ?? 0)) }));
    const fmt = formatOf(c);
    if (fmt === 'csv') {
      const body = toCsv(cols, list as Record<string, unknown>[]);
      return c.text(body, 200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="freeidx-users-page${page}.csv"`,
        'cache-control': 'no-store',
      });
    }
    return ok(c, 'ok', { data: { total, page, size, totalPage: totalPageOf(total, size), list } });
  });

  // ---------------- 主题导出（fid 可选） ----------------
  app.get('/api/admin/export/threads', async (c) => {
    const { db } = core(c);
    const { page, size } = pageArgs(c);
    const fid = intParam(c.req.query('fid'));
    const where = fid > 0 ? ' WHERE fid = ?' : '';
    const p1 = fid > 0 ? [fid] : [];
    const cols = THREAD_LIST_COLS.split(',');
    const cnt = await db.prepare<{ n: number }>(`SELECT COUNT(*) AS n FROM bbs_thread${where}`).bind(...p1).first<{ n: number }>();
    const total = Number(cnt?.n ?? 0);
    const rows = await db
      .prepare<Record<string, unknown>>(
        `SELECT ${THREAD_LIST_COLS} FROM bbs_thread${where} ORDER BY tid DESC LIMIT ? OFFSET ?`,
      )
      .bind(...p1, size, (page - 1) * size)
      .all();
    const fmt = formatOf(c);
    if (fmt === 'csv') {
      const body = toCsv(cols, rows.results);
      return c.text(body, 200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="freeidx-threads-page${page}.csv"`,
        'cache-control': 'no-store',
      });
    }
    return ok(c, 'ok', { data: { total, page, size, totalPage: totalPageOf(total, size), list: rows.results } });
  });

  // ---------------- 回帖导出（fid 经首帖主题） ----------------
  app.get('/api/admin/export/posts', async (c) => {
    const { db } = core(c);
    const { page, size } = pageArgs(c);
    const fid = intParam(c.req.query('fid'));
    // fid>0：限定首帖所属主题在该版块；isfirst=0 取普通回帖（首帖正文归主题，不在此导出）
    const join = fid > 0 ? ' JOIN bbs_thread t ON t.tid = p.tid' : '';
    const where = fid > 0 ? ` WHERE t.fid = ? AND p.isfirst = 0` : ' WHERE p.isfirst = 0';
    const p1 = fid > 0 ? [fid] : [];
    const cols = POST_PAGE_COLS.split(',');
    const cnt = await db
      .prepare<{ n: number }>(`SELECT COUNT(*) AS n FROM bbs_post p${join}${where}`)
      .bind(...p1)
      .first<{ n: number }>();
    const total = Number(cnt?.n ?? 0);
    const rows = await db
      .prepare<Record<string, unknown>>(
        `SELECT ${POST_PAGE_COLS} FROM bbs_post p${join}${where} ORDER BY p.pid DESC LIMIT ? OFFSET ?`,
      )
      .bind(...p1, size, (page - 1) * size)
      .all();
    const fmt = formatOf(c);
    if (fmt === 'csv') {
      const body = toCsv(cols, rows.results);
      return c.text(body, 200, {
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="freeidx-posts-page${page}.csv"`,
        'cache-control': 'no-store',
      });
    }
    return ok(c, 'ok', { data: { total, page, size, totalPage: totalPageOf(total, size), list: rows.results } });
  });

  return app;
}
