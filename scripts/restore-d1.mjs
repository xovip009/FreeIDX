#!/usr/bin/env node
/**
 * D1 恢复脚本（C1）：wrangler d1 execute 执行备份 .sql。
 *  用法：
 *    node scripts/restore-d1.mjs backups/d1/freeidx-20261123.sql   # 恢复远端库
 *    node scripts/restore-d1.mjs <file> --local                    # 恢复本地（wrangler dev）库
 *  数据库名默认取 apps/api/wrangler.toml 的 database_name（缺省 freeidx）。
 *  ⚠️ 恢复会覆盖/插入数据，执行前请确认已备份当前库。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const apiDir = join(root, 'apps', 'api');

let dbName = 'freeidx';
try {
  const toml = readFileSync(join(apiDir, 'wrangler.toml'), 'utf8');
  const m = toml.match(/database_name\s*=\s*"([^"]+)"/);
  if (m?.[1]) dbName = m[1];
} catch {
  /* wrangler.toml 缺失时用缺省名 */
}

const args = process.argv.slice(2).filter((a) => a !== '--local');
const isLocal = process.argv.slice(2).includes('--local');
const file = args[0];
if (!file) {
  console.error('[restore-d1] 用法：node scripts/restore-d1.mjs <备份.sql> [--local]');
  process.exit(1);
}
const abs = resolve(root, file);
if (!existsSync(abs)) {
  console.error(`[restore-d1] 备份文件不存在：${abs}`);
  process.exit(1);
}

const cmd = ['d1', 'execute', dbName, '--file', abs, '-y'];
if (isLocal) cmd.push('--local');
else cmd.push('--remote');

const bin = join(apiDir, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler');
console.log(`[restore-d1] ${dbName} <- ${abs}${isLocal ? ' (local)' : ' (remote)'}`);
const r = spawnSync(bin, cmd, { cwd: apiDir, stdio: 'inherit', shell: process.platform === 'win32' });
if (r.status !== 0) {
  console.error(`[restore-d1] 失败：退出码 ${r.status}`);
  process.exit(r.status ?? 1);
}
console.log('[restore-d1] 完成');
