#!/usr/bin/env node
/**
 * seed.sql 静态门禁（E7）：CI 在部署前校验种子脚本的幂等口径与关键表。
 * 不连 D1、不引入网络依赖——只做确定性文本规则，失败即以非零码退出。
 */
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SEED = join(ROOT, 'apps/api/seed/seed.sql');
const REQUIRED_TABLES = ['bbs_group', 'bbs_forum', 'bbs_forum_access', 'bbs_user'];

const fail = (msg) => {
  console.error(`[check-seed] ${msg}`);
  process.exit(1);
};

const raw = readFileSync(SEED, 'utf8');
if (!raw.trim()) fail('seed.sql 为空');
// 去掉整行注释（含 --> 分节标记），保留语句内的换行
const body = raw.replace(/^\s*--.*$/gm, '');
const stmts = body
  .split(';')
  .map((s) => s.trim())
  .filter(Boolean);
if (!stmts.length) fail('seed.sql 无有效语句');

const tables = new Set();
for (const stmt of stmts) {
  const head = stmt.replace(/\s+/g, ' ').slice(0, 120);
  const m = /^INSERT\s+OR\s+IGNORE\s+INTO\s+(bbs_\w+)/i.exec(stmt);
  if (!m) fail(`非幂等或无法识别的语句：${head}（只允许 INSERT OR IGNORE）`);
  tables.add(m[1].toLowerCase());
}
const missing = REQUIRED_TABLES.filter((t) => !tables.has(t));
if (missing.length) fail(`缺少关键种子表：${missing.join(', ')}`);
console.log(`[check-seed] 通过：${stmts.length} 条幂等 INSERT，覆盖 ${tables.size} 张表`);
