-- B4 边缘缓存命中率：按天×类别×状态聚合计数（写侧内存聚合后批量 UPSERT）
CREATE TABLE IF NOT EXISTS bbs_edge_metric (
  bucket TEXT NOT NULL,
  kind TEXT NOT NULL,
  state TEXT NOT NULL,
  cnt INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (bucket, kind, state)
);
