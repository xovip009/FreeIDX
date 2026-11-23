/**
 * 版务日志面板 + 运行时统计面板（T3-7，§14.4 / §14.8）：
 *   GET  /api/admin/runtime      统计面板：全站/今日计数 + 在线数 + 管理组 + 用户分布 + 服务器信息 + 三预算实测（子请求/D1 查询/rows_read/CPU）上墙
 *   GET  /api/admin/modlogs      modlog 分页（?uid 过滤，logid 倒序），供版务审计回溯
 *   POST /api/admin/cache/clear  一键失效三层缓存核心键（forumlist/grouplist/setting/runtime）
 * runtime 面板是 §14.8 度量落点：budget 段直读 D1b 请求内计数器（本请求真实累计），DoD = 面板数值与 D1 实测一致。
 * 后台首页的 4 个小盒 + 2 个 info-box +
 * 管理组表 + 用户分布环形图 + 服务器信息卡一次给齐：不做「每组一条 COUNT + 一条 find」（≈20 条查询），
 * 免费层 50 条/invocation 下必须压成「一条标量聚合 + 一条 GROUP BY + 一条 top-N」，口径与取舍见各段注释。
 * 全部路由挂在 adminGuard 之后。
 */
import { Hono } from 'hono';
import { Code } from '@freeidx/shared';
import { ok } from '../../middleware/envelope';
import { BUDGET } from '../../core/db/budget';
import { loadGrouplist, reqIp } from '../../core/loaders';
import { core, intParam, loadRuntime, totalPageOf, type ReadEnv } from '../shared';

const now = () => Math.floor(Date.now() / 1000);
/** 在线窗口：与 §11.1 Cron 每 5min 刷新节奏对齐 */
const ONLINE_WINDOW = 300;
/** 管理组表口径（gid <= 7 && gid > 0）：gid 上限 + 每组展示会员数（6 人） */
const MANAGE_GROUP_MAX_GID = 7;
const GROUP_TOP_USERS = 6;
/**
 * 今日口径：UTC 日界（`Math.floor(t/86400)*86400`），与 auth 验证码日上限、积分 dayNo 同源。
 * workerd 恒 UTC 无服务端时区零点语义；
 * threads/posts 另走 forum.todaythreads/todayposts 存量列（cronDaily 每日清零，§11.1），
 * users 无对应存量列 → 只能按 create_date 现算。
 */
const dayStartOf = (t: number): number => Math.floor(t / 86400) * 86400;

/** 管理组表行 / 用户分布环形图扇区（gid>100 的普通组 users 恒为空，图表只取 name+人数） */
interface RuntimeGroupRow {
  gid: number;
  name: string;
  count: number;
  users: { uid: number; username: string; avatar: number }[];
}

export function adminRuntimeRoutes(): Hono<ReadEnv> {
  const app = new Hono<ReadEnv>();

  app.get('/api/admin/modlogs', async (c) => {
    const { db } = core(c);
    const uid = intParam(c.req.query('uid'));
    const page = Math.max(1, intParam(c.req.query('page'), 1));
    const size = Math.min(100, Math.max(1, intParam(c.req.query('size'), 20)));
    const where = uid > 0 ? ' WHERE uid = ?' : '';
    const params = uid > 0 ? [uid] : [];

    const cnt = await db.prepare<{ c: number }>(`SELECT COUNT(*) AS c FROM bbs_modlog${where}`).bind(...params).first<{ c: number }>();
    const total = Number(cnt?.c ?? 0);
    const list = await db
      .prepare<Record<string, unknown>>(
        `SELECT logid,uid,tid,pid,subject,comment,action,create_date FROM bbs_modlog${where} ORDER BY logid DESC LIMIT ? OFFSET ?`,
      )
      .bind(...params, size, (page - 1) * size)
      .all();
    return ok(c, 'ok', { data: { total, page, size, totalPage: totalPageOf(total, size), list: list.results } });
  });

  /* AI 调用审计看板（A1）：分页 + 汇总统计 + 按 provider 分组。
   * bbs_ai_audit 每次 /ai/chat 落一条（低频，日配额 20），后台低频查询，聚合走 3 条 SQL 足够。 */
  app.get('/api/admin/ai/audit', async (c) => {
    const { db } = core(c);
    const t = now();
    const uid = intParam(c.req.query('uid'));
    const provider = (c.req.query('provider') ?? '').trim();
    const action = (c.req.query('action') ?? '').trim();
    const page = Math.max(1, intParam(c.req.query('page'), 1));
    const size = Math.min(100, Math.max(1, intParam(c.req.query('size'), 20)));

    const where: string[] = [];
    const params: (string | number)[] = [];
    if (uid > 0) {
      where.push('uid = ?');
      params.push(uid);
    }
    if (provider) {
      where.push('provider = ?');
      params.push(provider);
    }
    if (action) {
      where.push('action = ?');
      params.push(action);
    }
    const whereSql = where.length ? ` WHERE ${where.join(' AND ')}` : '';

    const cnt = await db.prepare<{ c: number }>(`SELECT COUNT(*) AS c FROM bbs_ai_audit${whereSql}`).bind(...params).first<{ c: number }>();
    const total = Number(cnt?.c ?? 0);
    const list = await db
      .prepare<Record<string, unknown>>(
        `SELECT id,uid,provider,model,action,stream,ok,prompt_tokens,completion_tokens,total_tokens,cost,ms,error,create_date FROM bbs_ai_audit${whereSql} ORDER BY id DESC LIMIT ? OFFSET ?`,
      )
      .bind(...params, size, (page - 1) * size)
      .all();

    // 聚合口径：调用数 / 成功数 / 失败率 / 总 token / 总成本 / 平均耗时
    const agg = async (sqlWhere: string, aggParams: (string | number)[]) => {
      const r = await db
        .prepare<{ c: number; okc: number; tok: number; cost: number; ms: number }>(
          `SELECT COUNT(*) AS c, COALESCE(SUM(ok),0) AS okc, COALESCE(SUM(total_tokens),0) AS tok, COALESCE(SUM(cost),0) AS cost, COALESCE(AVG(ms),0) AS ms FROM bbs_ai_audit${sqlWhere}`,
        )
        .bind(...aggParams)
        .first<{ c: number; okc: number; tok: number; cost: number; ms: number }>();
      const c0 = Number(r?.c ?? 0);
      const okc = Number(r?.okc ?? 0);
      return {
        calls: c0,
        okCalls: okc,
        failRate: c0 ? Number((((c0 - okc) / c0) * 100).toFixed(1)) : 0,
        totalTokens: Number(r?.tok ?? 0),
        totalCost: Number(r?.cost ?? 0),
        avgMs: Number((r?.ms ?? 0).toFixed(1)),
      };
    };

    // 今日口径：UTC 日界（与 auth 验证码日上限同源）
    const [stats, today, byProvider] = await Promise.all([
      agg(whereSql, params),
      agg(where.length ? ` WHERE create_date >= ? AND ${where.join(' AND ')}` : ' WHERE create_date >= ?', [dayStartOf(t), ...params]),
      db
        .prepare<{ provider: string; c: number; okc: number; tok: number; cost: number; ms: number }>(
          `SELECT provider, COUNT(*) AS c, COALESCE(SUM(ok),0) AS okc, COALESCE(SUM(total_tokens),0) AS tok, COALESCE(SUM(cost),0) AS cost, COALESCE(AVG(ms),0) AS ms FROM bbs_ai_audit${whereSql} GROUP BY provider ORDER BY c DESC`,
        )
        .bind(...params)
        .all(),
    ]);

    return ok(c, 'ok', {
      data: {
        total,
        page,
        size,
        totalPage: totalPageOf(total, size),
        list: list.results,
        stats,
        today,
        byProvider: byProvider.results.map((r) => ({
          provider: String(r.provider),
          calls: Number(r.c),
          okCalls: Number(r.okc),
          failRate: Number(r.c) ? Number((((Number(r.c) - Number(r.okc)) / Number(r.c)) * 100).toFixed(1)) : 0,
          totalTokens: Number(r.tok),
          totalCost: Number(r.cost),
          avgMs: Number((r.ms ?? 0).toFixed(1)),
        })),
      },
    });
  });

  app.get('/api/admin/runtime', async (c) => {
    const { db, cache } = core(c);
    const t = now();
    const [totals, today, online, runtimeCache, panel, gidCounts, topUsers, grouplist, pending, ops] = await Promise.all([
      db
        .prepare<{ users: number | null; threads: number | null; posts: number | null }>(
          'SELECT (SELECT COUNT(*) FROM bbs_user) AS users, (SELECT COUNT(*) FROM bbs_thread) AS threads, (SELECT COUNT(*) FROM bbs_post) AS posts',
        )
        .first<{ users: number | null; threads: number | null; posts: number | null }>(),
      db
        .prepare<{ todaythreads: number | null; todayposts: number | null }>(
          'SELECT SUM(todaythreads) AS todaythreads, SUM(todayposts) AS todayposts FROM bbs_forum',
        )
        .first<{ todaythreads: number | null; todayposts: number | null }>(),
      db.prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_session WHERE last_date > ?').bind(t - ONLINE_WINDOW).first<{ c: number }>(),
      loadRuntime({ db, cache }),
      // 三个纯标量值合并成 1 条语句（同 totals 的写法）：D1 按语句计额度，拆开就是白送 1 条查询。
      // 注：不查 sqlite_version()——D1 明确禁用该函数（本地 miniflare 与远端都报
      //   "not authorized to use function: sqlite_version"），版本改由前端常量给。
      db
        .prepare<{ attachs: number | null; todayusers: number | null }>(
          'SELECT (SELECT COUNT(*) FROM bbs_attach) AS attachs, (SELECT COUNT(*) FROM bbs_user WHERE create_date >= ?) AS todayusers',
        )
        .bind(dayStartOf(t))
        .first<{ attachs: number | null; todayusers: number | null }>(),
      // 用户分布 + 管理组人数：一条 GROUP BY 覆盖所有 gid，内存分桶（免逐组 COUNT，13 组 = 13 条查询）
      db.prepare<{ gid: number; c: number }>('SELECT gid, COUNT(*) AS c FROM bbs_user GROUP BY gid').all(),
      // 管理组 top 会员：一条取回 gid 1..7 的最近 42 条（7 组 × 6 人），再按 gid 各截前 6。
      // 取舍：极端偏态（如 gid 7 近期批量注册）会挤占 LIMIT 42 使靠后的组取不满 6 人——
      // 逐组一条 find 不会漏，但那是 7 条查询；后台首页展示位可接受此近似。
      db
        .prepare<{ uid: number; username: string; avatar: number; gid: number }>(
          'SELECT uid,username,avatar,gid FROM bbs_user WHERE gid BETWEEN 1 AND ? ORDER BY uid DESC LIMIT ?',
        )
        .bind(MANAGE_GROUP_MAX_GID, MANAGE_GROUP_MAX_GID * GROUP_TOP_USERS)
        .all(),
      // 组名/组序复用 grouplist 读穿缓存（L1，命中零 D1）——不再另发一次 bbs_group 查询
      loadGrouplist(cache, db),
      // A2 仪表盘运营指标：待审核三队列（ok=0，一条标量聚合，复用审核口径）
      db
        .prepare<{ threads: number | null; posts: number | null; users: number | null }>(
          'SELECT (SELECT COUNT(*) FROM bbs_thread WHERE ok = 0) AS threads, (SELECT COUNT(*) FROM bbs_post WHERE ok = 0 AND isfirst = 0) AS posts, (SELECT COUNT(*) FROM bbs_user WHERE ok = 0) AS users',
        )
        .first<{ threads: number | null; posts: number | null; users: number | null }>(),
      // A2 仪表盘运营指标：今日慢查询 + 今日 AI 调用（各一列，今日口径同 UTC 日界）
      db
        .prepare<{ slow: number | null; ai: number | null }>(
          'SELECT (SELECT COUNT(*) FROM bbs_slow_query WHERE create_date >= ?) AS slow, (SELECT COUNT(*) FROM bbs_ai_audit WHERE create_date >= ?) AS ai',
        )
        .bind(dayStartOf(t), dayStartOf(t))
        .first<{ slow: number | null; ai: number | null }>(),
    ]);
    const stats = db.stats;

    const countByGid = new Map<number, number>();
    for (const r of gidCounts.results) countByGid.set(Number(r.gid), Number(r.c));
    const usersByGid = new Map<number, RuntimeGroupRow['users']>();
    for (const r of topUsers.results) {
      const gid = Number(r.gid);
      const list = usersByGid.get(gid) ?? [];
      if (list.length < GROUP_TOP_USERS) {
        list.push({ uid: Number(r.uid), username: String(r.username), avatar: Number(r.avatar) });
        usersByGid.set(gid, list);
      }
    }

    // 收录范围：管理组表 gid∈(0,7]，环形图 gid>100（普通等级组）
    const groups: RuntimeGroupRow[] = [];
    for (const g of Object.values(grouplist)) {
      const gid = Number(g.gid);
      const manage = gid > 0 && gid <= MANAGE_GROUP_MAX_GID;
      if (!manage && gid <= 100) continue;
      groups.push({ gid, name: String(g.name ?? ''), count: countByGid.get(gid) ?? 0, users: manage ? (usersByGid.get(gid) ?? []) : [] });
    }
    groups.sort((a, b) => a.gid - b.gid);

    return ok(c, 'ok', {
      data: {
        totals: {
          users: Number(totals?.users ?? 0),
          threads: Number(totals?.threads ?? 0),
          posts: Number(totals?.posts ?? 0),
          attachs: Number(panel?.attachs ?? 0),
        },
        today: {
          threads: Number(today?.todaythreads ?? 0),
          posts: Number(today?.todayposts ?? 0),
          users: Number(panel?.todayusers ?? 0),
        },
        // A2 运营指标：待审核三队列 + 今日慢查询/AI 调用（低频后台低频查询，3 条 SQL 内）
        pending: {
          threads: Number(pending?.threads ?? 0),
          posts: Number(pending?.posts ?? 0),
          users: Number(pending?.users ?? 0),
        },
        ops: {
          slowToday: Number(ops?.slow ?? 0),
          aiToday: Number(ops?.ai ?? 0),
        },
        online: Number(online?.c ?? 0),
        online_window: ONLINE_WINDOW,
        runtime_cache: runtimeCache ?? {},
        groups,
        server: {
          // D1 禁 sqlite_version()，只标注引擎，不编造版本号
          client_ip: reqIp(c),
        },
        // 三预算实测（本请求 D1b 计数器真实累计，§14.8 落点）
        budget: {
          d1_queries: stats.d1Queries,
          subrequests: stats.subrequests,
          rows_read_estimate: stats.rowsReadEstimate,
          cpu_ms_estimate: Number(stats.cpuMsEstimate.toFixed(2)),
          limits: {
            hard_d1_queries: BUDGET.HARD_D1_QUERIES,
            ci_d1_queries_max: BUDGET.CI_D1_QUERIES_MAX,
            ci_subrequests_max: BUDGET.CI_SUBREQUESTS_MAX,
            ci_cpu_ms_max: BUDGET.CI_CPU_MS_MAX,
            ci_rows_read_max: BUDGET.CI_ROWS_READ_MAX,
          },
        },
      },
    });
  });

  app.post('/api/admin/cache/clear', async (c) => {
    const { cache } = core(c);
    const t = c.get('t');
    for (const key of ['forumlist', 'grouplist', 'setting', 'runtime']) {
      await cache.del(key);
    }
    return ok(c, t('admin.cacheCleared'), { data: { cleared: Code.OK } });
  });

  /* 慢查询监控（C3）：D1 查询超阈值落 bbs_slow_query，后台面板分页 + 汇总 + 清空。
   * 列表/聚合同 ai/audit 口径（后台低频查询，3 条 SQL 足够）。 */
  app.get('/api/admin/slow-queries', async (c) => {
    const { db } = core(c);
    const t = now();
    const page = Math.max(1, intParam(c.req.query('page'), 1));
    const size = Math.min(100, Math.max(1, intParam(c.req.query('size'), 20)));

    const [cnt, stats, today, list] = await Promise.all([
      db.prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_slow_query').first<{ c: number }>(),
      db
        .prepare<{ maxMs: number | null; avgMs: number | null }>('SELECT MAX(ms) AS maxMs, AVG(ms) AS avgMs FROM bbs_slow_query')
        .first<{ maxMs: number | null; avgMs: number | null }>(),
      db
        .prepare<{ c: number }>('SELECT COUNT(*) AS c FROM bbs_slow_query WHERE create_date >= ?')
        .bind(dayStartOf(t))
        .first<{ c: number }>(),
      db
        .prepare<Record<string, unknown>>(
          'SELECT id, ms, sql, path, create_date FROM bbs_slow_query ORDER BY id DESC LIMIT ? OFFSET ?',
        )
        .bind(size, (page - 1) * size)
        .all(),
    ]);

    const total = Number(cnt?.c ?? 0);
    return ok(c, 'ok', {
      data: {
        total,
        page,
        size,
        totalPage: totalPageOf(total, size),
        list: list.results,
        stats: {
          maxMs: Number(stats?.maxMs ?? 0),
          avgMs: Number((stats?.avgMs ?? 0).toFixed(1)),
          today: Number(today?.c ?? 0),
        },
      },
    });
  });

  app.delete('/api/admin/slow-queries', async (c) => {
    const { db } = core(c);
    await db.prepare('DELETE FROM bbs_slow_query').run();
    return ok(c, 'ok', { data: { cleared: Code.OK } });
  });

  return app;
}
