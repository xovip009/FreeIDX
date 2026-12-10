-- A2 写操作原子频控：按分钟桶 + 维度 + 主体计数，D1 UPSERT 自增，多 isolate 无竞态
CREATE TABLE IF NOT EXISTS bbs_rate_counter (
  bucket INTEGER NOT NULL,
  scope TEXT NOT NULL,
  subject TEXT NOT NULL,
  cnt INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, scope, subject)
);
CREATE INDEX IF NOT EXISTS idx_rate_counter_bucket ON bbs_rate_counter(bucket DESC);
