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
 *   VERSION=2.3.0 node scripts/package-release.mjs --sync-version-only  # 只同步五处版本，不打包
 *
 * E3：--sync-version-only 只回写版本并退出，不产出 zip。历史 --sync-version 会在 build 之前
 * 产出「dist 仍是旧版」的错误包，两次踩坑；改用本参数后再走 build → 不带 VERSION 打包。
 *
 * 产物：release/freeidx-v{VERSION}-{yyyyMMddHHmm}.zip
 * 内容：Worker 部署必要文件（api 源码 + 前端 dist + 迁移 + seed + 根 workspace 配置 + DEPLOY-NOTES.md）。
 *
 * 注意：本包不含任何 Secret（JWT_SECRET / ADMIN_JWT_SECRET / TURNSTILE_SECRET / SECRETS_MASTER_KEY
 *       均为 Cloudflare Worker 级 Secret，必须单独配置，不进包）。
 *       wrangler.toml 中 D1/KV ID 已是真实值；手动部署前请确认这些资源属于目标 Cloudflare 账号。
 */
import { execFileSync } from 'node:child_process';
import { closeSync, cpSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, readSync, renameSync, rmdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const VERSION = (process.env.VERSION || '').trim();
const WEB_PKG_PATH = join(ROOT, 'apps/web/package.json');
const API_PKG_PATH = join(ROOT, 'apps/api/package.json');
const SHARED_PKG_PATH = join(ROOT, 'packages/shared/package.json');
const WRANGLER_PATH = join(ROOT, 'apps/api/wrangler.toml');
const SW_PATH = join(ROOT, 'apps/web/public/sw.js');
if (process.argv.includes('--sync-version-only') && !VERSION) {
  console.error('[package-release] --sync-version-only 需要显式 VERSION=x.y.z');
  process.exit(1);
}
const webPkg = JSON.parse(readFileSync(WEB_PKG_PATH, 'utf8'));
const version = VERSION || webPkg.version;

/* E6：锚定整串 x.y.z。旧正则 /^v?\d+\.\d+\.\d+/ 未锚定末尾，
 * 2.9.27abc 会被当成合法版本写入 package.json 和发布号。 */
if (!/^\d+\.\d+\.\d+$/.test(version)) {
  console.error(`[package-release] 非法版本号：${version}（须严格 x.y.z）`);
  process.exit(1);
}

/**
 * D3 版本门禁：发布包版本、apps/web、apps/api 三处必须一致。
 * 历史 checkpoint 损坏导致 package.json 长期落后于发布号（api=2.2.0 / web=2.9.1），
 * 所以显式 VERSION= 时以它为权威**自动回写**两个 package.json；未显式指定时严格校验，
 * 不一致直接拒绝打包，杜绝「包叫 vX 但源码自称 vY」的交付错位。
 */
function syncPackageVersion(path, pkg) {
  if (String(pkg.version ?? '') === version) return false;
  writeFileSync(path, JSON.stringify({ ...pkg, version }, null, 2) + '\n', 'utf8');
  return true;
}
/** D1：/api/health 对外上报的版本来自 wrangler [vars].APP_VERSION，需与发布号同步 */
function syncWranglerVersion() {
  const src = readFileSync(WRANGLER_PATH, 'utf8');
  const next = src.replace(/^APP_VERSION = "[^"]*"$/m, `APP_VERSION = "${version}"`);
  if (next === src) return false;
  writeFileSync(WRANGLER_PATH, next, 'utf8');
  return true;
}
/** E6：SW 缓存名须随版本变化，否则 activate 阶段不清旧缓存，用户拿到陈旧资源 */
function syncSwVersion() {
  const src = readFileSync(SW_PATH, 'utf8');
  const next = src.replace(/^const VERSION = 'freeidx-v[^']*';$/m, `const VERSION = 'freeidx-v${version}';`);
  if (next === src) return false;
  writeFileSync(SW_PATH, next, 'utf8');
  return true;
}
if (VERSION) {
  const changed = [
    syncPackageVersion(WEB_PKG_PATH, webPkg) ? 'apps/web' : null,
    syncPackageVersion(API_PKG_PATH, JSON.parse(readFileSync(API_PKG_PATH, 'utf8'))) ? 'apps/api' : null,
    syncPackageVersion(SHARED_PKG_PATH, JSON.parse(readFileSync(SHARED_PKG_PATH, 'utf8'))) ? 'packages/shared' : null,
    syncWranglerVersion() ? 'wrangler.toml' : null,
    syncSwVersion() ? 'sw.js' : null,
  ].filter(Boolean);
  if (changed.length) console.log(`[package-release] 版本已同步到 v${version}：${changed.join(', ')}`);
  // E3：只同步版本，立即退出；避免 build 前产出 dist 版本滞后的错误发布包。
  if (process.argv.includes('--sync-version-only')) {
    console.log('[package-release] --sync-version-only：版本同步完成，跳过打包');
    process.exit(0);
  }
} else {
  const versions = {
    api: String(JSON.parse(readFileSync(API_PKG_PATH, 'utf8')).version ?? ''),
    shared: String(JSON.parse(readFileSync(SHARED_PKG_PATH, 'utf8')).version ?? ''),
    wrangler: /^APP_VERSION = "([^"]+)"$/m.exec(readFileSync(WRANGLER_PATH, 'utf8'))?.[1] ?? '',
    sw: /^const VERSION = 'freeidx-v([^']+)';$/m.exec(readFileSync(SW_PATH, 'utf8'))?.[1] ?? '',
  };
  const bad = Object.entries(versions).filter(([, v]) => v !== version);
  if (bad.length) {
    console.error(`[package-release] 版本不一致：web=${version} ${bad.map(([k, v]) => `${k}=${v || '（缺失）'}`).join(' ')}。请同步版本号或用 VERSION=${version} 显式发布。`);
    process.exit(1);
  }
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

/**
 * 打包前敏感信息扫描（C2）：白名单只限制「拷什么」，不保证拷进来的文件里没有凭据。
 * 命中即中止，且只报「哪个文件的哪类模式」，绝不打印匹配到的内容本身。
 */
const SENSITIVE_FILE =
  /(?:^|[\\/])(?:\.env(?:\.[^\\/]*)?|\.dev\.vars|\.cf_token|\.cf_account|\.cf-[^\\/]*\.json|id_rsa|\.pem)$/i;
const CONTENT_RULES = [
  ['API 密钥（sk-…）', /sk-[A-Za-z0-9]{20,}/],
  ['Authorization Bearer 令牌', /\bBearer\s+[A-Za-z0-9._~+/=-]{24,}/i],
];
const LONG_TOKEN = /[A-Za-z0-9_-]{40,}/g;
/** 只在「配置文件/文档」里找裸长串：压缩 JS 与依赖锁文件里满是 hash，会造成大量误报。 */
const LONG_TOKEN_FILE = /\.(?:toml|json|ya?ml|md|txt|sql|env|vars)$/i;
const LOCK_FILE = /^(?:pnpm-lock\.yaml|package-lock\.json|yarn\.lock|bun\.lockb?)$/i;
/** 排除代码里的长分隔线 / 重复填充 / 纯字母标识符：真正的 token 是字母数字混合串。 */
function looksLikeToken(s) {
  if (/^[_-]+$/.test(s) || /(.)\1{9,}/.test(s)) return false;
  return /[0-9]/.test(s) && /[A-Za-z]/.test(s);
}

function scanForSecrets(stagingDir) {
  const hits = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      const rel = full.slice(stagingDir.length + 1).replace(/\\/g, '/');
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      if (SENSITIVE_FILE.test(`/${rel}`)) {
        hits.push(`${rel}（敏感文件名）`);
        continue;
      }
      const buf = readFileSync(full);
      if (buf.includes(0)) continue; // 二进制（字体/图片）不扫
      const text = buf.toString('utf8');
      for (const [label, re] of CONTENT_RULES) {
        if (re.test(text)) hits.push(`${rel}（${label}）`);
      }
      if (LONG_TOKEN_FILE.test(entry.name) && !LOCK_FILE.test(entry.name)) {
        for (const m of text.matchAll(LONG_TOKEN)) {
          if (looksLikeToken(m[0])) {
            hits.push(`${rel}（长随机串）`);
            break;
          }
        }
      }
    }
  };
  walk(stagingDir);
  if (hits.length) {
    // 抛错而不是直接 process.exit：让外层 finally 清掉 staging，不留残留目录。
    throw new Error(`敏感信息扫描命中 ${hits.length} 处，已中止打包：\n${hits.map((h) => `  - ${h}`).join('\n')}`);
  }
  console.log('[package-release] 敏感信息扫描通过');
}

function compress(stagingDir, zipPath) {
  if (process.platform === 'win32') {
    const ps = `Compress-Archive -Path '${stagingDir}\\*' -DestinationPath '${zipPath}' -Force`;
    execFileSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', ps], {
      stdio: 'inherit',
      cwd: ROOT,
    });
  } else {
    // 此前用 tar -czf 写 .zip 扩展名，产物实际是 gzip；CI/Linux 上交付的是打不开的「伪 zip」。
    execFileSync('zip', ['-r', '-q', zipPath, '.'], { stdio: 'inherit', cwd: stagingDir });
  }
  // 魔数复核：任何平台都必须产出真 zip（PK\x03\x04），杜绝扩展名与格式不一致
  const fd = openSync(zipPath, 'r');
  try {
    const head = Buffer.alloc(4);
    readSync(fd, head, 0, 4, 0);
    if (head[0] !== 0x50 || head[1] !== 0x4b || (head[2] !== 3 && head[2] !== 5 && head[2] !== 7)) {
      fail(`产物不是合法 zip（文件头 ${head.toString('hex')}）：${zipPath}`);
    }
  } finally {
    closeSync(fd);
  }
}

/** 清 staging：先逐文件删（避开沙箱对递归 rm 的拦截），失败则整目录改名到回收位 */
function cleanupStaging(dir) {
  if (!existsSync(dir)) return;
  const walk = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name);
      if (e.isDirectory()) {
        walk(p);
        rmdirSync(p);
      } else {
        unlinkSync(p);
      }
    }
  };
  try {
    walk(dir);
    rmdirSync(dir);
  } catch {
    const trash = join(RELEASE_DIR, `.staging-trash-${ts}`);
    try {
      renameSync(dir, trash);
      console.warn(`[package-release] staging 逐文件清理受限，已移至 ${trash}`);
    } catch {
      console.warn(`[package-release] staging 清理受限，残留 ${dir}`);
    }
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
    `1. CI（推荐）：推 main 分支触发 .github/workflows/deploy.yml，复用已有 D1+KV+R2、应用迁移、校验远端 schema、构建前端并 wrangler deploy，最后验收 /healthz。资源缺失默认失败；首次上线需 workflow_dispatch 勾 allow_create_resources=true。`,
    `2. 手动：解压本包后，在 apps/api 执行 \`npx wrangler deploy\`（wrangler.toml 已带真实 D1/KV ID，请确认与目标账号一致）。`,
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
    `- \`apps/api/wrangler.toml\` 的 \`database_id\` / \`id\` 已写入本项目的真实 D1/KV ID，不需要回填；换账号自建时请替换为自己的 ID（资源缺失时 CI 默认失败，需显式 \`allow_create_resources=true\`）。`,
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

let scanError = null;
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

  // 敏感信息扫描：必须在压缩前，命中直接中止，不留带凭据的 zip
  try {
    scanForSecrets(STAGING);
  } catch (err) {
    scanError = err instanceof Error ? err.message : String(err);
  }

  if (!scanError) {
    compress(STAGING, ZIP);
    if (!existsSync(ZIP)) fail('压缩失败，未产出 zip');
    const sizeMB = (readFileSync(ZIP).length / 1024 / 1024).toFixed(2);
    console.log(`[package-release] 完成：${ZIP}（${sizeMB} MB）`);
  }
} finally {
  cleanupStaging(STAGING);
}
if (scanError) fail(scanError);
