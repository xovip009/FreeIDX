#!/usr/bin/env node
/**
 * D1 备份脚本（C1）：wrangler d1 export 导出数据库为 .sql。
 *  用法：
 *    node scripts/backup-d1.mjs                 # 导出全部表（含 schema+数据）到 backups/d1/<db>-<ts>.sql
 *    node scripts/backup-d1.mjs --table bbs_user --table bbs_thread   # 只导出指定表
 *    node scripts/backup-d1.mjs --no-schema     # 只导出数据（不含建表语句）
 *    node scripts/backup-d1.mjs --local         # 导出本地（wrangler dev）库，默认 --remote
 *  数据库名默认取 apps/api/wrangler.toml 的 database_name（缺省 freeidx）。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const apiDir = join(root, 'apps', 'api');
const outDir = join(root, 'backups', 'd1');

let dbName = 'freeidx';
try {
  const toml = readFileSync(join(apiDir, 'wrangler.toml'), 'utf8');
  const m = toml.match(/database_name\s*=\s*"([^"]+)"/);
  if (m?.[1]) dbName = m[1];
} catch {
  /* wrangler.toml 缺失时用缺省名 */
}

const args = process.argv.slice(2);
const isLocal = args.includes('--local');
const noSchema = args.includes('--no-schema');
const tableIdx = args.indexOf('--table');
const tables = tableIdx >= 0 ? args.slice(tableIdx + 1).filter((a) => !a.startsWith('--')) : [];

mkdirSync(outDir, { recursive: true });
const ts = new Date().toISOString().replace(/[-:]/g, '').slice(0, 14);
const out = join(outDir, `${dbName}-${ts}.sql`);

const cmd = ['d1', 'export', dbName, '--output', out, '-y'];
if (isLocal) cmd.push('--local');
else cmd.push('--remote');
if (noSchema) cmd.push('--no-schema');
if (tables.length) cmd.push('--table', ...tables);

const bin = join(apiDir, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler');
console.log(`[backup-d1] ${dbName}${tables.length ? ` (${tables.join(', ')})` : ' (all tables)'} -> ${out}`);
const r = spawnSync(bin, cmd, { cwd: apiDir, stdio: 'inherit', shell: process.platform === 'win32' });
if (r.status !== 0) {
  console.error(`[backup-d1] 失败：退出码 ${r.status}`);
  process.exit(r.status ?? 1);
}
console.log(`[backup-d1] 完成：${out}`);
