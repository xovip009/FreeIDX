-- 慢查询监控（C3）：D1 单条查询执行超过阈值（core/db/index.ts 的 SLOW_QUERY_MS=150ms）时异步落一条。
-- 用途：后台「慢查询」面板定位性能瓶颈（哪条 SQL、哪个接口、多慢、何时）。
-- 只记 SQL 模板（含 ? 占位符）不记参数：参数可能含敏感数据（如登录哈希），§20 安全项不落库。
-- 写入成本：低频触发（阈值 150ms + 1s 窗口节流 5 条）+ fail-soft（写失败仅 console.warn，不阻塞主查询）。
CREATE TABLE bbs_slow_query (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ms INTEGER NOT NULL DEFAULT 0,
  sql TEXT NOT NULL DEFAULT '',
  path TEXT NOT NULL DEFAULT '',
  create_date INTEGER NOT NULL
);
CREATE INDEX idx_slow_query_date ON bbs_slow_query (create_date);
