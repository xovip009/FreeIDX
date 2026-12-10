/**
 * 附件核心纯函数（T2-8，§9）：白名单/分类/扩展名/R2 key/时间戳目录。
 * 上传白名单（'all' 白名单 + 分类）与名单外前缀 `_` 防执行策略。
 * CPU 归零原则：全部无 I/O，路由层只做编排。
 */
import type { Env } from '../../types/env';

/** 上传上限 20480000（≈20M） */
export const ATTACH_MAX_BYTES = 20_480_000;

/** D2 单用户存储配额（默认 512MB）；站长可在 kv `upload_quota_bytes` 覆盖。0/负数 = 不限制。 */
export const DEFAULT_USER_QUOTA_BYTES = 512 * 1024 * 1024;

/** 上传扩展名白名单 */
const ATTACH_WHITELIST = [
  'av', 'wmv', 'wav', 'wma', 'avi', 'rm', 'rmvb', 'mp4', 'mp3', 'exe', 'bin', 'swf', 'fla', 'as',
  'gif', 'jpg', 'jpeg', 'png', 'bmp', 'webp', 'doc', 'xls', 'ppt', 'docx', 'xlsx', 'pptx', 'pdf',
  'c', 'cpp', 'cc', 'txt', 'tar', 'zip', 'gz', 'rar', '7z', 'bz', 'chm', 'bt', 'torrent',
  'ttf', 'font', 'fon',
];
const WHITELIST_SET = new Set(ATTACH_WHITELIST);

const IMAGE_EXTS = ['gif', 'jpg', 'jpeg', 'png', 'bmp', 'webp'];

/** 附件分类表（attach_type 用），image 集合另用于 MIME */
const ATTACH_CATEGORIES: Record<string, string[]> = {
  video: ['av', 'wmv', 'wav', 'wma', 'avi', 'rm', 'rmvb', 'mp4'],
  music: ['mp3', 'mp4'],
  exe: ['exe', 'bin'],
  flash: ['swf', 'fla', 'as'],
  image: IMAGE_EXTS,
  office: ['doc', 'xls', 'ppt', 'docx', 'xlsx', 'pptx'],
  pdf: ['pdf'],
  text: ['c', 'cpp', 'cc', 'txt'],
  zip: ['tar', 'zip', 'gz', 'rar', '7z', 'bz'],
  book: ['chm'],
  torrent: ['bt', 'torrent'],
  font: ['ttf', 'font', 'fon'],
};

const IMAGE_MIME: Record<string, string> = {
  gif: 'image/gif',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  bmp: 'image/bmp',
  webp: 'image/webp',
};

/** 取扩展名：末段 '.' 后、小写、仅留 a-z0-9、截断 7 */
export function fileExt(name: string, max = 7): string {
  const dot = name.lastIndexOf('.');
  if (dot < 0 || dot === name.length - 1) return '';
  return name
    .slice(dot + 1)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(0, max);
}

/** 是否在白名单（名单外→改名 `_ext` 防执行） */
export const isAllowedExt = (ext: string): boolean => WHITELIST_SET.has(ext);

/** 存储用扩展名：名单内原样，名单外加 `_` 前缀（防执行策略） */
export function storageExt(ext: string): string {
  return isAllowedExt(ext) ? ext : `_${ext}`;
}

/** attach_type 分类 */
export function attachType(ext: string): string {
  for (const [cat, list] of Object.entries(ATTACH_CATEGORIES)) {
    if (list.includes(ext)) return cat;
  }
  return 'other';
}

/** 预览/直链 Content-Type：图片按实际 MIME，其余统一二进制（防内容嗅探执行） */
export function mimeFor(ext: string): string {
  return IMAGE_MIME[ext] ?? 'application/octet-stream';
}

/** 15 位小写字母数字随机串（crypto 随机） */
function randToken(len = 15): string {
  const alphabet = 'abcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = new Uint8Array(len);
  crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < len; i++) out += alphabet[(bytes[i] ?? 0) % alphabet.length];
  return out;
}

/** attach 正式目录规则 attach_dir_save_rule='Ym' → YYYYMM（UTC） */
export function ymDir(tsSec: number): string {
  const d = new Date(tsSec * 1000);
  return `${d.getUTCFullYear()}${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** 上传暂存 R2 key：tmp/{uid}_{rand15}.{ext}（§9 前缀分区） */
export const tmpKey = (uid: number, ext: string): string => `tmp/${uid}_${randToken(15)}.${ext}`;

/** 正式附件 R2 key：attach/{YYYYmm}/{rand}.{ext} */
export const attachKey = (ym: string, ext: string): string => `attach/${ym}/${randToken(20)}.${ext}`;

/* ---------------- 列表缩略图（性能项 C6） ----------------
 * 列表里 <img> 只有 100px 高，却直接引用原图（实测单张 410KB）。缩略图由客户端 canvas
 * 生成后随原件一起上传，服务端只做校验与落盘——Workers 没有图像编解码器，不能在这里生成。
 * 键按 aid 而非从 filename 派生：tmp→attach 关联移动时缩略图不必跟着搬（省 3 个子请求/图），
 * 且撤销上传 / 临时件 GC / 孤儿清理 / 真删四条路径都握有 aid。
 */

/** 缩略图体积上限：400px 长边 WebP 实测 15~35KB，留一倍余量 */
export const ATTACH_THUMB_MAX_BYTES = 65_536;

/** 缩略图 R2 key：attach/thumb/{aid}.webp */
export const thumbKey = (aid: number): string => `attach/thumb/${aid}.webp`;

/** B1 中等尺寸 R2 key：attach/wide/{aid}.webp（800px 长边，正文 srcset 用） */
export const wideKey = (aid: number): string => `attach/wide/${aid}.webp`;
/** 中尺寸体积上限：800px WebP 实测 40~90KB，留余量 */
export const ATTACH_WIDE_MAX_BYTES = 160_000;

/**
 * C1 回填入参校验：只接受 WebP 魔数 + 体积上限；尺寸上限与上传链路同口径。
 * 判据为纯函数，服务端不做图像编码（Workers 无此能力），缩放在浏览器完成。
 */
export function isValidWideWebp(bytes: Uint8Array, size = bytes.length): boolean {
  return size > 0 && size <= ATTACH_WIDE_MAX_BYTES && isWebp(bytes);
}

/** 附件在 R2 上的**全部**对象（原件 + 缩略图 + 中尺寸）——删除/回收路径统一走它，避免漏删派生对象 */
export const attachObjectKeys = (aid: number, filename: string): string[] =>
  filename ? [filename, thumbKey(aid), wideKey(aid)] : [thumbKey(aid), wideKey(aid)];

/** WebP 魔数校验（RIFF....WEBP）：客户端可伪造，落盘前必须验真 */
export function isWebp(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  const tag = (off: number): string => String.fromCharCode(...bytes.subarray(off, off + 4));
  return tag(0) === 'RIFF' && tag(8) === 'WEBP';
}

/* ---------------- 上传内容魔数校验（A1，防伪装扩展名） ----------------
 * 原实现仅按扩展名白名单判定，攻击者可把 HTML/SVG 改名 .jpg 上传：
 * R2 落盘虽统一 octet-stream，但 preview 端点会按扩展名回显 image/jpeg，
 * 老旧浏览器/插件仍可能内容嗅探执行内嵌脚本。这里在写盘前比对内容魔数，
 * 图片扩展必须「内容确为声明的图片类型」；HTML/脚本特征一律拒收。
 */

/** 按魔数识别真实图片扩展名（非图片返回 null）；只认白名单内的图片格式 */
export function sniffImageExt(bytes: Uint8Array): string | null {
  if (bytes.length < 12) return null;
  const at = (...xs: number[]): boolean => xs.every((x, i) => bytes[i] === x);
  if (at(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'png';
  if (at(0xff, 0xd8, 0xff)) return 'jpg';
  // GIF87a / GIF89a：'GIF8' + ('7'|'9') + 'a'
  if (at(0x47, 0x49, 0x46, 0x38) && (bytes[4] === 0x37 || bytes[4] === 0x39) && bytes[5] === 0x61) return 'gif';
  if (at(0x42, 0x4d)) return 'bmp';
  if (isWebp(bytes)) return 'webp';
  return null;
}

/** 图片扩展与真实类型是否兼容（jpg/jpeg 同义） */
export function imageExtMatches(declared: string, real: string): boolean {
  if (declared === real) return true;
  return (declared === 'jpg' || declared === 'jpeg') && (real === 'jpg' || real === 'jpeg');
}

/** 内容是否含 HTML/脚本特征（前 512 字节内，忽略大小写）；白名单无任何 HTML 格式，命中即拒 */
export function looksLikeHtml(bytes: Uint8Array): boolean {
  const head = String.fromCharCode(...bytes.subarray(0, Math.min(512, bytes.length))).toLowerCase();
  return ['<!doctype html', '<html', '<script', '<svg', '<?xml'].some((s) => head.includes(s));
}

/** R2 list 的单页结果（只投影维护页需要的字段：key / 上传时间） */
export interface FilesListPage {
  objects: { key: string; size?: number; uploaded?: Date | string }[];
  truncated?: boolean;
  cursor?: string;
}

/* ---------------- /files/* 防盗链（B2） ----------------
 * 头像/站点图是公共直链，容易被外站 <img> 盗用消耗流量。判定口径：
 *  - 无 Referer（地址栏直访、爬虫、隐私模式、API 客户端）→ 放行，避免误伤正常访问；
 *  - Referer 与请求同源，或在 SITE_URL 配置的站点域名内 → 放行；
 *  - 其余跨站 Referer → 拦截。
 * 纯函数无 I/O，edge 缓存与 filesProxy 共用同一判定，确保「边缘命中」不会绕过防盗链。
 */

/** 从 URL 取主机名（含端口归一：默认 80/443 去掉），非法返回 null */
function hostOf(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    return u.hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * 是否跨站盗链。reqOrigin 为当前请求 origin（c.req.url），referer 为请求头。
 * siteUrl 为站点配置（SITE_URL），其 host 与请求 host 都视为本站。
 */
export function isHotlinkBlocked(reqOrigin: string, referer: string | null | undefined, siteUrl?: string): boolean {
  const refHost = hostOf(referer);
  if (!refHost) return false; // 无 Referer 放行
  let reqHost: string | null = null;
  try {
    reqHost = new URL(reqOrigin).hostname.toLowerCase();
  } catch {
    reqHost = null;
  }
  if (reqHost && refHost === reqHost) return false;
  const siteHost = hostOf(siteUrl);
  if (siteHost && refHost === siteHost) return false;
  return true;
}

/** R2 桶访问的最小面（真实 R2Bucket 结构兼容；测试替身同形） */
interface FilesBucket {
  put: (key: string, value: ArrayBufferView | string, options?: { httpMetadata?: { contentType?: string } }) => Promise<unknown>;
  get: (key: string) => Promise<{ body: ReadableStream | Uint8Array | null; httpMetadata?: { contentType?: string } } | null>;
  /** 单个 key 或批量（R2 单次最多 1000 个 key，见 Workers API reference） */
  delete: (key: string | string[]) => Promise<unknown>;
  /**
   * 分页枚举（后台「R2 存储维护」用）。真实 R2Bucket.list 兼容；
   * 测试替身可省略 —— 维护模块会显式判空并回落「存储不支持枚举」。
   */
  list?: (options: { prefix?: string; cursor?: string; limit?: number }) => Promise<FilesListPage>;
}

export const filesBucket = (env: Env): FilesBucket => env.FILES as unknown as FilesBucket;
