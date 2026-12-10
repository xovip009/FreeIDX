/**
 * 头像客户端裁切/缩放：后端 POST /api/me/avatar 限 40KB base64 前的字节，
 * 故上传前用 canvas 居中裁成正方形、缩放到目标边长，并迭代缩小直到 ≤maxBytes，输出 image/png dataURL。
 */
import { uiT } from './api';

const AVATAR_MAX_BYTES = 40_000;

function loadImage(file: File): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      resolve(img);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error(uiT('image_decode_failed')));
    };
    img.src = url;
  });
}

function dataUrlBytes(dataUrl: string): number {
  const b64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
  return Math.floor((b64.length * 3) / 4);
}

function drawSquare(img: HTMLImageElement, dim: number): string {
  const canvas = document.createElement('canvas');
  canvas.width = dim;
  canvas.height = dim;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error(uiT('canvas_unavailable'));
  const side = Math.min(img.naturalWidth, img.naturalHeight);
  const sx = (img.naturalWidth - side) / 2;
  const sy = (img.naturalHeight - side) / 2;
  ctx.drawImage(img, sx, sy, side, side, 0, 0, dim, dim);
  return canvas.toDataURL('image/png');
}

export async function fileToPngDataUrlResize(file: File, size = 128, maxBytes = AVATAR_MAX_BYTES): Promise<string> {
  const img = await loadImage(file);
  let dim = size;
  let url = drawSquare(img, dim);
  while (dataUrlBytes(url) > maxBytes && dim > 24) {
    dim = Math.max(24, Math.floor(dim * 0.8));
    url = drawSquare(img, dim);
  }
  return url;
}

/* ---------------- 列表缩略图（性能项 C6） ----------------
 * 主题列表里的 <img> 只有 100px 高，却直接引原图（实测单张 410KB，占满整页流量）。
 * 缩略图在**客户端**生成后随原件一起上传：Workers 没有图像编解码器，服务端只能校验与落盘。
 */

/** 长边上限：列表三列栅格在 2x 屏下约 320px，400 足够；与服务端 ATTACH_THUMB_MAX_BYTES 对齐 */
const THUMB_MAX_SIDE = 400;
const THUMB_MAX_BYTES = 60_000;

/**
 * 右下角水印：半透明黑底 + 白字，深浅底图都可读。
 * 字号按短边 4%（12–32px），宽高随文字自适应；空文字直接跳过。
 */
function paintWatermark(ctx: CanvasRenderingContext2D, w: number, h: number, raw: string): void {
  const text = raw.trim().slice(0, 40);
  if (!text) return;
  const fontSize = Math.max(12, Math.min(32, Math.round(Math.min(w, h) * 0.04)));
  ctx.save();
  ctx.font = `600 ${fontSize}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.textBaseline = 'middle';
  const padX = Math.round(fontSize * 0.6);
  const padY = Math.round(fontSize * 0.35);
  const boxW = Math.ceil(ctx.measureText(text).width) + padX * 2;
  const boxH = fontSize + padY * 2;
  const x = Math.max(0, w - boxW - fontSize);
  const y = Math.max(0, h - boxH - fontSize);
  ctx.fillStyle = 'rgba(0,0,0,0.42)';
  ctx.fillRect(x, y, boxW, boxH);
  ctx.fillStyle = 'rgba(255,255,255,0.94)';
  ctx.fillText(text, x + padX, y + boxH / 2);
  ctx.restore();
}

/** 等比缩放到长边 ≤maxSide 并编码为 WebP（不放大：原图更小时直接按原尺寸编码）；watermark 非空时叠加右下角水印 */
function drawScaledWebp(
  img: HTMLImageElement,
  maxSide: number,
  quality = 0.8,
  watermark = '',
): Promise<Blob | null> {
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  if (!w || !h) return Promise.resolve(null);
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale));
  canvas.height = Math.max(1, Math.round(h * scale));
  const ctx = canvas.getContext('2d');
  if (!ctx) return Promise.resolve(null);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  paintWatermark(ctx, canvas.width, canvas.height, watermark);
  return new Promise((resolve) => {
    canvas.toBlob((b) => resolve(b), 'image/webp', quality);
  });
}

/**
 * 生成列表缩略图（WebP）：长边 ≤400px，超过 60KB 逐级缩小。
 *
 * 返回 null 的三种情况都表示「放弃缩略图」，上传照常进行、列表回退原图——
 * 缩略图是纯优化，任何环节失败都不该影响功能：
 *  - 解码失败（损坏文件 / 非图片）；
 *  - 编码失败或浏览器不支持 WebP 编码（Safari 老版本 toBlob 会退回 PNG）；
 *  - 缩到 120px 仍然超限（近乎纯噪点的图，缩略图不会比原图小多少）。
 */
export async function fileToWebpThumb(
  file: File,
  maxSide = THUMB_MAX_SIDE,
  watermark = '',
): Promise<Blob | null> {
  try {
    const img = await loadImage(file);
    let side = maxSide;
    for (;;) {
      const blob = await drawScaledWebp(img, side, 0.8, watermark);
      // 服务端按 RIFF/WEBP 魔数校验，非 WebP 一律丢弃，这里提前拦下省一次无效上传
      if (!blob || blob.type !== 'image/webp') return null;
      if (blob.size <= THUMB_MAX_BYTES || side <= 120) return blob;
      side = Math.max(120, Math.floor(side * 0.75));
    }
  } catch {
    return null;
  }
}

/* ---------------- 正文原图 WebP 转存（性能项 C1） ----------------
 * Workers 无图像编解码器，服务端只做魔数校验与落盘，故原图 WebP 化只能在客户端完成。
 * 与缩略图共用 canvas 编码：主图保留分辨率（长边 ≤1600），以质量/体积上限控带宽；
 * 解码/编码失败或浏览器不支持 WebP 时回退原 File，绝不影响上传功能。
 */

/** 正文原图长边上限（2x 屏下 1600px 已足够清晰，再大只会浪费流量） */
const MAIN_MAX_SIDE = 1600;
/** 正文原图体积上限（与服务端 ATTACH_MAX_BYTES=20MB 相比大幅收紧；超过则逐级降分辨率） */
const MAIN_MAX_BYTES = 1_500_000;
const MAIN_QUALITY = 0.82;

/**
 * 把图片转成 WebP 原图：长边 ≤1600、体积 ≤1.5MB，失败/不支持返回 null（调用方回退原文件）。
 * 保留透明通道（canvas 默认 alpha:true），适合 PNG 转 WebP。
 */
export async function fileToWebp(file: File, watermark = ''): Promise<Blob | null> {
  try {
    const img = await loadImage(file);
    let side = MAIN_MAX_SIDE;
    for (;;) {
      const blob = await drawScaledWebp(img, side, MAIN_QUALITY, watermark);
      if (!blob || blob.type !== 'image/webp') return null;
      if (blob.size <= MAIN_MAX_BYTES || side <= 640) return blob;
      side = Math.max(640, Math.floor(side * 0.8));
    }
  } catch {
    return null;
  }
}

/* ---------------- 正文中等尺寸（B1 srcset） ----------------
 * 800px 长边 WebP，供正文 <img srcset> 在中小屏选用，避免下载 1600px 原图。
 * 与缩略图/主图共用 canvas 编码，失败返回 null（srcset 会回退原图）。
 */

const WIDE_MAX_SIDE = 800;
const WIDE_MAX_BYTES = 150_000;

export async function fileToWebpWide(file: File, watermark = ''): Promise<Blob | null> {
  try {
    const img = await loadImage(file);
    let side = WIDE_MAX_SIDE;
    for (;;) {
      const blob = await drawScaledWebp(img, side, MAIN_QUALITY, watermark);
      if (!blob || blob.type !== 'image/webp') return null;
      if (blob.size <= WIDE_MAX_BYTES || side <= 400) return blob;
      side = Math.max(400, Math.floor(side * 0.8));
    }
  } catch {
    return null;
  }
}
