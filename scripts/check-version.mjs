#!/usr/bin/env node
/**
 * E6 版本单一真相源校验：web / api / shared 三个 package.json、
 * wrangler.toml [vars].APP_VERSION、public/sw.js 的 VERSION 五处必须与 web 包版本一致。
 *
 * 纯只读，不改文件；CI 作为门禁运行，打包脚本在显式 VERSION= 时负责同步写回这五处。
 * 用法：node scripts/check-version.mjs
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pkgOf = (p) => JSON.parse(readFileSync(join(ROOT, p), 'utf8')).version;
const web = pkgOf('apps/web/package.json');
const api = pkgOf('apps/api/package.json');
const shared = pkgOf('packages/shared/package.json');
const wrangler = /^APP_VERSION = "([^"]+)"$/m.exec(readFileSync(join(ROOT, 'apps/api/wrangler.toml'), 'utf8'))?.[1] ?? '';
const swRaw = /^const VERSION = 'freeidx-v([^']+)';$/m.exec(readFileSync(join(ROOT, 'apps/web/public/sw.js'), 'utf8'))?.[1] ?? '';
const sources = { web, api, shared, wrangler: wrangler.replace(/^v/, ''), sw: swRaw };

const problems = [];
if (!/^\d+\.\d+\.\d+$/.test(web)) problems.push(`非法版本号：web=${web}（须严格 x.y.z，不接受 v 前缀或后缀）`);
for (const [name, value] of Object.entries(sources)) {
  if (value !== web) problems.push(`${name}=${value || '（缺失）'} 与 web=${web} 不一致`);
}
if (problems.length) {
  console.error('[check-version] 版本不一致：');
  for (const p of problems) console.error('  - ' + p);
  console.error('  用 VERSION=' + web + ' 运行打包脚本自动同步，或手动对齐上述文件。');
  process.exit(1);
}
console.log(`[check-version] 五处版本一致：v${web}`);
