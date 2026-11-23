#!/usr/bin/env node
/**
 * 打包 FreeIDX 部署包（版本号命名，输出到 release/）。
 *
 * 用途：把「上传到 Cloudflare 部署所需的必要文件」打包为一个版本号命名的 zip，
 *       放在项目 release/ 目录，供交付/归档/手动 wrangler deploy 使用。
 *
 * 用法：
 *   node scripts/package-release.mjs                # 版本取 apps/web/package.json 的 version
 *   VERSION=2.3.0 node scripts/package-release.mjs  # 显式指定版本
 *
 * 产物：release/freeidx-v{VERSION}-{yyyyMMddHHmm}.zip
 * 内容：Worker 部署必要文件（api 源码 + 前端 dist + 迁移 + seed + 根 workspace 配置 + DEPLOY-NOTES.md）。
 *
 * 注意：本包不含任何 Secret（JWT_SECRET / ADMIN_JWT_SECRET / TURNSTILE_SECRET / SECRETS_MASTER_KEY
 *       均为 Cloudflare Worker 级 Secret，必须单独配置，不进包）。
 *       wrangler.toml 中 D1/KV ID 为占位符时，手动部署前需先回填真实 ID（或走 CI 自动回填）。
 */
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = (process.env.VERSION || '').trim();
const version = VERSION || JSON.parse(readFileSync(join(ROOT, 'apps/web/package.json'), 'utf8')).version;

if (!/^v?\d+\.\d+\.\d+/.test(version)) {
  console.error(`[package-release] 非法版本号：${version}`);
  process.exit(1);
}

const now = new Date();
const pad = (n) => String(n).padStart(2, '0');
const ts =
  `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}` +
  `${pad(now.getHours())}${pad(now.getMinutes())}`;

const RELEASE_DIR = join(ROOT, 'release');
const STAGING = join(RELEASE_DIR, `.staging-${ts}`);
const ZIP = join(RELEASE_DIR, `freeidx-v${version}-${ts}.zip`);

/** 相对 ROOT 的打包白名单（文件或目录，目录递归复制） */
const INCLUDES = [
  'package.json',
  'pnpm-workspace.yaml',
  'pnpm-lock.yaml',
  'tsconfig.base.json',
  'turbo.json',
  'apps/api/src',
  'apps/api/wrangler.toml',
  'apps/api/package.json',
  'apps/api/tsconfig.json',
  'apps/api/migrations',
  'apps/api/seed',
  'apps/api/r2-lifecycle.json',
  'apps/web/dist',
  'docs/DEPLOY.md',
];

function fail(message) {
  console.error(`[package-release] ${message}`);
  process.exit(1);
}

function compress(stagingDir, zipPath) {
  if (process.platform === 'win32') {
    const ps = `Compress-Archive -Path '${stagingDir}\\*' -DestinationPath '${zipPath}' -Force`;
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      stdio: 'inherit',
      cwd: ROOT,
    });
  } else {
    execFileSync('tar', ['-czf', zipPath, '-C', stagingDir, '.'], {
      stdio: 'inherit',
      cwd: ROOT,
    });
  }
}

function genNotes() {
  return [
    `# FreeIDX 部署包说明`,
    ``,
    `- 版本：v${version}`,
    `- 打包时间：${now.toISOString()}`,
    `- 部署形态：单一 Cloudflare Worker（freeidx-api），前端产物（apps/web/dist）作为其静态资源合并上线。`,
    ``,
    `## 部署方式（二选一）`,
    ``,
    `1. CI（推荐）：推 main 分支触发 .github/workflows/deploy.yml，自动开通/复用 D1+KV、应用迁移、构建前端并 wrangler deploy。`,
    `2. 手动：解压本包后，在 apps/api 执行 \`npx wrangler deploy\`（需先回填 wrangler.toml 的 D1/KV 真实 ID，见下）。`,
    ``,
    `## 必配 Secret（Worker 级，不进本包，单独配置）`,
    ``,
    `| Secret | 必填 | 说明 |`,
    `|---|---|---|`,
    `| JWT_SECRET | ✅ | 登录/CSRF 签名 |`,
    `| ADMIN_JWT_SECRET | 建议 | 后台轨独立签名（不配回退 JWT_SECRET） |`,
    `| SECRETS_MASTER_KEY | 可选 | 插件密钥（含 AI 密钥）AES-GCM 主密钥；不配自动从 JWT_SECRET 派生 |`,
    `| TURNSTILE_SECRET | 视需求 | 人机验证 |`,
    ``,
    `## 手动部署前提`,
    ``,
    `- \`apps/api/wrangler.toml\` 的 \`database_id\` / \`id\` 目前为占位符，手动部署前需执行 \`npx wrangler d1 create freeidx\`、\`npx wrangler kv namespace create freeidx-cache\` 并回填真实 ID。`,
    `- 数据库迁移：\`npx wrangler d1 migrations apply freeidx --remote\`（CI 会自动执行）。`,
    `- 种子数据：\`npx wrangler d1 execute freeidx --remote --file=./seed/seed.sql\`（幂等，仅首次需要）。`,
    `- 本包不包含 \`node_modules\`，手动部署前需 \`pnpm install\`。`,
  ].join('\n');
}

// 校验白名单存在
const missing = INCLUDES.filter((rel) => !existsSync(join(ROOT, rel)));
if (missing.length) fail(`缺少必要文件：${missing.join(', ')}`);

console.log(`[package-release] 版本 v${version}，打包中…`);
mkdirSync(RELEASE_DIR, { recursive: true });

try {
  // 复制白名单到 staging
  for (const rel of INCLUDES) {
    const src = join(ROOT, rel);
    const dest = join(STAGING, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(src, dest, { recursive: true });
  }

  // 生成部署说明
  writeFileSync(join(STAGING, 'DEPLOY-NOTES.md'), genNotes(), 'utf8');

  // 压缩
  compress(STAGING, ZIP);

  if (!existsSync(ZIP)) fail('压缩失败，未产出 zip');
  const sizeMB = (readFileSync(ZIP).length / 1024 / 1024).toFixed(2);
  console.log(`[package-release] 完成：${ZIP}（${sizeMB} MB）`);
} finally {
  if (existsSync(STAGING)) rmSync(STAGING, { recursive: true, force: true });
}
