/**
 * A1 PWA 图标生成：canvas 2D 绘制 FreeIDX 应用图标（无字体/无 SVG 解析依赖）。
 * 品牌色对齐 src/assets/brand-wordmark.svg：深蓝 #1f374c、亮青 #0dc3fc。
 * 构图：圆角 22% 深蓝渐变底 + 中央白色粗 X（呼应品牌 X 亮青实心）+ 底部青色飞翼 swoosh。
 * 产出：apps/web/public/icons/icon-512.png / icon-192.png / apple-touch-icon.png（180）+ icon.svg。
 * 重新生成：corepack pnpm icon:pwa  （node scripts/gen-pwa-icons.mjs）
 */
import { createCanvas } from '@napi-rs/canvas';
import { writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, '../apps/web/public/icons');
mkdirSync(outDir, { recursive: true });

/** 在 size×size 画布上绘制图标（u = size/512 归一化单位） */
function draw(size) {
  const c = createCanvas(size, size);
  const ctx = c.getContext('2d');
  const u = size / 512;

  // 圆角 22% 渐变底
  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, '#1f374c');
  grad.addColorStop(1, '#12242f');
  ctx.beginPath();
  ctx.roundRect(0, 0, size, size, 112 * u);
  ctx.fillStyle = grad;
  ctx.fill();

  // 中央白色粗 X（两条正交斜杠，旋转 45°）
  const cx = 256 * u;
  const cy = 206 * u;
  const arm = 150 * u; // 半臂展（对角线方向）
  const thick = 46 * u; // 斜杠厚
  ctx.save();
  ctx.translate(cx, cy);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(-arm, -thick, arm * 2, thick * 2);
  ctx.rotate(Math.PI / 2);
  ctx.fillRect(-arm, -thick, arm * 2, thick * 2);
  ctx.restore();

  // 底部青色飞翼 swoosh（两条下凸曲线围成的月牙，顶点差≈56px 醒目）
  ctx.fillStyle = '#0dc3fc';
  ctx.beginPath();
  ctx.moveTo(86 * u, 398 * u);
  ctx.quadraticCurveTo(256 * u, 516 * u, 426 * u, 398 * u);
  ctx.quadraticCurveTo(256 * u, 404 * u, 86 * u, 398 * u);
  ctx.closePath();
  ctx.fill();

  return c;
}

const targets = [
  { file: 'icon-512.png', size: 512 },
  { file: 'icon-192.png', size: 192 },
  { file: 'apple-touch-icon.png', size: 180 },
];
for (const t of targets) {
  const canvas = draw(t.size);
  writeFileSync(path.join(outDir, t.file), canvas.toBuffer('image/png'));
  console.log(`wrote ${t.file} (${t.size}×${t.size})`);
}

// SVG 版本（manifest 可声明 image/svg+xml，现代浏览器用）
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" role="img" aria-label="FreeIDX">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
    <stop offset="0" stop-color="#1f374c"/><stop offset="1" stop-color="#12242f"/>
  </linearGradient></defs>
  <rect width="512" height="512" rx="112" fill="url(#bg)"/>
  <g transform="translate(256 226) rotate(45)" fill="#ffffff">
    <rect x="-148" y="-46" width="296" height="92"/>
    <rect x="-148" y="-46" width="296" height="92" transform="rotate(90)"/>
  </g>
  <path d="M92 428 Q256 482 420 428 Q256 450 92 428 Z" fill="#0dc3fc"/>
</svg>`;
writeFileSync(path.join(outDir, 'icon.svg'), svg);
console.log('wrote icon.svg');
