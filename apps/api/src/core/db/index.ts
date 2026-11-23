/**
 * D1 封装（铁律 3）：per-request 查询计数 + 显式投影 + 游标分页原语。
 * 禁止 SELECT *：列表查询绝不触碰 message/message_fmt（§7）。
 *
 * 慢查询监控（C3）：单条语句/batch 执行超过 SLOW_QUERY_MS 时异步落 bbs_slow_query，
 * 供后台「慢查询」面板定位瓶颈。只记 SQL 模板（含 ? 占位符）不记参数（§20 参数可含敏感数据）。
 * 记录路径 fire-and-forget + 1s 窗口节流，绝不阻塞主查询（fail-soft 铁律）。
 */
import type { BudgetStats } from './budget';
import { guardBeforeQuery, newStats } from './budget';

/** 慢查询阈值（ms）：D1 免费层单条通常 <10ms，150ms 已是真实瓶颈（冷启动/复杂 join/大分页） */
export const SLOW_QUERY_MS = 150;

/** 慢查询落库节流：1s 窗口最多 N 条，防慢查询风暴写库 */
const SLOW_WINDOW_MS = 1000;
const SLOW_MAX_PER_WINDOW = 5;
let slowLastTs = 0;
let slowCount = 0;

export class D1b {
  readonly stats: BudgetStats = newStats();
  private meta: { path?: string } = {};
  constructor(private readonly db: D1Database) {}

  /** 包装一条语句；bind 保持链式 */
  prepare<T = unknown>(sql: string): Stmt<T> {
    return new Stmt<T>(this, this.db.prepare(sql), sql);
  }

  /** 多语句单往返：计 1 子请求、N 条查询（D1 batch 语义，§7 DB.batch 合并） */
  async batch<T = unknown>(stmts: Stmt[]): Promise<D1Result<T>[]> {
    const t0 = performance.now();
    this.count(1, stmts.length);
    const inner = stmts.map((s) => s.inner());
    const results = (await this.db.batch<T>(inner)) as D1Result<T>[];
    for (const r of results) this.stats.rowsReadEstimate += r.results?.length ?? 0;
    this.maybeRecordSlow(`[batch ${stmts.length} stmts] ${stmts.map((s) => s.sqlOf()).join('; ')}`, performance.now() - t0);
    return results;
  }

  /** 供中间件在响应头暴露实测计数（T3-7 runtime 面板数据源） */
  static of(db: D1Database): D1b {
    return new D1b(db);
  }

  /** 请求元信息（慢查询记录归属哪条接口；index.ts 每请求设置） */
  setMeta(meta: { path?: string }): void {
    this.meta = meta;
  }

  count(sub: number, queries: number, rows = 0): void {
    guardBeforeQuery(this.stats);
    this.stats.d1Queries += queries;
    this.stats.subrequests += sub;
    this.stats.rowsReadEstimate += rows;
  }

  /** 手动 CPU 打点（哈希等纯计算，§8.4） */
  addCpu(ms: number): void {
    this.stats.cpuMsEstimate += ms;
  }

  /**
   * 慢查询记录（C3）：超阈值 + 节流通过 → fire-and-forget 落 bbs_slow_query。
   * 用原始 db（不经本封装）避免递归计时；写失败仅 console.warn，绝不阻塞/升级主查询。
   */
  maybeRecordSlow(sql: string, ms: number): void {
    if (ms < SLOW_QUERY_MS) return;
    const ts = Date.now();
    if (ts - slowLastTs > SLOW_WINDOW_MS) {
      slowLastTs = ts;
      slowCount = 0;
    }
    if (slowCount >= SLOW_MAX_PER_WINDOW) {
      console.warn('[slow] throttle hit, dropping slow query record');
      return;
    }
    slowCount++;
    const sqlSafe = sql.replace(/\s+/g, ' ').slice(0, 512);
    const path = (this.meta.path ?? '').slice(0, 128);
    const createDate = Math.floor(Date.now() / 1000);
    this.db
      .prepare('INSERT INTO bbs_slow_query (ms, sql, path, create_date) VALUES (?, ?, ?, ?)')
      .bind(Math.round(ms), sqlSafe, path, createDate)
      .run()
      .then(() => undefined)
      .catch((e) => console.warn(`[slow] record failed: ${e instanceof Error ? e.message : String(e)}`));
  }
}

export class Stmt<T = unknown> {
  constructor(
    private readonly host: D1b,
    private readonly s: D1PreparedStatement,
    private readonly sql: string,
    private readonly bound = false,
  ) {}

  bind(...values: unknown[]): Stmt<T> {
    return new Stmt<T>(this.host, this.s.bind(...values), this.sql, true);
  }

  /** @internal */
  inner(): D1PreparedStatement {
    return this.s;
  }

  /** @internal 慢查询 batch 拼接用 */
  sqlOf(): string {
    return this.sql;
  }

  async first<C = T>(colName?: string): Promise<C | null> {
    const t0 = performance.now();
    this.host.count(1, 1, 1);
    const r = colName === undefined ? await this.s.first<C>() : await this.s.first<C>(colName);
    this.host.maybeRecordSlow(this.sql, performance.now() - t0);
    return r;
  }

  async all(): Promise<D1Result<T>> {
    const t0 = performance.now();
    this.host.count(1, 1);
    const r = await this.s.all<T>();
    this.host.stats.rowsReadEstimate += r.results?.length ?? 0;
    this.host.maybeRecordSlow(this.sql, performance.now() - t0);
    return r;
  }

  async raw<R = T>(): Promise<R[]> {
    const t0 = performance.now();
    this.host.count(1, 1);
    const r = await this.s.raw<R>();
    this.host.stats.rowsReadEstimate += r.length;
    this.host.maybeRecordSlow(this.sql, performance.now() - t0);
    return r;
  }

  /** 写语句执行：返回行类型沿用语句泛型（写路径不消费 results，仅 meta 有用） */
  async run(): Promise<D1Result<T>> {
    const t0 = performance.now();
    this.host.count(1, 1);
    const r = await this.s.run<T>();
    this.host.maybeRecordSlow(this.sql, performance.now() - t0);
    return r;
  }
}
