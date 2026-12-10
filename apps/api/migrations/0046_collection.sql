-- C3 内容合集 / 专题：把若干主题手工聚合为专题页（管理员在后台维护）
CREATE TABLE IF NOT EXISTS bbs_collection (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  intro TEXT NOT NULL DEFAULT '',
  tids TEXT NOT NULL DEFAULT '[]',
  sort INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  create_date INTEGER NOT NULL,
  update_date INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_collection_slug ON bbs_collection(slug);
CREATE INDEX IF NOT EXISTS idx_collection_enabled_sort ON bbs_collection(enabled, sort, id);
