-- 自建访问统计（替代不可达的第三方 busuanzi CDN，2026-11-25）
-- scope: 'site' 全站 | 'page:<path>' 单页（path 已规范化/限长）
-- bucket: 'total' 累计 | 'YYYY-MM-DD' 当日（Asia/Shanghai 日界）
-- pv/uv 均按 scope+bucket 聚合落行，读侧纯点查（主键命中），不随历史天数增长而变慢。
CREATE TABLE IF NOT EXISTS bbs_visit_stat (
  scope TEXT NOT NULL,
  bucket TEXT NOT NULL,
  pv INTEGER NOT NULL DEFAULT 0,
  uv INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (scope, bucket)
);
