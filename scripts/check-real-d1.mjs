#!/usr/bin/env node
/**
 * 真实本地 D1 业务 SQL 校验（E4）：把应用里实际使用的核心 SQL 在 SQLite(miniflare D1) 上真实执行，
 * 断言列名与语法正确。此前 CI 只跑正则 mock 的单测，列名拼错要到生产才暴露。
 *
 *   node scripts/check-real-d1.mjs          # 项目根目录执行
 *   pnpm --filter @freeidx/api db:sql:check # 等价 npm script（CI 用）
 *
 * 流程：独立临时 --persist-to 目录 → wrangler d1 migrations apply --local（与 CI dry-run 同一套迁移）
 *   → 逐条执行夹具 + 业务 SQL（--json）→ 断言结果集列名/值 → 清理临时目录。
 * 不使用 --remote，不碰线上库；Windows 与 Linux 均走 apps/api/node_modules/.bin/wrangler。
 */
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const apiDir = join(root, 'apps', 'api');
const isWin = process.platform === 'win32';
const bin = join(apiDir, 'node_modules', '.bin', isWin ? 'wrangler.cmd' : 'wrangler');
const dbName = 'freeidx';
const persistDir = join(tmpdir(), `freeidx-sql-check-${process.pid}`);

/* 与 src/core/db/columns.ts 同源的显式投影；故意在脚本里重写一份，
   这样源码里的列清单改了而表结构没跟上时，这里会真实执行并报错。 */
const T = 'bbs_thread';
const THREAD_LIST_COLS =
  'tid,fid,top,digest,closed,uid,username,avatar,subject,posts,views,images,files,lastpid,lastuid,lastusername,create_date,last_date,ok,content_buy,content_buy_type,tags,image_urls,summary,lang';
const USER_SESSION_COLS =
  'uid,gid,password,salt,token_version,avatar,username,email,ok,ban_scope,ban_until,ban_reason';

function wrangler(args) {
  // Windows 走 shell 调 .cmd；含空格的参数（SQL / 路径）必须自行加引号。
  const shellArgs = isWin ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args;
  const r = spawnSync(bin, shellArgs, {
    cwd: apiDir,
    encoding: 'utf8',
    shell: isWin,
    maxBuffer: 32 * 1024 * 1024,
  });
  if (r.status !== 0) {
    console.error(`[check-real-d1] wrangler 失败（退出码 ${r.status}）：${args.slice(0, 5).join(' ')}`);
    console.error([r.stdout, r.stderr].filter(Boolean).join('\n').trim().split('\n').slice(-10).join('\n'));
    process.exit(r.status ?? 1);
  }
  return r.stdout;
}

/** 执行一条/多条 SQL，返回每个语句的结果集（wrangler --json 按语句顺序返回数组） */
function execute(sql) {
  const out = wrangler([
    'd1',
    'execute',
    dbName,
    '--local',
    '--persist-to',
    persistDir,
    '--json',
    '--command',
    sql.replace(/\s+/g, ' ').trim(),
  ]);
  const start = out.indexOf('[');
  if (start < 0) throw new Error('wrangler --json 未返回数组');
  return JSON.parse(out.slice(start));
}

function assertRow(row, columns, label) {
  if (!row) throw new Error(`${label}：查询未返回任何行`);
  const missing = columns.filter((c) => !(c in row));
  if (missing.length) {
    throw new Error(`${label}：缺少列 ${missing.join(', ')}；实际列 ${Object.keys(row).join(', ')}`);
  }
}

const fixtures = {
  forumUserThread: `
    INSERT OR REPLACE INTO bbs_forum (fid, name, accesson) VALUES (1, 'SQL 校验版块', 1);
    INSERT OR REPLACE INTO bbs_group (gid, name, allowread) VALUES (2, '会员', 1);
    INSERT OR REPLACE INTO bbs_forum_access (fid, gid, allowread, allowthread, allowpost) VALUES (1, 2, 1, 1, 1);
    INSERT OR REPLACE INTO bbs_user (uid, gid, email, username, password, salt) VALUES (1, 2, 'sqlcheck@example.com', 'alice', 'h', 's');
    INSERT OR REPLACE INTO bbs_thread (tid, fid, uid, username, subject, ok, lang) VALUES (1, 1, 1, 'alice', '真实 D1 标题', 1, 'zh-cn');`,
};

/** 核心业务 SQL 用例：来源注释指向真实代码，改 SQL 时请同步这里（这正是本门禁的价值） */
const cases = [
  {
    name: '发帖列表：thread 显式投影 + ok 权限下推',
    source: 'src/modules/thread/routes.ts:228 / src/core/db/columns.ts:17',
    setup: fixtures.forumUserThread,
    sql: `SELECT ${THREAD_LIST_COLS} FROM ${T} WHERE fid IN (1) AND (ok = 1 OR (uid = 1 AND ok <> -2)) ORDER BY tid DESC LIMIT 20`,
    check(sets) {
      const row = sets.at(-1)?.results?.[0];
      assertRow(row, ['tid', 'fid', 'subject', 'lang', 'content_buy_type', 'tags', 'image_urls', 'summary'], this.name);
      if (Number(row.tid) !== 1 || row.subject !== '真实 D1 标题') throw new Error(`${this.name}：返回行不符合预期`);
    },
  },
  {
    name: '登录查询：USER_SESSION_COLS + email 唯一索引',
    source: 'src/modules/auth/routes.ts:353 / src/core/db/columns.ts:44',
    setup: fixtures.forumUserThread,
    sql: `SELECT ${USER_SESSION_COLS} FROM bbs_user WHERE email = 'sqlcheck@example.com'`,
    check(sets) {
      const row = sets.at(-1)?.results?.[0];
      assertRow(row, ['uid', 'gid', 'password', 'salt', 'token_version', 'ban_scope', 'ban_until', 'ban_reason'], this.name);
      if (Number(row.uid) !== 1 || row.email !== 'sqlcheck@example.com') throw new Error(`${this.name}：返回行不符合预期`);
    },
  },
  {
    name: '支付落账：markPaid 状态守卫 UPDATE',
    source: 'src/core/order.ts:321',
    setup: `INSERT OR REPLACE INTO bbs_order (order_no, uid, amount_cents, status, provider) VALUES ('SQL-OD-1', 1, 100, 'pending', 'stripe');`,
    sql: `UPDATE bbs_order SET status = 'paid', paid_date = 1800000000, provider_ref = 'evt_sql_1' WHERE order_no = 'SQL-OD-1' AND status = 'pending'; SELECT status, paid_date, provider_ref FROM bbs_order WHERE order_no = 'SQL-OD-1'`,
    check(sets) {
      const row = sets.at(-1)?.results?.[0];
      assertRow(row, ['status', 'paid_date', 'provider_ref'], this.name);
      if (row.status !== 'paid' || Number(row.paid_date) !== 1800000000) throw new Error(`${this.name}：状态守卫未命中或列值错误`);
    },
  },
  {
    name: '权限过滤：版块矩阵 allowread 双与',
    source: 'src/core/loaders.ts:118 / src/core/access.ts:113',
    setup: fixtures.forumUserThread,
    sql: `SELECT fid, gid, allowread, allowthread, allowpost, allowattach, allowdown FROM bbs_forum_access WHERE fid = 1 AND gid = 2`,
    check(sets) {
      const row = sets.at(-1)?.results?.[0];
      assertRow(row, ['fid', 'gid', 'allowread', 'allowthread', 'allowpost', 'allowattach', 'allowdown'], this.name);
      if (Number(row.allowread) !== 1) throw new Error(`${this.name}：allowread 值错误`);
    },
  },
  {
    name: '统计 UPSERT：bbs_visit_stat 多值 ON CONFLICT',
    source: 'src/modules/stats/routes.ts:24',
    setup: ``,
    sql: `INSERT INTO bbs_visit_stat (scope,bucket,pv,uv) VALUES ('site','total',1,3),('site','20261203',1,2),('/','total',1,1),('/','20261203',1,1) ON CONFLICT(scope,bucket) DO UPDATE SET pv = pv + 1, uv = uv + excluded.uv; INSERT INTO bbs_visit_stat (scope,bucket,pv,uv) VALUES ('site','total',1,5),('site','20261203',1,2),('/','total',1,1),('/','20261203',1,1) ON CONFLICT(scope,bucket) DO UPDATE SET pv = pv + 1, uv = uv + excluded.uv; SELECT scope, bucket, pv, uv FROM bbs_visit_stat ORDER BY scope, bucket`,
    check(sets) {
      const rows = sets.at(-1)?.results ?? [];
      if (rows.length !== 4) throw new Error(`${this.name}：应有 4 行，实际 ${rows.length} 行`);
      assertRow(rows[0], ['scope', 'bucket', 'pv', 'uv'], this.name);
      const site = rows.find((r) => r.scope === 'site' && r.bucket === 'total');
      // 两次 UPSERT：pv 各 +1 → 2；uv = uv + excluded.uv → 3 + 5 = 8
      if (!site || Number(site.pv) !== 2 || Number(site.uv) !== 8) {
        throw new Error(`${this.name}：UPSERT 未累加 pv / 未取 excluded.uv`);
      }
    },
  },
  {
    name: 'MFA KV：过期判定 + REPLACE + DELETE 状态化读写',
    source: 'src/core/auth/mfa.ts:29/36/40',
    setup: `INSERT OR REPLACE INTO bbs_kv (k,v,expiry) VALUES ('mfa:secret:1','BASE32SECRET',1800000000);`,
    // 值用单引号包裹的普通字符串：Windows shell 会吞掉 SQL 内的双引号，避免传输层干扰语法校验
    sql: `SELECT v FROM bbs_kv WHERE k = 'mfa:secret:1' AND (expiry = 0 OR expiry > 1700000000); REPLACE INTO bbs_kv (k, v, expiry) VALUES ('mfa:recovery:1','h1h2',1800000000); SELECT v FROM bbs_kv WHERE k = 'mfa:recovery:1' AND (expiry = 0 OR expiry > 1700000000); DELETE FROM bbs_kv WHERE k = 'mfa:secret:1'; SELECT v FROM bbs_kv WHERE k = 'mfa:secret:1' AND (expiry = 0 OR expiry > 1700000000)`,
    check(sets) {
      // 相对末尾定位查询（sql 共 5 条：SELECT/REPLACE/SELECT/DELETE/SELECT），与 setup 语句数解耦
      const secret = sets.at(-5)?.results?.[0];
      assertRow(secret, ['v'], this.name);
      if (secret.v !== 'BASE32SECRET') throw new Error(`${this.name}：secret 初值错误`);
      const recovery = sets.at(-3)?.results?.[0];
      assertRow(recovery, ['v'], this.name);
      if (recovery.v !== 'h1h2') throw new Error(`${this.name}：REPLACE 未落库`);
      const gone = sets.at(-1)?.results ?? [];
      if (gone.length !== 0) throw new Error(`${this.name}：DELETE 后仍可读到 secret`);
    },
  },
  {
    name: '安全审计写入：bbs_admin_action_audit 列结构',
    source: 'src/core/auth/mfa.ts:181',
    setup: ``,
    sql: `INSERT INTO bbs_admin_action_audit (uid,action,target,detail,create_date) VALUES (1,'mfa.enabled','/api/auth/mfa/enable','{}',1800000001); SELECT uid,action,target,detail,create_date FROM bbs_admin_action_audit WHERE action = 'mfa.enabled'`,
    check(sets) {
      const row = sets.at(-1)?.results?.[0];
      assertRow(row, ['uid', 'action', 'target', 'detail', 'create_date'], this.name);
      if (row.action !== 'mfa.enabled' || Number(row.uid) !== 1) throw new Error(`${this.name}：审计行列值错误`);
    },
  },
  {
    name: 'SEO 回填游标：tid 升序分页 + KV 进度持久化',
    source: 'src/modules/seo/generate.ts:268/287/294',
    setup: fixtures.forumUserThread + `
      INSERT OR REPLACE INTO bbs_thread (tid,fid,uid,username,subject,ok,lang) VALUES (10,1,1,'alice','回填主题10',1,'zh-cn');
      INSERT OR REPLACE INTO bbs_thread (tid,fid,uid,username,subject,ok,lang) VALUES (11,1,1,'alice','回填主题11',1,'zh-cn');
      INSERT OR REPLACE INTO bbs_thread (tid,fid,uid,username,subject,ok,lang) VALUES (12,1,1,'alice','回填主题12',1,'zh-cn');`,
    sql: `SELECT tid FROM bbs_thread WHERE tid > 10 ORDER BY tid ASC LIMIT 2; REPLACE INTO bbs_kv (k,v,expiry) VALUES ('seo:rebuild-cursor','11',0); SELECT v FROM bbs_kv WHERE k = 'seo:rebuild-cursor'; DELETE FROM bbs_kv WHERE k = 'seo:rebuild-cursor'; SELECT v FROM bbs_kv WHERE k = 'seo:rebuild-cursor'`,
    check(sets) {
      // 相对末尾定位（sql 共 5 条），setup 有多条夹具 INSERT，不能用固定正数下标
      const tids = sets.at(-5)?.results ?? [];
      if (tids.length !== 2 || Number(tids[0].tid) !== 11 || Number(tids[1].tid) !== 12) {
        throw new Error(`${this.name}：游标分页未按 tid 升序返回 11,12`);
      }
      const cursor = sets.at(-3)?.results?.[0];
      assertRow(cursor, ['v'], this.name);
      if (cursor.v !== '11') throw new Error(`${this.name}：游标未持久化`);
      const gone = sets.at(-1)?.results ?? [];
      if (gone.length !== 0) throw new Error(`${this.name}：重置后游标未清除`);
    },
  },
  {
    name: '聚合页：启用合集 slug + 标签 instr 精确匹配',
    source: 'src/extensions/seo.ts:156 / src/modules/seo/core.ts:282',
    setup: `
      INSERT OR REPLACE INTO bbs_collection (id,name,slug,intro,tids,sort,enabled,create_date,update_date) VALUES (1,'新手指南','starter-guide','从零开始','[2]',0,1,1700000000,1700000000);
      INSERT OR REPLACE INTO bbs_collection (id,name,slug,intro,tids,sort,enabled,create_date,update_date) VALUES (2,'草稿合集','draft','', '[]',1,0,1700000000,1700000000);
      INSERT OR REPLACE INTO bbs_thread (tid,fid,uid,username,subject,ok,lang,tags) VALUES (20,1,1,'alice','标签主题',1,'zh-cn','新闻,攻略');`,
    sql: `SELECT slug FROM bbs_collection WHERE enabled = 1 ORDER BY sort ASC, id ASC LIMIT 100; SELECT tid,subject FROM bbs_thread WHERE ok = 1 AND instr(','||tags||',', ',新闻,') > 0 ORDER BY last_date DESC LIMIT 50; SELECT name,intro,tids FROM bbs_collection WHERE slug = 'starter-guide' AND enabled = 1`,
    check(sets) {
      const cols = sets.at(-3)?.results ?? [];
      if (cols.length !== 1 || cols[0].slug !== 'starter-guide') {
        throw new Error(`${this.name}：只应返回启用合集 starter-guide`);
      }
      const tagged = sets.at(-2)?.results ?? [];
      if (tagged.length !== 1 || Number(tagged[0].tid) !== 20) {
        throw new Error(`${this.name}：标签精确匹配未命中 tid=20`);
      }
      const col = sets.at(-1)?.results?.[0];
      assertRow(col, ['name', 'intro', 'tids'], this.name);
      if (col.name !== '新手指南' || col.tids !== '[2]') {
        throw new Error(`${this.name}：合集字段读取错误`);
      }
    },
  },
  {
    name: 'A1 全文搜索：FTS5 trigram MATCH（标题列限定 + 正文 JOIN + 短词回退）',
    source: 'src/core/search-fts.ts:44 / src/modules/thread/routes.ts:563',
    setup: `
      INSERT OR REPLACE INTO bbs_forum (fid, name, accesson) VALUES (1, 'SQL 校验版块', 1);
      INSERT OR REPLACE INTO bbs_thread (tid, fid, uid, username, subject, ok, lang) VALUES (30, 1, 1, 'alice', '开源替代工具', 1, 'zh-cn');
      INSERT OR REPLACE INTO bbs_thread (tid, fid, uid, username, subject, ok, lang) VALUES (31, 1, 1, 'alice', '无关标题', 1, 'zh-cn');
      INSERT OR REPLACE INTO bbs_post (pid, tid, uid, isfirst, message, ok) VALUES (90, 31, 1, 0, '桌面整理神器', 1);`,
    // 内联字面量（单引号包住含双引号的 FTS5 短语）= 线上查询层实际 SQL 形态；D1 的 MATCH ? 绑定不等价，故内联。
    // 列限定 subject : "..." 与 LIKE 标题口径一致；ft_thread/ft_post 由 0045 触发器在 INSERT 时同步。
    sql: `SELECT COUNT(*) AS c FROM bbs_thread WHERE bbs_thread.tid IN (SELECT rowid FROM ft_thread WHERE ft_thread MATCH 'subject : "开源替代"') AND fid IN (1) AND (bbs_thread.ok = 1 OR (bbs_thread.uid = 1 AND bbs_thread.ok <> -2)); SELECT p.tid FROM bbs_post p JOIN ft_post ON ft_post.rowid = p.pid WHERE p.ok = 1 AND ft_post MATCH '"桌面整理"'; SELECT rowid AS tid FROM ft_thread WHERE ft_thread MATCH '开源'`,
    check(sets) {
      const cnt = sets.at(-3)?.results?.[0];
      if (!cnt || Number(cnt.c) !== 1) {
        throw new Error(`${this.name}：内联完整 COUNT 查询应命中 1 行（tid=30），实际 ${cnt?.c ?? '无结果'}`);
      }
      const body = sets.at(-2)?.results ?? [];
      if (body.length !== 1 || Number(body[0].tid) !== 31) {
        throw new Error(`${this.name}：正文 JOIN MATCH 应命中 tid=31，实际 ${body.length} 行`);
      }
      const short = sets.at(-1)?.results ?? [];
      if (short.length !== 0) throw new Error(`${this.name}：2 字词 trigram 应返回空（触发 LIKE 回退）`);
    },
  },
  {
    name: 'B2 热搜词：小时桶 UPSERT 累加 + 近 24 桶聚合倒序',
    source: 'src/core/search-hot.ts:65 / :77',
    setup: '',
    sql: `INSERT INTO bbs_rate_counter (bucket, scope, subject, cnt) VALUES (500000, 'search_kw', '桌面整理', 1)
            ON CONFLICT(bucket, scope, subject) DO UPDATE SET cnt = cnt + 1 RETURNING cnt;
          INSERT INTO bbs_rate_counter (bucket, scope, subject, cnt) VALUES (500000, 'search_kw', '桌面整理', 1)
            ON CONFLICT(bucket, scope, subject) DO UPDATE SET cnt = cnt + 1 RETURNING cnt;
          INSERT INTO bbs_rate_counter (bucket, scope, subject, cnt) VALUES (499999, 'search_kw', '开源替代', 1)
            ON CONFLICT(bucket, scope, subject) DO UPDATE SET cnt = cnt + 1 RETURNING cnt;
          SELECT subject, SUM(cnt) AS cnt FROM bbs_rate_counter
            WHERE scope = 'search_kw' AND bucket >= 499977 AND bucket <= 500000
            GROUP BY subject ORDER BY cnt DESC, subject ASC LIMIT 10`,
    check(sets) {
      const incr = sets.at(-3)?.results?.[0]; // 最后四条：UPSERT#1 / UPSERT#2 / UPSERT#3 / SELECT聚合
      if (Number(incr?.cnt) !== 2) throw new Error(`${this.name}：同桶同词第二次 UPSERT 应累加到 2，实际 ${incr?.cnt}`);
      const list = sets.at(-1)?.results ?? [];
      if (list.length !== 2) throw new Error(`${this.name}：聚合应返回 2 个词，实际 ${list.length}`);
      if (String(list[0].subject) !== '桌面整理' || Number(list[0].cnt) !== 2) {
        throw new Error(`${this.name}：桌面整理应 cnt=2 排首位，实际 ${JSON.stringify(list[0])}`);
      }
      if (Number(list[1].cnt) !== 1) throw new Error(`${this.name}：开源替代应 cnt=1`);
    },
  },
  {
    name: 'A1 相似词：标签词云候选 SELECT（可读版块 + LIMIT）',
    source: 'src/core/search-similar.ts:105',
    setup: '',
    sql: `SELECT tags FROM bbs_thread WHERE ok = 1 AND fid IN (1) LIMIT 200`,
    check(sets) {
      const rows = sets.at(-1)?.results ?? [];
      if (!rows.some((r) => String(r.tags ?? '').includes('新闻'))) {
        throw new Error(`${this.name}：应读到 tid=20 的标签候选词（新闻）`);
      }
    },
  },
];

function main() {
  console.log(`[check-real-d1] 临时本地库：${persistDir}`);
  // 应用全部迁移（wrangler 会自动创建本地库），不连远端。
  wrangler(['d1', 'migrations', 'apply', dbName, '--local', '--persist-to', persistDir]);
  console.log(`[check-real-d1] 迁移完成，执行 ${cases.length} 条真实业务 SQL…`);
  for (const c of cases) {
    const statements = [c.setup, c.sql].filter((s) => s.trim()).join('; ');
    const sets = execute(statements);
    c.check(sets);
    console.log(`  ✅ ${c.name}（${c.source}）`);
  }
  console.log('[check-real-d1] 全部通过：核心业务 SQL 在迁移后的真实本地 D1 上执行成功');
}

try {
  main();
} finally {
  try {
    if (existsSync(persistDir)) rmSync(persistDir, { recursive: true, force: true });
  } catch (err) {
    console.warn(`[check-real-d1] 临时目录清理失败：${persistDir}（${err instanceof Error ? err.message : err}）`);
  }
}
