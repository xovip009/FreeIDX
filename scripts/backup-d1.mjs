#!/usr/bin/env node
/**
 * D1 备份脚本（C1）：wrangler d1 export 导出数据库为 .sql。
 *  用法：
 *    node scripts/backup-d1.mjs                 # 导出全部表（含 schema+数据）到 backups/d1/<db>-<ts>.sql
 *    node scripts/backup-d1.mjs --table bbs_user --table bbs_thread   # 只导出指定表
 *    node scripts/backup-d1.mjs --no-schema     # 只导出数据（不含建表语句）
 *    node scripts/backup-d1.mjs --local         # 导出本地（wrangler dev）库，默认 --remote
 *  数据库名默认取 apps/api/wrangler.toml 的 database_name（缺省 freeidx）。
 *  注：默认导出含 CREATE TABLE；restore-d1.mjs 默认以 data-only（过滤建表语句）恢复，
 *  两者配套才可用——详见 docs/BACKUP_RESTORE.md。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync } from 'node:fs';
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
/** D2 轮转：默认只保留最近 10 份同库 .sql 备份；--keep 0 关闭轮转 */
const keepIdx = args.indexOf('--keep');
const keepArg = keepIdx >= 0 ? Number(args[keepIdx + 1]) : 10;
const KEEP = Number.isFinite(keepArg) && keepArg >= 0 ? Math.trunc(keepArg) : 10;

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

/* D2 产物校验：wrangler 可能以 0 退出却写出空文件/半截文件，这种备份在恢复时才发现就晚了。 */
let size = 0;
try {
  size = statSync(out).size;
} catch (err) {
  console.error(`[backup-d1] 导出文件不存在：${out}`, err instanceof Error ? err.message : err);
  process.exit(2);
}
if (size < 32) {
  console.error(`[backup-d1] 导出文件异常过小（${size} bytes）：${out}`);
  process.exit(3);
}

/* D2 轮转：只匹配同库名的 `<db>-*.sql`，按文件名时间戳倒序保留最近 KEEP 份。
 * 不同数据库的备份、手写 SQL、其它后缀一律不碰；KEEP=0 时不删除任何文件。 */
if (KEEP > 0) {
  const names = readdirSync(outDir)
    .filter((n) => n.startsWith(`${dbName}-`) && n.endsWith('.sql') && n !== out.split(/[\\/]/).pop())
    .sort()
    .reverse();
  for (const n of names.slice(Math.max(0, KEEP - 1))) {
    try {
      unlinkSync(join(outDir, n));
      console.log(`[backup-d1] 轮转删除旧备份：${n}`);
    } catch (err) {
      console.warn(`[backup-d1] 轮转删除失败 ${n}:`, err instanceof Error ? err.message : err);
    }
  }
}
console.log(`[backup-d1] 完成：${out} (${size} bytes${KEEP > 0 ? `, keep=${KEEP}` : ''})`);
