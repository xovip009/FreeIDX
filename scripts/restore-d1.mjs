#!/usr/bin/env node
/**
 * D1 恢复脚本（C1/C3）：wrangler d1 execute 执行备份 .sql，并在恢复前后做校验。
 *  用法：
 *    node scripts/restore-d1.mjs <备份.sql> --dry-run   # 演练：只导入隔离的临时本地 D1，绝不碰远端
 *    node scripts/restore-d1.mjs <备份.sql>             # 恢复远端库（默认，data-only 模式）
 *    node scripts/restore-d1.mjs <备份.sql> --local      # 恢复本地（wrangler dev）库
 *    node scripts/restore-d1.mjs <备份.sql> --replace    # 按依赖顺序 DROP 核心表后整库重建导入
 *    node scripts/restore-d1.mjs <备份.sql> --yes        # 跳过交互确认（CI / 非交互终端）
 *  数据库名默认取 apps/api/wrangler.toml 的 database_name（缺省 freeidx）。
 *
 * 恢复模式（二选一，默认 data-only）：
 *  - --data-only（默认）：过滤掉备份里的 CREATE TABLE / CREATE INDEX 等建对象语句，
 *    只保留 INSERT 并改写为 INSERT OR REPLACE。目标库必须已有同结构表；
 *    这是"默认备份含 CREATE TABLE、直接导入必撞 already exists"的实际可用路径。
 *  - --replace：按依赖顺序先 DROP 备份中出现的表（叶子表优先），再把原始备份整库导入
 *    （CREATE TABLE + INSERT）。适用于需要重建表结构的场景；要求备份含 schema。
 *
 * --dry-run 会：把备份导入一个独立 --persist-to 目录里的临时本地 D1，
 *   导出对象清单与本地终态库比对，并打印核心表行数；全程不带 --remote，行为与旧版一致。
 * 真实恢复会：先打印目标库对象数/行数并要求显式输入 yes（--yes 跳过），
 *   然后按所选模式导入，最后用 SELECT COUNT(*) 与临时库中的备份行数逐一核对，不一致即失败退出。
 *  ⚠️ 恢复会覆盖/插入数据，执行前请确认已备份当前库（见 docs/BACKUP_RESTORE.md）。
 */
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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

const argv = process.argv.slice(2);
const dryRun = argv.includes('--dry-run');
const isLocal = argv.includes('--local');
const dataOnly = argv.includes('--data-only');
const replace = argv.includes('--replace');
const yes = argv.includes('--yes');
const file = argv.find((a) => !a.startsWith('--'));
if (dataOnly && replace) {
  console.error('[restore-d1] --data-only 与 --replace 互斥；默认即为 data-only，无需显式指定');
  process.exit(1);
}
if (!file) {
  console.error('[restore-d1] 用法：node scripts/restore-d1.mjs <备份.sql> [--dry-run] [--local] [--data-only|--replace] [--yes]');
  process.exit(1);
}
const abs = resolve(root, file);
if (!existsSync(abs)) {
  console.error(`[restore-d1] 备份文件不存在：${abs}`);
  process.exit(1);
}

const bin = join(apiDir, 'node_modules', '.bin', process.platform === 'win32' ? 'wrangler.cmd' : 'wrangler');
const isWin = process.platform === 'win32';
const probeDir = join(tmpdir(), `freeidx-restore-probe-${process.pid}`);
const workDir = join(tmpdir(), `freeidx-restore-data-${process.pid}`);
const INVENTORY_SQL = "SELECT type, name FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name";
/** FTS5 external-content 虚表：数据存于主表（bbs_thread/bbs_post），恢复后须 rebuild 重建索引。 */
const FTS_TABLES = ['ft_thread', 'ft_post'];

/**
 * 检测库内存在的 FTS5 虚表并返回表名。
 * scope: '--local' | '--remote'；persistDir 仅 --local 演练库用。
 */
function ftsTablesOf(scope, persistDir) {
  const args = ['d1', 'execute', dbName, scope, '--json'];
  if (persistDir) args.push('--persist-to', persistDir);
  const sql = "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('ft_thread','ft_post')";
  const rows = wrangler([...args, '--command', sql], { json: true })[0]?.results ?? [];
  return rows.map((r) => String(r.name)).filter((n) => FTS_TABLES.includes(n));
}

/**
 * 重建 FTS5 索引：INSERT INTO ft_*(ft_*) VALUES('rebuild') 从主表全量重建 external-content 索引。
 * 必要性：--replace 模式下备份的 FTS 触发器 DDL 在 INSERT 之后才执行，导入主表数据时触发器不存在→索引空；
 *         data-only 模式目标库触发器虽在，但存量索引可能与恢复数据漂移。故两模式导入后都 rebuild（幂等、不动主表）。
 * 目标库无 FTS 虚表（老库/--no-schema 演练空库）时安全跳过。
 */
function rebuildFts(scope, persistDir) {
  const names = ftsTablesOf(scope, persistDir);
  if (!names.length) {
    console.log('[restore-d1] 目标库无 FTS5 虚表，跳过索引重建');
    return [];
  }
  const stmts = names.map((n) => `INSERT INTO ${n}(${n}) VALUES('rebuild');`).join(' ');
  const base = ['d1', 'execute', dbName, scope];
  if (persistDir) base.push('--persist-to', persistDir);
  wrangler([...base, '--command', stmts, '-y']);
  console.log(`[restore-d1] FTS5 索引已重建：${names.join(', ')}（从主表重建，external-content）`);
  return names;
}

/**
 * 校验/演练覆盖的表：以 apps/api/schema.sql 的全部业务表为准（原实现只覆盖 6 张）。
 * 只比对"备份与当前库都存在"的表；缺失表自动跳过，适配只备份部分表的场景。
 */
const CORE_TABLES = [
  'bbs_ad_slot', 'bbs_admin_action_audit', 'bbs_ai_audit', 'bbs_announcement', 'bbs_attach',
  'bbs_block', 'bbs_cache', 'bbs_card', 'bbs_checkin', 'bbs_client_metric', 'bbs_collection',
  'bbs_config_audit', 'bbs_edge_metric', 'bbs_email_code', 'bbs_favorite', 'bbs_favorite_group',
  'bbs_follow', 'bbs_forum', 'bbs_forum_access', 'bbs_group', 'bbs_kv', 'bbs_like',
  'bbs_mcp_audit', 'bbs_mcp_token', 'bbs_modlog', 'bbs_mypost', 'bbs_mythread', 'bbs_notice',
  'bbs_order', 'bbs_paylist', 'bbs_pm_conversation', 'bbs_point_log', 'bbs_post', 'bbs_post_like',
  'bbs_queue', 'bbs_rate_counter', 'bbs_report', 'bbs_runtime', 'bbs_sensitive_hit',
  'bbs_sensitive_word', 'bbs_session', 'bbs_slow_query', 'bbs_staff_role', 'bbs_table_day',
  'bbs_thread', 'bbs_thread_top', 'bbs_user', 'bbs_user_ban', 'bbs_user_draft',
  'bbs_user_draft_history', 'bbs_user_pay', 'bbs_v_apply', 'bbs_vip_plan', 'bbs_visit_stat',
];

/** --replace 的 DROP 顺序：叶子/引用表在前，父表（user/forum/group/thread）在后。 */
const DROP_ORDER = [
  'bbs_post_like', 'bbs_like', 'bbs_favorite', 'bbs_favorite_group', 'bbs_follow',
  'bbs_pm_conversation', 'bbs_notice', 'bbs_user_draft_history', 'bbs_user_draft',
  'bbs_collection', 'bbs_report', 'bbs_block', 'bbs_user_ban', 'bbs_v_apply',
  'bbs_client_metric', 'bbs_edge_metric', 'bbs_slow_query', 'bbs_ai_audit', 'bbs_mcp_audit',
  'bbs_admin_action_audit', 'bbs_config_audit', 'bbs_modlog', 'bbs_point_log',
  'bbs_sensitive_hit', 'bbs_sensitive_word', 'bbs_staff_role', 'bbs_visit_stat', 'bbs_table_day',
  'bbs_checkin', 'bbs_card', 'bbs_order', 'bbs_paylist', 'bbs_user_pay', 'bbs_vip_plan',
  'bbs_ad_slot', 'bbs_announcement', 'bbs_attach', 'bbs_email_code', 'bbs_queue',
  'bbs_rate_counter', 'bbs_session', 'bbs_cache', 'bbs_kv', 'bbs_runtime', 'bbs_post',
  'bbs_thread_top', 'bbs_thread', 'bbs_forum_access', 'bbs_forum', 'bbs_group', 'bbs_user',
  'bbs_mcp_token', 'bbs_mypost', 'bbs_mythread',
];

function wrangler(args, { json = false } = {}) {
  // Windows 走 shell 调 .cmd，含空格的参数（SQL）必须自行加引号，否则被 cmd 拆成多个参数。
  const shellArgs = isWin ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args;
  const r = spawnSync(bin, shellArgs, {
    cwd: apiDir,
    encoding: 'utf8',
    shell: isWin,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0) {
    console.error(`[restore-d1] wrangler 失败（退出码 ${r.status}）：${args.slice(0, 4).join(' ')}`);
    const detail = [r.stdout, r.stderr].filter(Boolean).join('\n').trim().split('\n').slice(-6).join('\n');
    if (detail) console.error(detail);
    process.exit(r.status ?? 1);
  }
  if (!json) return r.stdout;
  const start = r.stdout.indexOf('[');
  if (start < 0) {
    console.error('[restore-d1] wrangler --json 未返回 JSON 数组');
    process.exit(2);
  }
  try {
    return JSON.parse(r.stdout.slice(start));
  } catch {
    console.error('[restore-d1] 解析 wrangler --json 输出失败');
    process.exit(2);
  }
}

/** 按分号切分 SQL，但跳过引号内的分号（帖子正文里常有 ';'，朴素 split 会切断语句）。 */
function splitStatements(sql) {
  const out = [];
  let cur = '';
  let quote = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      cur += ch;
      if (ch === quote) {
        if (sql[i + 1] === quote) cur += sql[++i]; // SQL 转义引号 ''
        else quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      cur += ch;
      continue;
    }
    if (ch === ';') {
      out.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** data-only：去掉所有非 INSERT 语句，并把 INSERT INTO 改写为 INSERT OR REPLACE INTO。 */
function buildDataOnlySql(raw) {
  const inserts = splitStatements(raw)
    .map((s) =>
      s
        .split('\n')
        .filter((line) => !line.trimStart().startsWith('--'))
        .join('\n')
        .trim(),
    )
    .filter((s) => /^INSERT\s+INTO\s+/i.test(s))
    .map((s) => s.replace(/^INSERT\s+INTO\s+/i, 'INSERT OR REPLACE INTO ') + ';');
  if (!inserts.length) {
    throw new Error('备份里没有 INSERT 语句，data-only 模式无法恢复（请检查备份文件）');
  }
  return inserts.join('\n');
}

/** replace：按依赖顺序 DROP 备份中出现的表（未知表视为叶子，先删）。 */
function buildDropSql(inventory) {
  /* FTS5 虚表与其 shadow 表（ft_thread/ft_post + *_data/_idx/_content/_docsize/_config）
   * 在 D1 里 DROP 会触发 SQLITE_AUTH（内部表受保护）。它们不参与 DROP：
   * 虚表结构由备份的 CREATE VIRTUAL TABLE IF NOT EXISTS 复用，索引最后由 rebuildFts() 从主表重建。 */
  const names = inventory
    .filter((r) => r.type === 'table')
    .map((r) => r.name)
    /* 排除两类内部表：① FTS5 虚表/shadow（DROP 触发 SQLITE_AUTH，靠 rebuild 重建）；
     * ② sqlite_sequence / _cf_METADATA 等 SQLite/D1 系统表（同样禁止 DROP）。
     * 这些表由 D1 自动管理，DROP 业务表时会自动处理，不能也不需显式删。 */
    .filter((n) => !n.startsWith('ft_') && !n.startsWith('sqlite_') && !n.startsWith('_cf_'));
  const rank = (n) => {
    const i = DROP_ORDER.indexOf(n);
    return i < 0 ? -1 : i;
  };
  const sorted = names.sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  // 表名来自 sqlite_master，均为已知标识符；不加双引号，避免 Windows shell 传参时引号嵌套被拆。
  return sorted.map((n) => `DROP TABLE IF EXISTS ${n};`).join(' ');
}

/** 写入临时 SQL 文件（不放进仓库，避免污染工作树）；调用方负责清理 workDir。 */
function tempSqlFile(name, sql) {
  mkdirSync(workDir, { recursive: true });
  const p = join(workDir, name);
  writeFileSync(p, sql, 'utf8');
  return p;
}

/** 演练库：独立 persist-to 目录，导入备份后导出对象清单与核心表行数。 */
function probeBackup() {
  mkdirSync(probeDir, { recursive: true });
  const base = ['d1', 'execute', dbName, '--local', '--persist-to', probeDir];
  wrangler([...base, '--file', abs, '-y']);
  /* FTS5：备份导入后演练库若有虚表，rebuild 一次以验证 FTS DDL 生效且索引可从主表重建。 */
  const ftsTables = rebuildFts('--local', probeDir);
  const inventory = wrangler([...base, '--json', '--command', INVENTORY_SQL], { json: true })[0]?.results ?? [];
  return { inventory, counts: probeCounts(base, inventory), ftsTables };
}

/** 库对象清单（演练基线 / 真实恢复前的目标库快照；scope 为 --local 或 --remote）。 */
function inventoryOf(scope, persistDir) {
  const args = ['d1', 'execute', dbName, scope, '--json'];
  if (persistDir) args.push('--persist-to', persistDir);
  return wrangler([...args, '--command', INVENTORY_SQL], { json: true })[0]?.results ?? [];
}

function probeCounts(base, inventory) {
  const tables = inventory
    .filter((r) => r.type === 'table' && CORE_TABLES.includes(r.name))
    .map((r) => r.name);
  const counts = {};
  if (tables.length) {
    // wrangler --json 对换行分隔的多语句只返回最后一个结果集，必须用 "; " 拼接。
    const sql = tables.map((t) => `SELECT COUNT(*) AS n FROM ${t};`).join(' ');
    const sets = wrangler([...base, '--json', '--command', sql], { json: true });
    tables.forEach((t, i) => {
      counts[t] = sets[i]?.results?.[0]?.n ?? null;
    });
  }
  return counts;
}

function countTables(scope) {
  const base = ['d1', 'execute', dbName, scope];
  // 先探测哪些表存在，避免对缺表的库直接报 SQL 错误。
  const inv = wrangler([...base, '--json', '--command', INVENTORY_SQL], { json: true })[0]?.results ?? [];
  return probeCounts(base, inv);
}

function printInventoryDiff(probe, baseline) {
  const key = (r) => `${r.type}:${r.name}`;
  const a = new Set(probe.inventory.map(key));
  const b = new Set(baseline.map(key));
  const added = [...a].filter((k) => !b.has(k)).sort();
  const removed = [...b].filter((k) => !a.has(k)).sort();
  console.log(`[restore-d1] 演练对象清单：备份 ${a.size} 个 / 本地基线 ${b.size} 个`);
  for (const k of added) console.log(`  + 备份有、基线无：${k.replace(':', ' ')}`);
  for (const k of removed) console.log(`  - 基线有、备份无：${k.replace(':', ' ')}`);
  const baselineCounts = countTables('--local');
  for (const t of CORE_TABLES) {
    if (probe.counts[t] === undefined && baselineCounts[t] === undefined) continue;
    console.log(`  ${t}: 备份 ${probe.counts[t] ?? '-'} 行 / 本地基线 ${baselineCounts[t] ?? '-'} 行`);
  }
  if (probe.ftsTables?.length) {
    console.log(`  FTS5 虚表：${probe.ftsTables.join(', ')}（演练库 rebuild 成功，恢复后将自动重建索引）`);
  } else {
    console.log('  FTS5 虚表：备份不含 FTS 结构（旧版备份或 --no-fts），恢复后搜索索引不重建');
  }
}

/** 真实恢复前：没有近 24h 的备份就告警（仍然继续，由操作者决定是否中止）。 */
function warnIfNoRecentBackup() {
  const dir = join(root, 'backups', 'd1');
  if (!existsSync(dir)) {
    console.warn('[restore-d1] 警告：未找到 backups/d1 目录，当前库没有可回滚的备份；建议先运行 node scripts/backup-d1.mjs');
    return;
  }
  const cutoff = Date.now() - 24 * 60 * 60 * 1000;
  const recent = readdirSync(dir)
    .filter((n) => n.startsWith(`${dbName}-`) && n.endsWith('.sql'))
    .filter((n) => {
      try {
        return statSync(join(dir, n)).mtimeMs >= cutoff;
      } catch {
        return false;
      }
    });
  if (!recent.length) {
    console.warn('[restore-d1] 警告：最近 24 小时没有本库的备份，恢复前请先运行 node scripts/backup-d1.mjs');
  } else {
    console.log(`[restore-d1] 近期备份 ${recent.length} 份（最新：${recent.sort().at(-1)}）`);
  }
}

/** 打印目标库现状（对象数 + 各表行数），供操作者在覆盖前判断。 */
function printTargetState(scope, label) {
  const inv = inventoryOf(scope);
  const tables = inv.filter((r) => r.type === 'table').map((r) => r.name);
  const counts = countTables(scope);
  console.log(`[restore-d1] ${label}：对象 ${inv.length} 个（其中表 ${tables.length} 张）`);
  for (const t of CORE_TABLES) {
    if (counts[t] === undefined) continue;
    console.log(`    ${t}: ${counts[t]} 行`);
  }
  return { inv, tables, counts };
}

/** 显式确认；非交互终端必须传 --yes，绝不"默认同意"。 */
async function confirmRestore() {
  if (yes) {
    console.log('[restore-d1] --yes 已指定，跳过交互确认');
    return;
  }
  if (!process.stdin.isTTY) {
    console.error('[restore-d1] 非交互终端：真实恢复必须显式传 --yes（已拒绝默认执行）');
    process.exit(4);
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await new Promise((res) => rl.question('[restore-d1] 确认覆盖目标库？输入 yes 继续：', res));
  rl.close();
  if (String(answer).trim().toLowerCase() !== 'yes') {
    console.error('[restore-d1] 已取消，未写入目标库');
    process.exit(5);
  }
}

async function main() {
  const mode = replace ? 'replace' : 'data-only';
  console.log(
    `[restore-d1] ${dbName} <- ${abs} (${mode}${dryRun ? '，dry-run，仅本地临时库' : isLocal ? '，local' : '，remote'})`,
  );
  let probe = null;
  try {
    probe = probeBackup();
    console.log(`[restore-d1] 备份演练导入成功（对象 ${probe.inventory.length} 个）`);
  } catch (err) {
    // 数据型备份（--no-schema）在空库里导入会失败：不阻断恢复，但失去行数比对基线。
    console.warn(`[restore-d1] 警告：备份无法导入临时库，跳过恢复后行数比对。原因：${err instanceof Error ? err.message : err}`);
  }

  if (dryRun) {
    printInventoryDiff(probe ?? { inventory: [], counts: {}, ftsTables: [] }, localInventory());
    console.log('[restore-d1] 演练结束：未对远端或本地业务库做任何写入');
    return;
  }

  const scope = isLocal ? '--local' : '--remote';
  warnIfNoRecentBackup();
  printTargetState(scope, `目标库现状（${scope === '--remote' ? '远端' : '本地'}）`);
  await confirmRestore();

  if (replace) {
    if (!probe?.inventory?.length) {
      console.error('[restore-d1] --replace 要求备份含 CREATE TABLE（建表语句）；当前备份无法解析对象清单，已中止');
      process.exit(6);
    }
    const dropSql = buildDropSql(probe.inventory);
    console.log(`[restore-d1] --replace：按依赖顺序 DROP ${probe.inventory.filter((r) => r.type === 'table').length} 张表`);
    wrangler(['d1', 'execute', dbName, '--command', dropSql, '-y', scope]);
    // DROP 后导入原始备份（含 CREATE TABLE），重建结构 + 数据。
    wrangler(['d1', 'execute', dbName, '--file', abs, '-y', scope]);
  } else {
    // 默认 data-only：过滤建对象语句 + INSERT OR REPLACE，兼容"目标库已有同表"的常见灾备场景。
    const raw = readFileSync(abs, 'utf8');
    const dataSql = buildDataOnlySql(raw);
    const tmp = tempSqlFile('data-only.sql', dataSql);
    console.log(`[restore-d1] data-only：导入 ${dataSql.split('\n').length} 条 INSERT OR REPLACE`);
    wrangler(['d1', 'execute', dbName, '--file', tmp, '-y', scope]);
  }
  /* FTS5：两种模式导入后都重建索引。--replace 时触发器 DDL 在 INSERT 之后才建，索引必空；
   * data-only 时目标库触发器虽在，但存量索引可能与恢复数据漂移。rebuild 幂等且不动主表。 */
  rebuildFts(scope);

  console.log('[restore-d1] 导入完成，开始 SELECT COUNT(*) 校验…');

  const after = countTables(scope);
  for (const t of CORE_TABLES) {
    if (probe?.counts?.[t] === undefined) continue;
    const expected = probe.counts[t];
    const actual = after[t];
    console.log(`  ${t}: ${actual ?? '-'} 行（备份 ${expected} 行）`);
    if (actual !== expected) {
      console.error(`[restore-d1] 校验失败：${t} 行数与备份不一致（${actual} != ${expected}）`);
      process.exit(3);
    }
  }
  console.log('[restore-d1] 完成，行数校验通过');
}

/** 本地终态库的对象清单（演练基线；不连远端）。 */
function localInventory() {
  return inventoryOf('--local');
}

try {
  await main();
} finally {
  for (const d of [probeDir, workDir]) {
    if (!existsSync(d)) continue;
    try {
      rmSync(d, { recursive: true, force: true });
    } catch (err) {
      console.warn(`[restore-d1] 临时目录清理失败：${d}（${err instanceof Error ? err.message : err}）`);
    }
  }
}
