/**
 * B1 个人数据自助导出：用户导出自己的主题/回帖/私信/草稿（JSON 信封 / CSV 下载）。
 *   GET /api/my/export?type=threads|posts|messages|drafts&format=json|csv&page=&size=
 *
 * 设计约束：
 *  - 登录保护（游客 NOT_LOGIN）+ 分钟桶频控（my_export，防脚本批量拖库自己的数据）。
 *  - 零迁移：全部读现有表；只导出「当前登录 uid 自己」的数据，不暴露他人内容。
 *  - D1 预算：每请求 2 条语句（COUNT + 分页 SELECT），size ≤ 100；前端循环推进可全量导出。
 *  - 显式投影（禁 SELECT *）：主题不含正文（正文在 posts）、回帖正文经付费段脱敏、
 *    私信只取与我相关会话（recvuid=我 OR fromuid=我），草稿仅当前用户。
 *  - CSV 防公式注入：首字符 = + - @ 等前置单引号（与后台导出同口径）。
 */
import { Hono, type Context } from 'hono';
import { Code } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import { loadViewer, reqIp } from '../../core/loaders';
import { ipToLong } from '../../core/auth/session';
import { ACTION_LIMITS, actionRateAllow } from '../../core/rate-limit';
import { intParam, totalPageOf, redactPaidBlocks, type ReadEnv } from '../shared';

type Ctx = Context<ReadEnv>;
type ExportType = 'threads' | 'posts' | 'messages' | 'drafts';

/** 每类导出的显式投影列（CSV 表头 = 此顺序） */
const SPEC: Record<ExportType, { cols: string; table: string; where: string; order: string }> = {
  threads: {
    cols: 'tid,fid,subject,summary,tags,lang,ok,create_date,last_date',
    table: 'bbs_thread',
    where: 'uid = ?',
    order: 'tid DESC',
  },
  posts: {
    cols: 'pid,tid,isfirst,message_fmt,ok,create_date',
    table: 'bbs_post',
    where: 'uid = ?',
    order: 'pid DESC',
  },
  messages: {
    cols: 'nid,cid,fromuid,recvuid,message,type,isread,create_date',
    table: 'bbs_notice n',
    where: '(n.recvuid = ? OR n.fromuid = ?)',
    order: 'n.nid DESC',
  },
  drafts: {
    cols: 'kind,target,payload,saved_at',
    table: 'bbs_user_draft',
    where: 'uid = ?',
    order: 'saved_at DESC',
  },
};

/** CSV 字段转义：含 逗号/引号/换行 加引号；首字符 = + - @ 等前置单引号防公式注入 */
function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

function toCsv(cols: string[], rows: Record<string, unknown>[]): string {
  const lines = [cols.join(',')];
  for (const r of rows) lines.push(cols.map((c) => csvCell(r[c])).join(','));
  return lines.join('\r\n');
}

/** 导出时按类型做最小化脱敏：回帖正文剥离付费段标记；草稿 payload 原样（用户自己的数据） */
function sanitize(type: ExportType, r: Record<string, unknown>): Record<string, unknown> {
  if (type === 'posts' && typeof r.message_fmt === 'string') {
    return { ...r, message_fmt: redactPaidBlocks(r.message_fmt) };
  }
  return r;
}

export async function myExport(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const db = c.get('db');
  const cache = c.get('cache');
  const v = await loadViewer(cache, db, c);
  if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));

  // 频控：uid + IP 双闸（与搜索/发帖同口径）
  if (!(await actionRateAllow(db, 'my_export', v.uid, ipToLong(reqIp(c)), ACTION_LIMITS.my_export))) {
    throw new AppError(Code.RATE_LIMITED, t('write.tooFast'));
  }

  const raw = (c.req.query('type') ?? '').toLowerCase();
  const type: ExportType = raw === 'posts' || raw === 'messages' || raw === 'drafts' || raw === 'threads' ? raw : 'threads';
  const fmt = (c.req.query('format') ?? 'json').toLowerCase() === 'csv' ? 'csv' : 'json';
  const page = Math.max(1, intParam(c.req.query('page'), 1));
  const size = Math.min(100, Math.max(1, intParam(c.req.query('size'), 100)));
  const spec = SPEC[type];
  const cols = spec.cols.split(',');
  const params: (number | string)[] = type === 'messages' ? [v.uid, v.uid] : [v.uid];

  const cnt = await db
    .prepare<{ n: number }>(`SELECT COUNT(*) AS n FROM ${spec.table} WHERE ${spec.where}`)
    .bind(...params)
    .first<{ n: number }>();
  const total = Number(cnt?.n ?? 0);
  const rows = await db
    .prepare<Record<string, unknown>>(`SELECT ${spec.cols} FROM ${spec.table} WHERE ${spec.where} ORDER BY ${spec.order} LIMIT ? OFFSET ?`)
    .bind(...params, size, (page - 1) * size)
    .all();
  const list = rows.results.map((r) => sanitize(type, r as Record<string, unknown>));

  if (fmt === 'csv') {
    return c.text(toCsv(cols, list), 200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="freeidx-my-${type}-page${page}.csv"`,
      'cache-control': 'no-store',
    });
  }
  return ok(c, 'ok', { data: { type, total, page, size, totalPage: totalPageOf(total, size), list } });
}

export function myExportRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.get('/api/my/export', myExport);
  return app;
}
