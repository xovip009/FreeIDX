/**
 * D1 schema 快照工具（迁移保留增量历史，终态以 schema.sql 为唯一可读事实源）。
 *
 * 防的是「迁移文件都对、终态却悄悄漂移」：
 *  1. 新增迁移漏了某条热路径索引（0021/0022 就是这样漏掉 bbs_favorite 的 tid 查询）；
 *  2. 有人直接改本地/远端库，迁移文件与真实结构不再一致；
 *  3. 迁移被合并或重排后，新装库与老库结构分叉——CI 只跑新装库，天然测不出这种分叉。
 *
 * 用法：
 *   node scripts/schema.mjs dump         # 由本地终态库导出 schema.sql（改完迁移就重跑并提交）
 *   node scripts/schema.mjs check        # CI 门禁：schema.sql 与迁移产出必须逐对象一致
 *   node scripts/schema.mjs check-remote # 部署门禁：schema.sql 与远端库 sqlite_master 必须一致
 *                                        # （在 apps/api 目录下执行，走 CLOUDFLARE_API_TOKEN）
 *
 * 前置：本地库需先应用全部迁移（pnpm db:apply），否则 check 会把「尚未应用的迁移」误报成漂移。
 *
 * 导出走 sqlite_master 而不是 `d1 export --no-data`：库里有 FTS5 虚表时后者会报
 * `D1 Export error: cannot export databases with Virtual Tables (fts5)`，而 sqlite_master
 * 查询在本地与远端口径一致，且拿到的是迁移应用后的真实终态，不是手写的文本。
 */
import { execSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const API_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SNAPSHOT = join(API_ROOT, 'schema.sql');

/**
 * D1 / SQLite 内部表不进快照。
 * 刻意用黑名单而非 `bbs_` 前缀白名单：将来加任何前缀的业务表都不会被静默漏掉。
 */
const INTERNAL = new Set([
  'd1_migrations',
  '_cf_KV',
  '_cf_METADATA',
  'sqlite_sequence',
  'sqlite_stat1',
]);

/** FTS5 虚表（migration 0045 的 ft_thread / ft_post）及其影子表由 SQLite 引擎维护，不是业务对象。 */
const isInternal = (name) =>
  INTERNAL.has(name) || /^ft_[A-Za-z0-9_]+(?:_(?:data|idx|content|docsize|config))?$/.test(name);

const RE_TABLE = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?("[^"]+"|[\w$]+)/i;
const RE_INDEX = /^CREATE\s+(?:UNIQUE\s+)?INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?("[^"]+"|[\w$]+)/i;
const RE_STMT = /^CREATE\s+(?:UNIQUE\s+)?(?:TABLE|INDEX)\b/i;
const SQLITE_MASTER =
  'SELECT type, name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name';

const byName = (a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
/**
 * 比较用的归一化：除了压空白，还要规范标点两侧空格。
 * 原因：SQLite 对 ALTER TABLE ADD COLUMN 的表会留下 `DEFAULT 0\n, gid ...` 这种
 * 「逗号在行首」的原文，而快照渲染成 `DEFAULT 0,\n  gid ...`，纯粹靠压空白对不齐。
 */
const normalize = (sql) =>
  sql
    .replace(/\s+/g, ' ')
    .replace(/\s*,\s*/g, ', ')
    .replace(/\s*\(\s*/g, '(')
    .replace(/\s*\)\s*/g, ')')
    .replace(/\s*;\s*$/, ';')
    .trim();

function run(args) {
  try {
    return execSync(`npx ${args}`, {
      cwd: API_ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, WRANGLER_SEND_METRICS: 'false', CI: '1' },
    });
  } catch (err) {
    console.error(`命令失败：npx ${args}`);
    console.error([err.stdout, err.stderr].filter(Boolean).join('\n').trim());
    process.exit(1);
  }
}

/**
 * 由 D1 库查询 sqlite_master，取出全部 CREATE TABLE / CREATE INDEX 的原文并解析成对象列表。
 * remote=true 时查远端库（部署后验收用），否则查本地库（CI / 开发用）。
 */
function exportObjects({ remote = false } = {}) {
  const scope = remote ? '--remote' : '--local';
  const out = run(`wrangler d1 execute freeidx ${scope} --json --command="${SQLITE_MASTER}"`);
  let rows;
  try {
    rows = JSON.parse(out)[0]?.results ?? [];
  } catch {
    console.error('解析 sqlite_master 查询输出失败（wrangler --json 输出格式变化？）');
    process.exit(1);
  }
  const objects = [];
  for (const row of rows) {
    if ((row.type !== 'table' && row.type !== 'index') || typeof row.sql !== 'string') continue;
    const name = String(row.name).replace(/"/g, '');
    if (isInternal(name)) continue;
    const text = `${row.sql.trim()};`;
    objects.push({ kind: row.type, name, text, body: normalize(text) });
  }
  return objects.sort(byName);
}

/**
 * 按行首 CREATE 切块解析快照文件。导出文件里每条语句都从行首 CREATE 开始，
 * 且 CREATE TABLE 的括号体内不含「行首 CREATE」，切开是安全的。
 */
function parseObjects(raw) {
  const objects = [];
  for (const chunk of raw.split(/^(?=CREATE\s)/m)) {
    // 只剥离语句「尾部」的整行注释（schema.sql 的段标题 -- ===== 索引 ===== 会粘在上一条
    // 语句后面）。不能无差别过滤所有 -- 行：部分迁移的 CREATE TABLE 体内本身带注释行，
    // 滤掉会把紧随其后的列名一起吞掉，造成假漂移。
    const lines = chunk.split('\n');
    while (lines.length) {
      const last = lines[lines.length - 1];
      if (!last.trim() || /^\s*--/.test(last)) lines.pop();
      else break;
    }
    const text = lines.join('\n').trim();
    if (!text) continue;
    const head = text.split('\n', 1)[0];
    let kind;
    let name;
    let m;
    if ((m = RE_TABLE.exec(head))) kind = 'table';
    else if ((m = RE_INDEX.exec(head))) kind = 'index';
    else continue; // 非 CREATE 语句由 assertSnapshotHygiene 拦下
    name = m[1].replace(/"/g, '');
    if (isInternal(name)) continue;
    objects.push({ kind, name, text, body: normalize(text) });
  }
  return objects.sort(byName);
}

/** 快照必须只由 CREATE TABLE / CREATE INDEX 组成：裸 ALTER / DELETE 等说明是手改的，不是 dump 产物。 */
function assertSnapshotHygiene(raw) {
  const cleaned = raw.split('\n').filter((line) => !/^\s*--/.test(line)).join('\n');
  const offenders = [];
  for (const stmt of cleaned.split(';')) {
    const text = stmt.trim();
    if (!text || RE_STMT.test(text)) continue;
    offenders.push(text.split('\n', 1)[0].trim().slice(0, 100));
  }
  if (offenders.length) {
    console.error(
      [
        'schema.sql 含非 CREATE TABLE/INDEX 语句（必须由 db:schema:dump 生成，禁止手工塞入）：',
        ...offenders.map((s) => `  - ${s}`),
        '修复：pnpm --filter @freeidx/api db:apply && pnpm --filter @freeidx/api db:schema:dump',
      ].join('\n'),
    );
    process.exit(1);
  }
}

/** 头部与分节的对象统计必须等于实际解析数量，防止「改了对象却忘了改统计」。 */
function assertHeaderCounts(raw, expected) {
  const tables = expected.filter((o) => o.kind === 'table').length;
  const indexes = expected.length - tables;
  const m = /^--\s*对象统计：(\d+)\s*表\s*\/\s*(\d+)\s*索引\s*$/m.exec(raw);
  const sectionT = /^--\s*=====\s*表（(\d+)）=====\s*$/m.exec(raw);
  const sectionI = /^--\s*=====\s*索引（(\d+)）=====\s*$/m.exec(raw);
  const problems = [];
  if (!m || Number(m[1]) !== tables || Number(m[2]) !== indexes) {
    problems.push(`头部「对象统计」写的是 ${m ? `${m[1]} 表 / ${m[2]} 索引` : '缺失'}，实际为 ${tables} 表 / ${indexes} 索引`);
  }
  if (!sectionT || Number(sectionT[1]) !== tables) {
    problems.push(`表分节标题写的是 ${sectionT?.[1] ?? '缺失'}，实际为 ${tables}`);
  }
  if (!sectionI || Number(sectionI[1]) !== indexes) {
    problems.push(`索引分节标题写的是 ${sectionI?.[1] ?? '缺失'}，实际为 ${indexes}`);
  }
  if (problems.length) {
    console.error(`schema.sql 对象统计不一致：\n${problems.map((p) => `  - ${p}`).join('\n')}\n修复：pnpm --filter @freeidx/api db:schema:dump`);
    process.exit(1);
  }
}

/** 按括号深度切分（只切顶层逗号），保留内部 `PRIMARY KEY (a, b)` 等结构。 */
function splitTopLevel(body) {
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of body) {
    if (ch === '(') depth += 1;
    else if (ch === ')') depth -= 1;
    if (ch === ',' && depth === 0) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  return parts;
}

function bodyOf(createTable) {
  const open = createTable.indexOf('(');
  const close = createTable.lastIndexOf(')');
  if (open < 0 || close < 0) return null;
  return createTable.slice(open + 1, close);
}

/** CREATE TABLE 的顶层列名（跳过表级约束）；用于把「定义变化」细化为「加了哪些列」。 */
function columnsOf(createTable) {
  const body = bodyOf(createTable);
  if (body === null) return [];
  return splitTopLevel(body)
    .map((p) =>
      p
        .split('\n')
        .filter((line) => !/^\s*--/.test(line))
        .join(' ')
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .filter(Boolean)
    .filter((p) => !/^(CONSTRAINT|PRIMARY\s+KEY|UNIQUE|CHECK|FOREIGN\s+KEY)\b/i.test(p))
    .map((p) => p.split(' ')[0].replace(/"/g, ''));
}

/**
 * 把 CREATE TABLE 重排成「每列一行」。
 * 必要性：ALTER TABLE ADD COLUMN 追加的列被 SQLite 挤在同一行，直接导出几乎无法阅读。
 * 安全性：check 比较用空白归一化后的文本，重排不影响比对结果。
 */
function formatTable(text) {
  const body = bodyOf(text);
  if (body === null) return text;
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  const head = text.slice(0, open).trim();
  const tail = text.slice(close + 1).trim() || ';';
  // 保留列定义内部的注释行：压成单行会让解析端把 `--` 误当列名，丢掉后面的真实列。
  const items = splitTopLevel(body)
    .map((p) =>
      p
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean)
        .map((line) => `  ${line}`)
        .join('\n'),
    )
    .filter(Boolean);
  return `${head} (\n${items.join(',\n')}\n)${tail}`;
}

function renderHeader(tables, indexes) {
  return `-- FreeIDX 终态 schema 快照 —— 自动生成，请勿手工编辑
--
-- 生成：pnpm --filter @freeidx/api db:schema:dump
-- 校验：pnpm --filter @freeidx/api db:schema:check（CI 门禁，不一致即红）
--       cd apps/api && node scripts/schema.mjs check-remote（部署后远端验收）
--
-- 来源：migrations/*.sql 全量应用后的本地 D1 库（sqlite_master 导出，无数据）
-- 用途：唯一可读的终态事实源。migrations/ 保留为增量历史与升级路径，
--       本文件只描述「全部应用完之后长什么样」，方便零 JOIN 地看懂全库结构。
--
-- 改完迁移后若 check 报「新增/缺失/定义变化」，说明本文件没同步：
--   pnpm --filter @freeidx/api db:apply && pnpm --filter @freeidx/api db:schema:dump
-- 并把 migrations/ 与 schema.sql 一起提交。
--
-- 对象统计：${tables.length} 表 / ${indexes.length} 索引
`;
}

function render(snapshotObjects) {
  const tables = snapshotObjects.filter((o) => o.kind === 'table').sort(byName);
  const indexes = snapshotObjects.filter((o) => o.kind === 'index').sort(byName);
  const blocks = [renderHeader(tables, indexes)];

  blocks.push(`-- ===== 表（${tables.length}）=====`);
  for (const t of tables) blocks.push(`${formatTable(t.text)}\n`);

  blocks.push(`-- ===== 索引（${indexes.length}）=====`);
  for (const i of indexes) blocks.push(`${i.text}\n`);

  return blocks.join('\n');
}

function assertNotPending() {
  const out = run('wrangler d1 migrations list freeidx --local');
  if (/Migrations to be applied/i.test(out)) {
    console.error('本地库还有未应用的迁移，先执行：pnpm --filter @freeidx/api db:apply');
    process.exit(1);
  }
}

function dump() {
  assertNotPending();
  const objects = exportObjects();
  const tables = objects.filter((o) => o.kind === 'table');
  if (tables.length === 0) {
    console.error('导出结果为空：本地库未建表？先执行 pnpm --filter @freeidx/api db:apply');
    process.exit(1);
  }
  writeFileSync(SNAPSHOT, render(objects), 'utf8');
  const indexes = objects.length - tables.length;
  console.log(`已写入 ${SNAPSHOT}（${tables.length} 表 / ${indexes} 索引）`);
}

function buildDiff(actual, expected) {
  const actualMap = new Map(actual.map((o) => [`${o.kind}:${o.name}`, o]));
  const expectedMap = new Map(expected.map((o) => [`${o.kind}:${o.name}`, o]));

  const added = [...actualMap.keys()].filter((k) => !expectedMap.has(k)).sort();
  const removed = [...expectedMap.keys()].filter((k) => !actualMap.has(k)).sort();
  const changed = [];

  for (const [key, now] of actualMap) {
    const before = expectedMap.get(key);
    if (!before || before.body === now.body) continue;
    if (now.kind === 'table') {
      const a = columnsOf(before.text);
      const b = columnsOf(now.text);
      const plus = b.filter((c) => !a.includes(c));
      const minus = a.filter((c) => !b.includes(c));
      if (plus.length || minus.length) {
        changed.push(
          `${now.name}（表）：${[...plus.map((c) => `+${c}`), ...minus.map((c) => `-${c}`)].join(', ')}`,
        );
        continue;
      }
    }
    changed.push(`${now.name}（${now.kind === 'table' ? '表' : '索引'}）：定义文本不同`);
  }
  return { added, removed, changed };
}

function reportDiff(diff, actual, scope) {
  const { added, removed, changed } = diff;
  const tables = actual.filter((o) => o.kind === 'table').length;
  if (!added.length && !removed.length && !changed.length) {
    console.log(`schema.sql 与${scope}终态一致（${tables} 表 / ${actual.length - tables} 索引）`);
    return;
  }

  const lines = ['', `schema.sql 与${scope}终态不一致：`, ''];
  if (added.length) {
    lines.push('  库里新增、schema.sql 缺失：');
    for (const k of added) lines.push(`    + ${k.replace(':', ' ')}`);
    lines.push('');
  }
  if (removed.length) {
    lines.push('  schema.sql 有、库里已不存在：');
    for (const k of removed) lines.push(`    - ${k.replace(':', ' ')}`);
    lines.push('');
  }
  if (changed.length) {
    lines.push('  定义变化：');
    for (const c of changed) lines.push(`    ~ ${c}`);
    lines.push('');
  }
  lines.push('修复：pnpm --filter @freeidx/api db:schema:dump 后把 schema.sql 与迁移一起提交。');
  console.error(lines.join('\n'));
  process.exit(1);
}

function loadExpected() {
  if (!existsSync(SNAPSHOT)) {
    console.error('缺少 schema.sql：pnpm --filter @freeidx/api db:schema:dump 后提交');
    process.exit(1);
  }
  const raw = readFileSync(SNAPSHOT, 'utf8');
  assertSnapshotHygiene(raw);
  const expected = parseObjects(raw);
  assertHeaderCounts(raw, expected);
  return expected;
}

function check() {
  assertNotPending();
  const expected = loadExpected();
  const actual = exportObjects();
  if (actual.length === 0) {
    console.error('导出结果为空：本地库未建表？先执行 pnpm --filter @freeidx/api db:apply');
    process.exit(1);
  }
  reportDiff(buildDiff(actual, expected), actual, '本地迁移');
}

function checkRemote() {
  const expected = loadExpected();
  const actual = exportObjects({ remote: true });
  if (actual.length === 0) {
    console.error('远端导出结果为空：远端库未建表？先应用迁移');
    process.exit(1);
  }
  reportDiff(buildDiff(actual, expected), actual, '远端');
}

const command = process.argv[2];
if (command === 'dump') dump();
else if (command === 'check') check();
else if (command === 'check-remote') checkRemote();
else {
  console.error('用法：node scripts/schema.mjs <dump|check|check-remote>');
  process.exit(1);
}
