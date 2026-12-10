-- 0048_client_metric：B2 前端错误上报 + 核心网页指标，按分钟分桶聚合写入，避免逐条落库
CREATE TABLE IF NOT EXISTS bbs_client_metric (
  bucket INTEGER NOT NULL,
  kind TEXT NOT NULL,
  cnt INTEGER NOT NULL DEFAULT 0,
  sum_ms INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, kind)
);
CREATE INDEX IF NOT EXISTS idx_client_metric_bucket ON bbs_client_metric(bucket DESC);
