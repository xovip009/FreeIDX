-- C3 后端错误率告警：按分钟桶 + 错误类别聚合，写入走 waitUntil 不阻塞响应
CREATE TABLE IF NOT EXISTS bbs_backend_error (
  bucket INTEGER NOT NULL,
  kind TEXT NOT NULL,
  cnt INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, kind)
);
CREATE INDEX IF NOT EXISTS idx_backend_error_bucket ON bbs_backend_error(bucket DESC);
