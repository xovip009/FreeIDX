#!/usr/bin/env node
/**
 * D1 备份脚本：wrangler d1 export 导出数据库为 .sql，可选异地上传 R2。
 *  用法：
 *    node scripts/backup-d1.mjs                 # 导出全部业务表（含 schema+数据）到 backups/d1/<db>-<ts>.sql
 *    node scripts/backup-d1.mjs --table bbs_user --table bbs_thread   # 只导出指定表
 *    node scripts/backup-d1.mjs --no-schema     # 只导出数据（不含建表语句）
 *    node scripts/backup-d1.mjs --local         # 导出本地（wrangler dev）库，默认 --remote
 *    node scripts/backup-d1.mjs --to-r2         # 导出并上传异地 R2（fail-soft：上传失败不影响本地备份成功）
 *  数据库名默认取 apps/api/wrangler.toml 的 database_name（缺省 freeidx）。
 *  注：默认导出含 CREATE TABLE；restore-d1.mjs 默认以 data-only（过滤建表语句）恢复，
 *  两者配套才可用——详见 docs/BACKUP_RESTORE.md。
 *
 * FTS5 自包含（v2.9.63）：库含 ft_thread/ft_post 虚表，整库 d1 export 会报
 * "cannot export databases with virtual tables (like FTS5)"（连 --table ft_thread 也失败）。
 * 默认先用 sqlite_master 发现业务表（排除虚表/shadow 表），一次性 --table 多表导出，
 * 再把虚表 + 触发器的 CREATE DDL 从 sqlite_master 追加到备份末尾（shadow 表不导，靠恢复时 rebuild）。
 * 这样备份自包含 FTS 结构：换全新库 --replace 恢复后，restore-d1.mjs 执行 rebuild 即可让搜索复活。
 * --no-fts 可关闭 DDL 追加（退回仅业务表数据）。
 *
 * C1 异地 R2：桶 freeidx-files、前缀 d1-backups/（与 tmp/ 生命周期规则隔离）；
 * 凭据优先环境变量 CF_API_TOKEN / CF_ACCOUNT_ID，缺省读项目根 .cf_token / .cf_account；
 * 上传用 wrangler r2 object put --remote，轮转用管理 API 列对象；保留最近 --keep 份。
 * 默认 fail-soft（R2 失败只告警、退出码仍 0），加 --r2-strict 时 R2 失败以退出码 4 结束供 CI 告警。
 */
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, existsSync, appendFileSync } from 'node:fs';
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
const noFts = args.includes('--no-fts');
const toR2 = args.includes('--to-r2');
const r2Strict = args.includes('--r2-strict');
const tableIdx = args.indexOf('--table');
const explicitTables = tableIdx >= 0 ? args.slice(tableIdx + 1).filter((a) => !a.startsWith('--')) : [];
/** D2 轮转：默认只保留最近 10 份同库 .sql 备份；--keep 0 关闭轮转（本地与 R2 同口径） */
const keepIdx = args.indexOf('--keep');
const keepArg = keepIdx >= 0 ? Number(args[keepIdx + 1]) : 10;
const KEEP = Number.isFinite(keepArg) && keepArg >= 0 ? Math.trunc(keepArg) : 10;

const token = process.env.CF_API_TOKEN || process.env.CLOUDFLARE_API_TOKEN ||
  (existsSync(join(root, '.cf_token')) ? readFileSync(join(root, '.cf_token'), 'utf8').trim() : '');
const account = process.env.CF_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID ||
  (existsSync(join(root, '.cf_account')) ? readFileSync(join(root, '.cf_account'), 'utf8').trim() : '');
/* wrangler 4.147 认 CF_*（部署同款）；必须真正删除 CLOUDFLARE_*（设空串会被当有效账号 → 7404） */
const env = { ...process.env, CF_API_TOKEN: token, CF_ACCOUNT_ID: account };
delete env.CLOUDFLARE_API_TOKEN;
delete env.CLOUDFLARE_ACCOUNT_ID;
/* 直接 node 执行 wrangler 的 JS 入口：避免 Windows shell:true 把 --command 的空格 SQL 拆词
 * （spawnSync 执行 .cmd 必须 shell:true，会把参数重解析；node + .js + shell:false 参数零拆词） */
const wranglerJs = join(apiDir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
const runWrangler = (argv, opts = {}) => spawnSync(process.execPath, [wranglerJs, ...argv], {
  cwd: apiDir,
  shell: false,
  env,
  ...opts,
});

/** 发现业务表：sqlite_master 排除 FTS5 虚表与 shadow 表（ft_*、*_data/_idx/_content/_docsize/_config） */
function discoverTables() {
  const sql = "SELECT name FROM sqlite_master WHERE type='table' " +
    "AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'ft_%' " +
    "AND name NOT LIKE '%_data' AND name NOT LIKE '%_idx' AND name NOT LIKE '%_content' " +
    "AND name NOT LIKE '%_docsize' AND name NOT LIKE '%_config' ORDER BY name";
  const r = runWrangler(['d1', 'execute', dbName, '--remote', '--json', '--command', sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status !== 0) throw new Error(`发现表失败：wrangler 退出码 ${r.status} ${String(r.stderr || '').slice(-300)}`);
  const json = String(r.stdout || '').slice(String(r.stdout || '').indexOf('['));
  const parsed = JSON.parse(json);
  const names = (parsed[0]?.results || []).map((x) => String(x.name)).filter(Boolean);
  if (names.length === 0) throw new Error('业务表清单为空，拒绝生成空备份');
  return names;
}

/**
 * FTS5 自包含：从 sqlite_master 取 FTS 虚表 + 触发器的 CREATE DDL，追加到备份末尾。
 * - 只取 CREATE VIRTUAL TABLE（name IN ft_thread/ft_post）与 CREATE TRIGGER（name LIKE ft_%）；
 * - shadow 表（*_data/_idx/_content/_docsize/_config）不导——它们是虚表内部存储，恢复时 rebuild 自动重建；
 * - external-content 虚表的数据本就存于主表（bbs_thread/bbs_post），故无需导 FTS 数据，只导结构。
 * 返回追加的对象数（0 表示库里无 FTS，如 --local 空库）。失败抛出由调用方降级为非致命告警。
 */
function appendFtsDdl(file) {
  /* type IN 过滤 + sql IS NOT NULL 排除自动索引；order 保证虚表在触发器前。 */
  const sql = "SELECT type,name,sql FROM sqlite_master " +
    "WHERE sql IS NOT NULL AND ((type='table' AND name IN ('ft_thread','ft_post')) " +
    "OR (type='trigger' AND name LIKE 'ft_%')) ORDER BY CASE type WHEN 'table' THEN 0 ELSE 1 END, name";
  const r = runWrangler(['d1', 'execute', dbName, '--remote', '--json', '--command', sql], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  if (r.status !== 0) throw new Error(`查询 FTS DDL 失败：wrangler 退出码 ${r.status}`);
  const raw = String(r.stdout || '');
  const parsed = JSON.parse(raw.slice(raw.indexOf('[')));
  const rows = (parsed[0]?.results || []).filter((x) => /^CREATE\s+(VIRTUAL\s+TABLE|TRIGGER)/i.test(String(x.sql || '').trim()));
  if (!rows.length) return 0;
  const block = [
    '',
    '-- ===== FTS5 结构（v2.9.63 自包含；external-content，数据在主表，恢复时 rebuild）=====',
    ...rows.map((x) => {
      let ddl = String(x.sql).trim().replace(/;?\s*$/, '');
      /* 虚表加 IF NOT EXISTS：--replace 时目标库可能已有 FTS 虚表（D1 不允许 DROP），避免撞 already exists。
       * 触发器 sqlite_master 里本就带 IF NOT EXISTS（0045 迁移建的），无需改。 */
      ddl = ddl.replace(/^CREATE\s+VIRTUAL\s+TABLE\s+(?!IF\s+NOT\s+EXISTS)/i, 'CREATE VIRTUAL TABLE IF NOT EXISTS ');
      return `${ddl};`;
    }),
    '',
  ].join('\n');
  appendFileSync(file, block, 'utf8');
  return rows.length;
}

mkdirSync(outDir, { recursive: true });
const ts = new Date().toISOString().replace(/[-:]/g, '').slice(0, 14);
const out = join(outDir, `${dbName}-${ts}.sql`);

/* 默认整库模式（FTS5 绕过）：显式 --table 时尊重用户指定；本地导出不做表发现（本地库可能无 ft_*） */
let tables = explicitTables;
if (!tables.length && !isLocal) {
  try {
    tables = discoverTables();
    console.log(`[backup-d1] 发现业务表 ${tables.length} 张（已排除 FTS5 虚表/shadow 表）`);
  } catch (err) {
    console.error(`[backup-d1] 表发现失败，退回整库导出：`, err instanceof Error ? err.message : String(err));
    tables = [];
  }
}

const cmd = ['d1', 'export', dbName, '--output', out, '-y'];
if (isLocal) cmd.push('--local');
else cmd.push('--remote');
if (noSchema) cmd.push('--no-schema');
if (tables.length) cmd.push('--table', ...tables);

console.log(`[backup-d1] ${dbName}${tables.length ? ` (${tables.length} tables${explicitTables.length ? `, 指定 ${tables.join(', ')}` : ''})` : ' (all tables)'} -> ${out}`);
const r = runWrangler(cmd, { stdio: 'inherit' });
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

/* FTS5 自包含：远端默认全量导出后，把虚表+触发器 DDL 追加到备份末尾。
 * 仅标准远端备份追加；--local（本地库未必有 FTS）、--table（用户自定义清单）、
 * --no-fts 三种情况保持原样。追加失败只告警（备份主体已成功），不阻断 R2 上传。 */
if (!noFts && !isLocal && !explicitTables.length) {
  try {
    const n = appendFtsDdl(out);
    if (n > 0) {
      size = statSync(out).size;
      console.log(`[backup-d1] FTS5 结构已追加：${n} 个 DDL（虚表+触发器；shadow 表靠恢复时 rebuild）`);
    } else {
      console.log('[backup-d1] 库内未发现 FTS5 虚表，跳过结构追加');
    }
  } catch (err) {
    console.warn('[backup-d1] FTS5 DDL 追加失败（备份主体仍有效）：', err instanceof Error ? err.message : String(err));
  }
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

/* ============ C1 异地 R2 ============
 * 本地备份已落盘且校验通过后才有资格上传；任何 R2 失败只告警，默认不改退出码（fail-soft）。
 * 加 --r2-strict 时 R2 失败以退出码 4 结束，供 CI/定时任务据此告警。 */
if (toR2) {
  const bucket = process.env.BACKUP_R2_BUCKET || 'freeidx-files';
  const prefix = 'd1-backups/';
  const key = `${prefix}${dbName}-${ts}.sql`;
  const r2Fail = (msg, fatal = true) => {
    console.error(`[backup-d1:r2] ${msg}`);
    if (r2Strict && fatal) process.exit(4);
  };

  try {
    if (!token || !account) {
      r2Fail('缺少 CF_API_TOKEN / CF_ACCOUNT_ID（或 .cf_token / .cf_account），跳过 R2');
    } else {
      console.log(`[backup-d1:r2] 上传 ${key} -> ${bucket}`);
      const up = runWrangler(['r2', 'object', 'put', `${bucket}/${key}`, '--file', out, '--remote'], { stdio: 'inherit' });
      if (up.status !== 0) {
        r2Fail(`上传失败：wrangler 退出码 ${up.status}`);
      } else {
        /* 轮转：管理 API 列同前缀对象，按 key（含时间戳，字典序=时间序）保留最近 KEEP 份 */
        if (KEEP > 0 && typeof fetch === 'function') {
          const listUrl = `https://api.cloudflare.com/client/v4/accounts/${account}/r2/buckets/${bucket}/objects?prefix=${encodeURIComponent(prefix)}&per_page=1000`;
          const resp = await fetch(listUrl, { headers: { Authorization: `Bearer ${token}` } });
          if (!resp.ok) {
            r2Fail(`列对象失败：HTTP ${resp.status}`);
          } else {
            const j = await resp.json();
            if (!j.success || !Array.isArray(j.result)) {
              r2Fail('列对象返回格式异常');
            } else {
              const keys = j.result.map((o) => o.key).filter((k) => k.startsWith(prefix) && k.endsWith('.sql')).sort();
              const stale = keys.slice(0, Math.max(0, keys.length - KEEP));
              for (const old of stale) {
                if (old === key) continue;
                const del = runWrangler(['r2', 'object', 'delete', `${bucket}/${old}`, '--remote'], { stdio: 'ignore' });
                if (del.status === 0) console.log(`[backup-d1:r2] 轮转删除旧备份：${old}`);
                else console.warn(`[backup-d1:r2] 轮转删除失败：${old}（退出码 ${del.status}）`);
              }
            }
          }
        }
        console.log(`[backup-d1:r2] 异地备份完成：${bucket}/${key}${KEEP > 0 ? `, keep=${KEEP}` : ''}`);
      }
    }
  } catch (err) {
    console.warn('[backup-d1:r2] 异地备份异常（不影响本地备份）：', err instanceof Error ? err.message : String(err));
    if (r2Strict) process.exit(4);
  }
}
