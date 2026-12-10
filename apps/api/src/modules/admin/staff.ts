/**
 * B3 后台角色管理（仅 gid=1 真超管可操作）：
 *  GET    /api/admin/staff                角色列表
 *  POST   /api/admin/staff                授权 { uid, role, fid }
 *  DELETE /api/admin/staff/:id            撤销
 *  PUT    /api/admin/staff/:id/status     启停 { status: 0|1 }
 * 角色：super（fid=0，超级版主）| moderator（版主，fid>0）| ops（运营，fid=0 或指定版块）。
 * gid=1 超管天然全站，不入库。
 * 安全：绝不能只凭 adminScope.all 放行——全站 ops（fid=0）同样 all=true，
 * 若可进本接口即可给自己授 super 形成持久化提权。故只认 isGidAdmin。
 */
import { Hono, type Context } from 'hono';
import { Code } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import { adminUidOf, intParam, readJsonObject, type ReadEnv } from '../shared';

type Ctx = Context<ReadEnv>;
const now = () => Math.floor(Date.now() / 1000);
const ROLES = ['super', 'moderator', 'ops'] as const;

function requireAll(c: Ctx): void {
  // 仅 gid=1 真超管可管理角色：阻断全站 ops 自我提权为 super
  const scope = c.get('adminScope');
  if (!scope?.isGidAdmin) throw new AppError(Code.NO_PERMISSION, c.get('t')('guard.denied'), {}, 403);
}

async function list(c: Ctx): Promise<Response> {
  requireAll(c);
  const rows = await c.get('db')
    .prepare<Record<string, unknown>>(`SELECT s.id,s.uid,s.role,s.fid,s.status,s.operator_uid,s.create_date,u.username
      FROM bbs_staff_role s LEFT JOIN bbs_user u ON u.uid = s.uid ORDER BY s.id DESC LIMIT 200`)
    .all();
  return ok(c, 'ok', { data: { list: rows.results } });
}

async function grant(c: Ctx): Promise<Response> {
  requireAll(c);
  const t = c.get('t');
  const b = await readJsonObject(c);
  /* uid 必须本身就是正整数：此前 Math.max(1, ...) 把空值抬成 1，
     令 uid<=0 校验形同虚设（空 UID 会授给 uid=1），这里直接拒绝非正整数。 */
  const uid = Number(b.uid);
  const role = String(b.role ?? '');
  const fid = Math.max(0, Number(b.fid) || 0);
  if (!Number.isInteger(uid) || uid <= 0 || !(ROLES as readonly string[]).includes(role)) {
    throw new AppError(Code.VALIDATION_ERROR, t('common.paramError'));
  }
  if (role === 'super' && fid !== 0) throw new AppError(Code.VALIDATION_ERROR, t('common.paramError'));
  const db = c.get('db');
  const user = await db.prepare<{ uid: number }>('SELECT uid FROM bbs_user WHERE uid = ?').bind(uid).first<{ uid: number }>();
  if (!user) throw new AppError(Code.NOT_FOUND, t('common.userNotFound'));
  if (fid > 0) {
    const forum = await db.prepare<{ fid: number }>('SELECT fid FROM bbs_forum WHERE fid = ?').bind(fid).first<{ fid: number }>();
    if (!forum) throw new AppError(Code.NOT_FOUND, t('common.forumNotFound'));
  }
  /* INSERT OR IGNORE 的 changes=0 表示同 uid+role+fid 已授权：
     原来无论是否真插入都回「保存成功」，重复授权被静默吞掉；这里显式回传 created/duplicate。 */
  const res = await db
    .prepare('INSERT OR IGNORE INTO bbs_staff_role (uid,role,fid,status,operator_uid,create_date) VALUES (?,?,?,1,?,?)')
    .bind(uid, role, fid, await adminUidOf(c), now())
    .run();
  const created = Number(res.meta?.changes ?? 0) > 0;
  return ok(c, created ? t('common.saved') : t('admin.adjustSkipped'), {
    data: { ok: true, created, duplicate: !created },
  });
}

async function revoke(c: Ctx): Promise<Response> {
  requireAll(c);
  await c.get('db').prepare('DELETE FROM bbs_staff_role WHERE id = ?').bind(intParam(c.req.param('id'))).run();
  return ok(c, c.get('t')('common.deleted'), { data: { ok: true } });
}

async function toggle(c: Ctx): Promise<Response> {
  requireAll(c);
  const b = await readJsonObject(c);
  const status = Number(b.status) === 1 ? 1 : 0;
  await c.get('db').prepare('UPDATE bbs_staff_role SET status = ? WHERE id = ?').bind(status, intParam(c.req.param('id'))).run();
  return ok(c, c.get('t')('common.updated'), { data: { ok: true } });
}

export function staffRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.get('/api/admin/staff', list);
  app.post('/api/admin/staff', grant);
  app.delete('/api/admin/staff/:id', revoke);
  app.put('/api/admin/staff/:id/status', toggle);
  return app;
}
