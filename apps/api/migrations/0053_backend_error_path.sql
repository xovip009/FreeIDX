-- D1 后端错误按归一化路径聚合：原表 PK=(bucket,kind)，无法直接加 path 维度。
-- 新建带 path 的表并迁移存量行（存量路径未知 → ''），再重命名保持表名不变。
CREATE TABLE IF NOT EXISTS bbs_backend_error_v2 (
  bucket INTEGER NOT NULL,
  kind TEXT NOT NULL,
  path TEXT NOT NULL DEFAULT '',
  cnt INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, kind, path)
);
INSERT INTO bbs_backend_error_v2 (bucket, kind, path, cnt)
  SELECT bucket, kind, '', cnt FROM bbs_backend_error;
DROP TABLE bbs_backend_error;
ALTER TABLE bbs_backend_error_v2 RENAME TO bbs_backend_error;
CREATE INDEX IF NOT EXISTS idx_backend_error_bucket ON bbs_backend_error(bucket DESC);
