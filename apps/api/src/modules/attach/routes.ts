/**
 * R2 附件全流程（T2-8，§9）：
 *  POST   /api/attachments                  上传（base64 `data` 或 multipart `file`，≤20M、白名单、名单外改名 `_ext`）→ R2 tmp/ + attach(status=0)，返回 aid 数组
 *  DELETE /api/attachments/:aid             临时件按 uid+status=0 校验；正式件本人或版主 allowdelete
 *  GET    /api/attachments/:aid/preview     内联预览（pending 仅本人；入库附件免扣但付费附件/付费主题附件需购买）
 *  GET    /api/attachments/:aid/download    allowdown 校验 + downloads+1 + 原名 disposition
 *  GET    /files/*                          Worker 流式代理 R2（仅 avatar/、forum/、site/，tmp/、attach/ 与穿越拒绝），强缓存
 *                                           —— attach/ 刻意不放行：正式附件 R2 key 匿名直取会绕过付费/权限校验（走 /api 端点）
 * 关联 associateAttachments()：发帖/回帖/编辑带 attachAids[] → tmp→attach/YYYYmm/ 移动 + status=1 + images/files 计数（§9.3 无 message 串替换，预览链接按 aid 恒定）。
 * 待关联态用真状态列 attach.status（§9.3），GC 归 T3-8。
 */
import { Hono, type Context } from 'hono';
import { Code, perksOf } from '@freeidx/shared';
import { AppError, ok } from '../../middleware/envelope';
import type { D1b, Stmt } from '../../core/db';
import type { Cache } from '../../core/cache';
import { loadForumlist, loadGrouplist, loadViewer, makeAccessCtx, loadSetting, reqIp } from '../../core/loaders';
import { ipToLong } from '../../core/auth/session';
import { writeRateAllow } from '../../core/rate-limit';
import { forumAccessMod, forumAccessUser } from '../../core/access';
import { chargePoints, creditDeltaStmts, loadCreditsRules, upgradeGroupByCredits } from '../../core/points';
import { getExtensions } from '../../core/extensions';
import { decodeBase64, intParam, type ReadEnv } from '../shared';
import type { ApiT } from '../../core/i18n';
import {
  ATTACH_MAX_BYTES,
  ATTACH_THUMB_MAX_BYTES,
  ATTACH_WIDE_MAX_BYTES,
  DEFAULT_USER_QUOTA_BYTES,
  attachKey,
  attachObjectKeys,
  fileExt,
  filesBucket,
  imageExtMatches,
  isHotlinkBlocked,
  isWebp,
  looksLikeHtml,
  mimeFor,
  sniffImageExt,
  storageExt,
  thumbKey,
  wideKey,
  tmpKey,
  ymDir,
  attachType,
} from './core';

type Ctx = Context<ReadEnv>;
const now = () => Math.floor(Date.now() / 1000);

/** RFC 5987 双栈文件名（ASCII 回退 + UTF-8 精确） */
function disposition(type: 'inline' | 'attachment', name: string): string {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `${type}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** 上传闸门：登录 + allowattach（gid=1 恒允许） */
async function requireUpload(core: { db: D1b; cache: Cache }, c: Ctx) {
  const t = c.get('t');
  const v = await loadViewer(core.cache, core.db, c);
  if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
  const grouplist = await loadGrouplist(core.cache, core.db);
  const group = grouplist[v.gid];
  if (!group?.allowattach && v.gid !== 1) throw new AppError(Code.NO_PERMISSION, t('attach.uploadDenied'));
  return v;
}

interface ReadAttach {
  aid: number;
  uid: number;
  tid: number;
  filename: string;
  orgfilename: string;
  filesize: number;
  isimage: number;
  status: number;
  credits: number;
}

async function readAttach(db: D1b, aid: number, t: ApiT): Promise<ReadAttach> {
  const a = await db
    .prepare<ReadAttach>(
      'SELECT aid,uid,tid,filename,orgfilename,filesize,isimage,status,credits FROM bbs_attach WHERE aid = ?',
    )
    .bind(aid)
    .first<ReadAttach>();
  if (!a) throw new AppError(Code.NOT_FOUND, t('common.attachNotFound'));
  return a;
}

/** POST /api/attachments */
async function createAttachment(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const core = { db: c.get('db'), cache: c.get('cache') };
  const v = await requireUpload(core, c);
  // D2 上传频控：uid + IP 双闸，复用发帖频控的原子 D1 计数（管理员仍有独立额度，避免误伤运维）
  if (!(await writeRateAllow(core.db, 'attach', v.uid, ipToLong(reqIp(c))))) {
    throw new AppError(Code.RATE_LIMITED, t('write.tooFast'));
  }

  let name = '';
  let bytes: Uint8Array | null = null;
  /** 列表缩略图（可选，客户端 canvas 生成）：缺失/非法一律忽略，绝不阻断上传 */
  let thumbBytes: Uint8Array | null = null;
  /** B1 中等尺寸 800px（可选，客户端 canvas 生成）：正文 srcset 用，缺失回退原图/缩略图 */
  let wideBytes: Uint8Array | null = null;
  let isimage = 0;
  let width = 0;
  let height = 0;
  let creditsPrice = 0;

  const ct = c.req.header('content-type') ?? '';
  if (ct.includes('multipart/form-data')) {
    const fd = await c.req.formData();
    const file = fd.get('file') as (Blob & { name?: string }) | null;
    if (file && typeof file.arrayBuffer === 'function') {
      name = String(fd.get('name') ?? file.name ?? '');
      bytes = new Uint8Array(await file.arrayBuffer());
    }
    const thumb = fd.get('thumb') as unknown as { arrayBuffer?: () => Promise<ArrayBuffer> } | null;
    if (thumb && typeof thumb.arrayBuffer === 'function') {
      thumbBytes = new Uint8Array(await thumb.arrayBuffer());
    }
    const wide = fd.get('wide') as unknown as { arrayBuffer?: () => Promise<ArrayBuffer> } | null;
    if (wide && typeof wide.arrayBuffer === 'function') {
      wideBytes = new Uint8Array(await wide.arrayBuffer());
    }
    isimage = Number(fd.get('is_image') ?? 0);
    width = Number(fd.get('width') ?? 0);
    height = Number(fd.get('height') ?? 0);
    creditsPrice = Math.max(0, Math.floor(Number(fd.get('credits') ?? 0)) || 0);
  } else {
    let b: Record<string, unknown>;
    try {
      b = await c.req.json<Record<string, unknown>>();
    } catch {
      throw new AppError(Code.VALIDATION_ERROR, t('common.bodyJsonOrMultipart'));
    }
    name = String(b.name ?? '');
    const data = String(b.data ?? '');
    bytes = data ? decodeBase64(data, t) : null;
    isimage = Number(b.is_image ?? 0);
    width = Number(b.width ?? 0);
    height = Number(b.height ?? 0);
    creditsPrice = Math.max(0, Math.floor(Number(b.credits ?? 0)) || 0);
  }

  if (!name) throw new AppError(Code.VALIDATION_ERROR, t('attach.nameRequired'));
  if (!bytes || bytes.length === 0) throw new AppError(Code.VALIDATION_ERROR, t('common.fileContentEmpty'));
  /* A1 等级权益：按经验等级放宽单附件上限（纯函数分档，服务端硬上限 20MB 不再突破）。
   * credits 查询失败/无行按 LV1 兜底，绝不因权益计算阻断上传。 */
  let attachMax = Math.min(ATTACH_MAX_BYTES, perksOf(0).attachMaxBytes);
  try {
    const row = await core.db.prepare<{ credits: number }>('SELECT credits FROM bbs_user WHERE uid = ?').bind(v.uid).first<{ credits: number }>();
    attachMax = Math.min(ATTACH_MAX_BYTES, perksOf(row?.credits).attachMaxBytes);
  } catch {
    /* 兜底已设为 LV1，查询异常不阻断上传 */
  }
  if (bytes.length > attachMax) {
    throw new AppError(Code.FORM_FILE_TOO_LARGE, t('attach.tooLarge'), { size: bytes.length });
  }

  const ext = fileExt(name, 7);
  // A1 魔数校验：图片扩展/标记必须内容确为同类型图片；任何 HTML 特征一律拒收。
  // 名单外扩展（stored 会加 `_` 前缀）本就不按图片呈现，只挡 HTML 伪装。
  const imageExts = new Set(['gif', 'jpg', 'jpeg', 'png', 'bmp', 'webp']);
  if (looksLikeHtml(bytes)) {
    throw new AppError(Code.FORM_FILE_TYPE_NOT_ALLOWED, t('attach.badContent'));
  }
  if (imageExts.has(ext) || Number(isimage) > 0) {
    if (imageExts.has(ext)) {
      const real = sniffImageExt(bytes);
      if (!real || !imageExtMatches(ext, real)) {
        throw new AppError(Code.FORM_FILE_TYPE_NOT_ALLOWED, t('attach.magicMismatch'));
      }
    } else if (!sniffImageExt(bytes)) {
      // 客户端标 is_image 但内容是别的：按不诚实内容拒收，避免预览误按图片 MIME 回显
      throw new AppError(Code.FORM_FILE_TYPE_NOT_ALLOWED, t('attach.magicMismatch'));
    }
  }
  const filetype = attachType(ext);
  const stored = storageExt(ext); // 名单外前缀 `_` 防执行

  /* D2 单用户存储配额（B5 TOCTOU 修复）：
   * 管理员（gid=1）免配额；站长可在 kv `upload_quota_bytes` 覆盖（0/负数=不限）。
   * 不再「先 SUM 判定再写 R2」——那两拍之间并发上传会一起通过判定并突破硬配额、留下孤儿对象。
   * 改为一条带 SQL 守卫的原子占位 INSERT：SUM 在语句内、插入前求值，超限直接 RETURNING 空集，
   * 此时绝不写 R2。占位行 status=3（上传中）同样计入 SUM（含所有 status），与 B1 的 status=2
   * （关联中）语义独立；上传成功转 status=0（待关联），失败删占位行。 */
  const key = tmpKey(v.uid, stored);
  const created = now();
  let quota = 0;
  if (v.gid !== 1) {
    const quotaRow = await core.db
      .prepare<{ v: string }>('SELECT v FROM bbs_kv WHERE k = ?')
      .bind('upload_quota_bytes')
      .first<{ v: string }>();
    const configured = Number(quotaRow?.v);
    quota = Number.isFinite(configured) && configured > 0 ? configured : DEFAULT_USER_QUOTA_BYTES;
  }
  const guarded = v.gid !== 1;
  const reserve = await core.db
    .prepare<{ aid: number }>(
      `INSERT INTO bbs_attach (tid,pid,uid,filesize,width,height,filename,orgfilename,filetype,create_date,downloads,isimage,status,credits)
       SELECT 0,0,?,?,?,?,?,?,?,?,0,?,3,?${guarded ? ' WHERE (SELECT COALESCE(SUM(filesize),0) FROM bbs_attach WHERE uid = ?) + ? <= ?' : ''} RETURNING aid`,
    )
    .bind(
      v.uid, bytes.length, width, height, key, name, filetype, created, isimage, creditsPrice,
      ...(guarded ? [v.uid, bytes.length, quota] : []),
    )
    .first<{ aid: number }>();
  const aid = Number(reserve?.aid ?? 0);
  if (!aid) {
    // 只有非管理员的配额守卫会返回空；管理组恒能插入，不该走到这里。
    if (guarded) throw new AppError(Code.FORM_FILE_TOO_LARGE, t('attach.quotaExceeded'));
    throw new AppError(Code.SYSTEM_ERROR, t('attach.writeFailed'));
  }

  // 暂存桶内容统一按二进制写（预览/下载侧决定呈现），避免 tmp 对象被内容嗅探执行。
  // R2 写失败：删占位行释放配额，绝不留占额孤儿。
  try {
    await filesBucket(c.env).put(key, bytes, { httpMetadata: { contentType: 'application/octet-stream' } });
  } catch (e) {
    await core.db
      .prepare('DELETE FROM bbs_attach WHERE aid = ? AND status = 3')
      .bind(aid)
      .run()
      .catch(() => undefined);
    throw e;
  }
  // 转正：仅本占位行（status=3）生效；守卫同时防止并发把同一行重复转正。
  await core.db.prepare('UPDATE bbs_attach SET status = 0 WHERE aid = ? AND status = 3').bind(aid).run();

  /* 缩略图落盘（仅图片）：体积/魔数任一不符就丢弃——它是纯优化，失败了预览自动回退原图。
     key 用 aid 而非派生自 filename，故无需在 associateAttachments 里跟着移动。 */
  if (thumbBytes && isimage > 0 && thumbBytes.length <= ATTACH_THUMB_MAX_BYTES && isWebp(thumbBytes)) {
    try {
      await filesBucket(c.env).put(thumbKey(aid), thumbBytes, { httpMetadata: { contentType: 'image/webp' } });
    } catch {
      /* 忽略：无缩略图时前置回退原图 */
    }
  }
  /* B1 中尺寸落盘（仅图片）：魔数/体积任一不符就丢弃，纯优化不阻断上传。 */
  if (wideBytes && isimage > 0 && wideBytes.length <= ATTACH_WIDE_MAX_BYTES && isWebp(wideBytes)) {
    try {
      await filesBucket(c.env).put(wideKey(aid), wideBytes, { httpMetadata: { contentType: 'image/webp' } });
    } catch {
      /* 忽略：无中尺寸时 srcset 回退 */
    }
  }

  return ok(c, t('attach.uploadDone'), {
    data: {
      aid,
      url: `/api/attachments/${aid}/preview`,
      orgfilename: name,
      filetype,
      filesize: bytes.length,
      width,
      height,
      isimage,
      downloads: 0,
      status: 0,
      credits: creditsPrice,
    },
  });
}

/** DELETE /api/attachments/:aid */
async function deleteAttachment(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const core = { db: c.get('db'), cache: c.get('cache') };
  const v = await loadViewer(core.cache, core.db, c);
  if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('common.pleaseLogin'));
  const aid = intParam(c.req.param('aid'));
  const a = await readAttach(core.db, aid, t);

  if (Number(a.status) === 0) {
    // 临时待关联：仅上传者本人
    if (Number(a.uid) !== v.uid) throw new AppError(Code.NO_PERMISSION, t('common.permDenied'));
  } else {
    const th = await core.db
      .prepare<{ fid: number }>('SELECT fid FROM bbs_thread WHERE tid = ?')
      .bind(Number(a.tid))
      .first<{ fid: number }>();
    if (!th) throw new AppError(Code.NOT_FOUND, t('common.threadNotFound'));
    const [forumlist, grouplist] = await Promise.all([loadForumlist(core.cache, core.db), loadGrouplist(core.cache, core.db)]);
    const ctx = makeAccessCtx(v, forumlist, grouplist);
    if (Number(a.uid) !== v.uid && !forumAccessMod(ctx, Number(th.fid), 'allowdelete')) {
      throw new AppError(Code.NO_PERMISSION, t('common.permDenied'));
    }
  }

  /* C1：先删存储、后删库行。修复前是反的——R2 失败后 D1 行已消失，对象还在且
   * 没有任何行能触发清理，直链仍可下载、删除未生效且无法补偿。现在 R2 删除失败
   * 直接抛错、D1 行保留，用户重试即可（R2 删除幂等）；D1 失败则对象已删、行还在，
   * 重试同样自愈。两个方向都不再产生「删不掉的孤儿对象」。 */
  // 原件 + 缩略图一次批删（R2 批量删除按 1 个子请求计）；缩略图缺失不算失败
  await filesBucket(c.env).delete(attachObjectKeys(aid, a.filename));
  await core.db.batch([
    core.db.prepare('DELETE FROM bbs_attach WHERE aid = ?').bind(aid) as unknown as Stmt,
  ]);
  return ok(c, t('common.deleted'), { data: { aid } });
}

/** 桶对象 → Response 字节 */
async function bucketBytes(c: Ctx, key: string): Promise<Uint8Array | null> {
  const obj = await filesBucket(c.env).get(key);
  if (!obj || obj.body == null) return null;
  if (obj.body instanceof Uint8Array) return obj.body;
  return new Uint8Array(await new Response(obj.body as BodyInit).arrayBuffer());
}

/** 附件所属主题的最小上下文（付费主题未购拦截用） */
interface AttachThread {
  fid: number;
  content_buy: number;
  uid: number;
  /** 主题审核状态：非 1（待审/拒绝/回收站）不得被非作者/版主访问 */
  ok: number;
}

/**
 * 附件可见性闸门（预览/下载共用，均不产生扣费）：
 *  allowdown 组位 → 付费主题未购拦截 → 付费附件免扣豁免判定（上传者/管理员/免扣版主/VIP）。
 * 返回 exempt=true 表示付费附件可免扣放行；调用方决定是否实际扣费（预览一律不扣）。
 */
async function attachVisibilityGate(
  core: { db: D1b; cache: Cache },
  c: Ctx,
  a: ReadAttach,
  th: AttachThread,
  t: ApiT,
): Promise<{
  v: Awaited<ReturnType<typeof loadViewer>>;
  ctx: ReturnType<typeof makeAccessCtx>;
  grouplist: Awaited<ReturnType<typeof loadGrouplist>>;
  exempt: boolean;
  /** 游客视角是否同样可见：false 时响应必须 private，否则登录用户先访问的副本会外溢给游客 */
  guestReadable: boolean;
}> {
  const v = await loadViewer(core.cache, core.db, c);
  const [forumlist, grouplist] = await Promise.all([loadForumlist(core.cache, core.db), loadGrouplist(core.cache, core.db)]);
  const ctx = makeAccessCtx(v, forumlist, grouplist);
  /* 游客视角复核（缓存安全）：当前 viewer 能看 ≠ 游客能看。冻结版块 allowread / allowdown
     与 accesson 矩阵后，只有「游客也能读且能下」的附件才允许调用方打 public —— 否则
     组内用户先访问的响应会被 CDN / 边缘缓存按 URL 存下来，游客随后直接命中。 */
  const guestCtx = makeAccessCtx({ uid: 0, gid: 0 }, forumlist, grouplist);
  const guestReadable =
    forumAccessUser(guestCtx, Number(th.fid), 'allowread') &&
    forumAccessUser(guestCtx, Number(th.fid), 'allowdown');
  // 版块可见性 + 主题审核态：免费附件同样不能绕过（按 aid 遍历即可读到私密版块/待审主题的附件）
  if (!forumAccessUser(ctx, Number(th.fid), 'allowread') || !forumAccessUser(ctx, Number(th.fid), 'allowdown')) {
    throw new AppError(Code.NO_PERMISSION, t('attach.downloadDenied'));
  }
  if (Number(th.ok) !== 1 && v.uid !== Number(th.uid) && v.gid !== 1 && !forumAccessMod(ctx, Number(th.fid), 'allowdelete')) {
    throw new AppError(Code.NO_PERMISSION, t('attach.downloadDenied'));
  }

  // 付费主题未购拦截：主题 content_buy>0 且访问者非主题作者、未购（paylist type=1）→ 拒绝。
  if (Number(th.content_buy ?? 0) > 0 && v.uid !== Number(th.uid)) {
    const paid =
      v.uid > 0
        ? await core.db
            .prepare<{ plid: number }>('SELECT plid FROM bbs_paylist WHERE tid = ? AND uid = ? AND type = 1')
            .bind(Number(a.tid), v.uid)
            .first<{ plid: number }>()
        : null;
    if (!paid) throw new AppError(Code.NO_PERMISSION, t('attach.buyRequired'));
  }

  // 付费附件（T5-2，§15.1）：上传者/管理员/（可配）版主/VIP 免扣；其余需付积分（下载侧负责扣费，预览侧拒绝）。
  const price = Number(a.credits ?? 0);
  if (price <= 0) return { v, ctx, grouplist, exempt: true, guestReadable };
  const isUploader = v.uid > 0 && v.uid === Number(a.uid);
  if (isUploader || v.gid === 1) return { v, ctx, grouplist, exempt: true, guestReadable };
  if (v.uid <= 0) throw new AppError(Code.NOT_LOGIN, t('attach.loginForDownload'));
  const setting = await loadSetting(core.cache, core.db);
  const freeForMod = Number(setting.attachFreeForMod ?? 1) > 0 && forumAccessMod(ctx, Number(th.fid), 'allowdelete');
  let freeForVip = false;
  if (Number(setting.attachFreeForVip ?? 1) > 0) {
    const vip = await core.db
      .prepare<{ vip_expire_at: number }>('SELECT vip_expire_at FROM bbs_user WHERE uid = ?')
      .bind(v.uid)
      .first<{ vip_expire_at: number }>();
    freeForVip = Number(vip?.vip_expire_at ?? 0) > now();
  }
  return { v, ctx, grouplist, exempt: freeForMod || freeForVip, guestReadable };
}

/** 付费附件「已付费下载过」判定：与扣费幂等键同源（bbs_point_log.biz_key = `attach:{aid}:{uid}`） */
async function hasPaidAttach(core: { db: D1b }, uid: number, aid: number): Promise<boolean> {
  if (uid <= 0) return false;
  const row = await core.db
    .prepare<{ x: number }>('SELECT 1 AS x FROM bbs_point_log WHERE uid = ? AND biz_key = ?')
    .bind(uid, `attach:${aid}:${uid}`)
    .first<{ x: number }>();
  return Boolean(row);
}

/** GET /api/attachments/:aid/preview */
async function previewAttachment(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const core = { db: c.get('db'), cache: c.get('cache') };
  const aid = intParam(c.req.param('aid'));
  const a = await readAttach(core.db, aid, t);
  let gated = false;
  if (Number(a.status) === 0) {
    // 临时件（未关联）：仅上传者本人
    const v = await loadViewer(core.cache, core.db, c);
    if (Number(a.uid) !== v.uid) throw new AppError(Code.NO_PERMISSION, t('common.permDenied'));
  } else {
    // 正式件：一律先校验所属主题（版块可见性 + 审核态 + 付费主题），
    // 免费附件也不能按 aid 遍历绕过私密版块/待审主题；预览不扣费，付费件未购一律拒绝。
    const th = await core.db
      .prepare<AttachThread>('SELECT fid,content_buy,uid,ok FROM bbs_thread WHERE tid = ?')
      .bind(Number(a.tid))
      .first<AttachThread>();
    if (!th) throw new AppError(Code.NO_PERMISSION, t('attach.downloadDenied'));
    const price = Number(a.credits ?? 0);
    const { v, exempt, guestReadable } = await attachVisibilityGate(core, c, a, th, t);
    if (price > 0 && !exempt && !(await hasPaidAttach(core, v.uid, aid))) {
      throw new AppError(Code.NO_PERMISSION, t('attach.downloadDenied'));
    }
    /* gated = 「不能进公共缓存」。除付费外还必须覆盖两类「登录后才看得到」的情况：
       - 主题非 ok=1：作者/版主/管理员仍可预览，但副本不应被游客命中；
       - 游客视角不可读/不可下：组内可见的私密版块图片同样不能落 CDN / 边缘。 */
    gated = price > 0 || Number(th.content_buy ?? 0) > 0 || Number(th.ok) !== 1 || !guestReadable;
  }
  /* `?t=1` = 列表缩略图：命中返回 400px WebP，缺失自动回退原图（存量附件零影响）。
     权限判定在上方已全部走完——读哪个对象都不改变可见性，故复用同一套闸门。 */
  const thumb = c.req.query('t') === '1' ? await bucketBytes(c, thumbKey(aid)) : null;
  /* B1 `?w=800` = 中尺寸 WebP，缺失回退原图（存量附件零影响）。与缩略图共用权限闸门。 */
  const wide = !thumb && c.req.query('w') === '800' ? await bucketBytes(c, wideKey(aid)) : null;
  const derived = thumb ?? wide;
  const data = derived ?? (await bucketBytes(c, a.filename));
  if (!data) throw new AppError(Code.NOT_FOUND, t('attach.fileNotFound'));
  const ct = derived
    ? 'image/webp'
    : Number(a.isimage) > 0
      ? mimeFor(fileExt(a.filename))
      : 'application/octet-stream';
  return new Response(data, {
    headers: {
      'content-type': ct,
      // 转码后的 WebP，沿用原文件名会让「另存为」得到名不副实的扩展名
      'content-disposition': disposition('inline', derived ? `aid-${aid}.webp` : a.orgfilename || `aid-${aid}`),
      // 受限期件的响应不得进公共缓存（否则未购者可经边缘/浏览器缓存取到）
      'cache-control': Number(a.status) === 1 && !gated ? 'public, max-age=86400' : 'private, no-store',
    },
  });
}

/**
 * 下载是 GET，全局 CSRF 中间件只校验非 GET；而任何附件的下载都有写副作用
 * （down_* 扣分 + downloads+1）。因此跨站守卫必须对所有下载统一执行，
 * 不能只在 attach.credits>0（付费附件）分支里做。
 * sec-fetch-site 存在时按 Fetch Metadata 判定；缺失时用 Origin / Referer 兜底；
 * 三者都没有视为直链/API 客户端放行，不误伤站内正常下载。
 */
function isCrossSiteDownload(c: Ctx): boolean {
  const site = c.req.header('sec-fetch-site');
  if (site) return site !== 'same-origin' && site !== 'none';
  const origin = c.req.header('origin');
  if (origin) return !sameSiteOrigin(origin, c.env.SITE_URL);
  const referer = c.req.header('referer');
  if (referer) return !sameSiteOrigin(referer, c.env.SITE_URL);
  return false;
}

function sameSiteOrigin(value: string, siteUrl: string | undefined): boolean {
  try {
    const from = new URL(value);
    const site = new URL(siteUrl ?? '');
    return from.protocol === site.protocol && from.host === site.host;
  } catch {
    // 无法解析的 Origin/Referer 按跨站处理（fail-closed）
    return false;
  }
}

/** GET /api/attachments/:aid/download */
async function downloadAttachment(c: Ctx): Promise<Response> {
  const t = c.get('t');
  const core = { db: c.get('db'), cache: c.get('cache') };
  const aid = intParam(c.req.param('aid'));
  const a = await readAttach(core.db, aid, t);
  const th = await core.db
    .prepare<AttachThread>('SELECT fid,content_buy,uid,ok FROM bbs_thread WHERE tid = ?')
    .bind(Number(a.tid))
    .first<AttachThread>();
  if (!th) throw new AppError(Code.NOT_FOUND, t('common.threadNotFound'));
  // 可见性闸门（allowdown + 付费主题未购 + 付费附件免扣豁免）与预览共用，保证两端口径一致。
  const { v, grouplist, exempt } = await attachVisibilityGate(core, c, a, th, t);

  // 先取 R2 对象再扣费：对象缺失/读取失败时不得已经扣了积分（否则重试还会再扣一次）。
  const data = await bucketBytes(c, a.filename);
  if (!data) throw new AppError(Code.NOT_FOUND, t('attach.fileNotFound'));

  // A7：先做跨站守卫（对所有有写副作用的下载生效），再进入任何扣费/计数分支。
  if (isCrossSiteDownload(c)) throw new AppError(Code.NO_PERMISSION, t('attach.downloadDenied'));

  // 付费墙（T5-2，§15.1）：attach.credits>0 需先扣积分入账；上传者/管理员/（可配）版主/VIP 免扣，已购用户放行。
  // downloads 计数与放行严格一致：扣减失败（积分不足）→ 拒服、计数不增。
  const price = Number(a.credits ?? 0);
  if (price > 0 && !exempt) {
    const res = await chargePoints(core, {
      uid: v.uid,
      price,
      reason: 'attach_purchase',
      bizKey: `attach:${aid}:${v.uid}`,
      ts: now(),
      incomeTo: Number(a.uid),
    });
    if (res === 'insufficient') {
      throw new AppError(Code.FORM_INSUFFICIENT_CREDITS, t('attach.insufficientForAttach', { price }), { price });
    }
  }

  // 下载扣分：三币种规则全 0 则跳过；
  // 负向规则会把余额扣成负数 → 拒下载（credit_no_enough）；否则同批扣减并重算等级组。
  const rules = await loadCreditsRules(core.cache, core.db);
  const dExp = Number(rules.down_exp ?? 0);
  const dGold = Number(rules.down_gold ?? 0);
  const dRmb = Number(rules.down_rmb ?? 0);
  if (dExp !== 0 || dGold !== 0 || dRmb !== 0) {
    // uid=0（游客）且有非零规则 → 拒绝下载
    if (v.uid <= 0) throw new AppError(Code.NO_PERMISSION, t('attach.groupDownloadDenied'));
    const u = await core.db
      .prepare<{ credits: number; golds: number; rmbs: number }>('SELECT credits,golds,rmbs FROM bbs_user WHERE uid = ?')
      .bind(v.uid)
      .first<{ credits: number; golds: number; rmbs: number }>();
    if (u) {
      if (
        (dExp < 0 && Number(u.credits) + dExp < 0) ||
        (dGold < 0 && Number(u.golds) + dGold < 0) ||
        (dRmb < 0 && Number(u.rmbs) + dRmb < 0)
      ) {
        throw new AppError(Code.FORM_INSUFFICIENT_CREDITS, t('credits.insufficient'));
      }
      const ts = now();
      // 每次下载都扣，流水键加随机尾缀防同秒重复被唯一键吞掉
      const biz = `download:${aid}:${v.uid}:${ts}:${Math.random().toString(36).slice(2, 6)}`;
      const stmts: Stmt[] = [];
      const deltas: [number, number, string][] = [
        [1, dExp, ':exp'],
        [2, dGold, ':gold'],
        [3, dRmb, ':rmb'],
      ];
      for (const [creditType, change, suffix] of deltas) {
        if (change === 0) continue;
        stmts.push(...creditDeltaStmts(core, { uid: v.uid, creditType, change, reason: 'attach_purchase', bizKey: biz + suffix, ts }));
      }
      if (stmts.length) await core.db.batch(stmts);
      const up = await upgradeGroupByCredits(core, v.uid, grouplist);
      if (up) {
        const rt = await getExtensions(core.cache, core.db, undefined, { preloadConfigs: false });
        await rt.bus.emit('user:group-changed', { uid: v.uid, oldGid: up.oldGid, newGid: up.newGid });
      }
    }
  }

  // downloads+1：旁路写，不占响应关键路径
  const p = core.db.prepare('UPDATE bbs_attach SET downloads = downloads + 1 WHERE aid = ?').bind(aid).run();
  let ex: { waitUntil?: (pr: Promise<unknown>) => void } | undefined;
  try {
    ex = (c as unknown as { executionCtx?: { waitUntil?: (pr: Promise<unknown>) => void } }).executionCtx;
  } catch {
    ex = undefined;
  }
  if (ex?.waitUntil) ex.waitUntil(p);
  else await p;

  return new Response(data, {
    headers: {
      'content-type': 'application/octet-stream',
      'content-disposition': disposition('attachment', a.orgfilename || `aid-${aid}`),
      'content-length': String(data.length),
      // 每次下载都要扣分/计数，不能允许浏览器或边缘缓存 24h 复用（否则重复下载不扣分）
      'cache-control': 'private, no-store',
    },
  });
}

/**
 * GET /files/* — avatar/、forum/、site/ 前缀流式直链；tmp/、attach/ 与路径穿越拒绝。
 * attach/ 属受限资源：正式附件 key 匿名直取会绕过 allowdown/付费主题/付费附件校验，
 * 必须走 /api/attachments/:aid/{preview,download}，故不作为公共前缀放行。
 */
async function filesProxy(c: Ctx): Promise<Response> {
  // B2 防盗链：跨站 Referer 直接拒（无 Referer 的直访/爬虫放行）。
  // edge 缓存层也做同一判定，避免缓存命中绕过本检查。
  if (isHotlinkBlocked(c.req.url, c.req.header('referer'), c.env.SITE_URL)) {
    return c.text('Forbidden', 403, { 'content-type': 'text/plain; charset=utf-8' });
  }
  const rel = c.req.path.replace(/^\/files\//, '');
  if (!rel || rel.includes('..') || !/^(avatar|forum|site)\//.test(rel)) {
    return c.text('Not Found', 404, { 'content-type': 'text/plain; charset=utf-8' });
  }
  const obj = await filesBucket(c.env).get(rel);
  if (!obj || obj.body == null) return c.text('Not Found', 404, { 'content-type': 'text/plain; charset=utf-8' });
  const ct = obj.httpMetadata?.contentType ?? mimeFor(fileExt(rel));
  // 头像长缓存；其余二进制短缓存（同名不可变由 R2 key 随机段保证；
  // forum/ 图标 key 固定会被覆盖重传，immutable 仅对带 ?v= 版本号的 icon_url 安全，直链统一按日失效）
  const immutable = /^avatar\//.test(rel) && (ct.startsWith('image/') || ct === 'application/octet-stream');
  return new Response(obj.body as BodyInit, {
    headers: {
      'content-type': ct,
      'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'public, max-age=86400',
    },
  });
}

interface AssocArgs {
  db: D1b;
  env: Ctx['env'];
  uid: number;
  tid: number;
  pid: number;
  isfirst: boolean;
  aids: number[];
}

/**
 * 关联待上传附件到帖子（§9.3 无 message 串替换）：
 * 仅处理【本 uid + status=0 + 命中 aid】的行；tmp→attach/YYYYmm 移动、status=1、images/files 计数回写（首帖并回写 thread）。
 * R2 I/O 不计 CPU；无匹配则整体跳过（零额外查询）。
 *
 * B1 并发防重：先用一条原子 UPDATE 把命中的 status=0 行抢到「关联中」中间态 status=2，
 * 并以 (tid,pid) 作为本次关联的独占标记；仅对本次抢到的行做 R2 移动与计数累加。
 * 并发的第二次关联抢不到行（changes=0 / 回读为空）直接返回——不会重复 put、计数翻倍或串帖。
 * status=2 刻意避开 cron 只回收 status=0 的 GC，也不被 maintenance 当正式附件；
 * 异常路径显式把占位态归还 status=0 并把已移动对象搬回 tmp（计数不推进）。
 */
export async function associateAttachments(a: AssocArgs): Promise<void> {
  const aids = a.aids.filter((x) => Number.isFinite(x) && x > 0);
  if (!aids.length) return;
  const placeholders = aids.map(() => '?').join(',');

  // 原子占位：WHERE status=0 保证同一行只能被一个关联请求抢到；tid/pid 写真作为本次独占标记。
  const claim = await a.db
    .prepare(`UPDATE bbs_attach SET status = 2, tid = ?, pid = ? WHERE uid = ? AND status = 0 AND aid IN (${placeholders})`)
    .bind(a.tid, a.pid, a.uid, ...aids)
    .run();
  const claimChanges = Number((claim as { meta?: { changes?: number } } | undefined)?.meta?.changes ?? -1);
  // changes=0 明确表示没抢到（驱动提供了计数）；-1 表示驱动未给计数（测试替身）→ 以回读占位行判定。
  if (claimChanges === 0) return;

  const rows = await a.db
    .prepare<{ aid: number; filename: string; isimage: number }>(
      `SELECT aid,filename,isimage FROM bbs_attach WHERE uid = ? AND status = 2 AND tid = ? AND pid = ? AND aid IN (${placeholders})`,
    )
    .bind(a.uid, a.tid, a.pid, ...aids)
    .all();

  // 占位行归还 GC（status=0 + 清 tid/pid），供「回读为空」与「异常回滚」共用。
  // 带 tid/pid 守卫：同 uid 并发关联不同帖子时，绝不误放其他请求占住的行。
  const release = (ids: number[]): Stmt | null => {
    if (!ids.length) return null;
    const ph = ids.map(() => '?').join(',');
    return a.db
      .prepare(`UPDATE bbs_attach SET status = 0, tid = 0, pid = 0 WHERE uid = ? AND status = 2 AND tid = ? AND pid = ? AND aid IN (${ph})`)
      .bind(a.uid, a.tid, a.pid, ...ids) as unknown as Stmt;
  };
  if (!rows.results.length) {
    const s = release(aids);
    if (s) await a.db.batch([s]);
    return;
  }

  const bucket = filesBucket(a.env);
  const ym = ymDir(now());
  const moved: { aid: number; oldKey: string; newKey: string; body: ArrayBufferView; isimage: number }[] = [];
  const missing: number[] = [];
  /* C2 双写对账：R2 与 D1 无法跨系统事务，故任何时刻至少有一个 key 可达。
   * 阶段①只 put 新 key（旧 key 保留），阶段② D1 批量转正，阶段③提交成功后才删旧 key。
   * 任一阶段失败时旧 key 都在，重试即可自愈，绝不再出现「库里是新 key、对象却被删」的永久 404。 */
  try {
    for (const r of rows.results) {
      const oldKey = String(r.filename);
      const stored = fileExt(oldKey); // 含 `_ext` 名单外形态一并保留
      const newKey = attachKey(ym, stored);
      const obj = await bucket.get(oldKey);
      if (!obj || obj.body == null) {
        // R2 对象缺失（GC 提前回收/写入延迟/抖动）：归还 status=0 交由 GC 处理，
        // 绝不写成 status=1 永久 404，也不计 images/files。
        missing.push(Number(r.aid));
        continue;
      }
      const body = obj.body as ArrayBufferView;
      await bucket.put(newKey, body, { httpMetadata: { contentType: 'application/octet-stream' } });
      // 刻意不删 oldKey：D1 尚未提交，此刻删旧 key 会制造不可恢复的 404
      moved.push({ aid: Number(r.aid), oldKey, newKey, body, isimage: Number(r.isimage) });
    }
  } catch (e) {
    // R2 中途失败：清掉已 put 的新对象（best-effort），占位态归还 GC。旧 key 从未删，无需搬回。
    await Promise.all(moved.map((m) => bucket.delete(m.newKey).catch(() => undefined)));
    // 只归还本次真正读到的占位行，避免影响同 uid 并发的其他关联请求
    const s = release(rows.results.map((r) => Number(r.aid)));
    if (s) await a.db.batch([s]).catch(() => undefined);
    throw e;
  }

  const stmts: Stmt[] = [];
  for (const m of moved) {
    // 转正带占位态守卫：仅本次抢到且仍为 status=2 的行才落正式态，避免并发删除/覆盖。
    stmts.push(
      a.db
        .prepare('UPDATE bbs_attach SET filename = ?, status = 1 WHERE aid = ? AND uid = ? AND status = 2 AND tid = ? AND pid = ?')
        .bind(m.newKey, m.aid, a.uid, a.tid, a.pid) as unknown as Stmt,
    );
  }
  const missingStmt = release(missing);
  if (missingStmt) stmts.push(missingStmt);
  // 计数用「累加本批」而非「覆盖」：本批仅取本次成功转正的行，每个 aid 一生只被计一次，
  // 编辑帖时保留历史已关联件计数（不做按 pid 全量重算）。
  let images = 0;
  let files = 0;
  for (const m of moved) {
    if (m.isimage > 0) images++;
    else files++;
  }
  stmts.push(a.db.prepare('UPDATE bbs_post SET images = images + ?, files = files + ? WHERE pid = ?').bind(images, files, a.pid) as unknown as Stmt);
  if (a.isfirst) {
    stmts.push(a.db.prepare('UPDATE bbs_thread SET images = images + ?, files = files + ? WHERE tid = ?').bind(images, files, a.tid) as unknown as Stmt);
  }
  let results: D1Result[];
  try {
    results = await a.db.batch(stmts);
  } catch (e) {
    // D1 提交失败：新对象已 put 但库里仍是 status=2（无 key 指向它）。清掉新对象归还占位，
    // 旧 key 始终没删 → 重试重新走完整流程即可，不留 404。
    await Promise.all(moved.map((m) => bucket.delete(m.newKey).catch(() => undefined)));
    const s = release(rows.results.map((r) => Number(r.aid)));
    if (s) await a.db.batch([s]).catch(() => undefined);
    throw e;
  }
  // 计数严格对齐「实际成功行数」：极少数情况下转正 UPDATE 因并发删除 changes=0，
  // 本批已按 moved 预加的计数要冲回，避免虚高。驱动未给 changes 时按成功处理（?? 1）。
  let backImages = 0;
  let backFiles = 0;
  for (let i = 0; i < moved.length; i++) {
    if (Number((results[i] as { meta?: { changes?: number } } | undefined)?.meta?.changes ?? 1) === 0) {
      if (moved[i]!.isimage > 0) backImages++;
      else backFiles++;
    }
  }
  if (backImages || backFiles) {
    const fix: Stmt[] = [
      a.db.prepare('UPDATE bbs_post SET images = images - ?, files = files - ? WHERE pid = ?').bind(backImages, backFiles, a.pid) as unknown as Stmt,
    ];
    if (a.isfirst) {
      fix.push(a.db.prepare('UPDATE bbs_thread SET images = images - ?, files = files - ? WHERE tid = ?').bind(backImages, backFiles, a.tid) as unknown as Stmt);
    }
    await a.db.batch(fix);
  }
  /* 阶段③：D1 已提交（库里 filename 指向新 key），此刻才可删旧 key。
   * 删除失败只留下 tmp 孤儿对象（GC 会回收 tmp/ 下的残留），不影响用户可见附件；
   * 这正是与修复前的关键差别——失败方向从「用户 404」变成「可后台回收的存储残留」。 */
  await Promise.all(moved.map((m) => bucket.delete(m.oldKey).catch(() => undefined)));
}

export function attachRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();
  app.post('/api/attachments', createAttachment);
  app.delete('/api/attachments/:aid', deleteAttachment);
  app.get('/api/attachments/:aid/preview', previewAttachment);
  app.get('/api/attachments/:aid/download', downloadAttachment);
  app.get('/files/*', filesProxy);
  return app;
}
