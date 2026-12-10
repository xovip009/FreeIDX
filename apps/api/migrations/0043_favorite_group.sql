-- A3 收藏/点赞分组：分组表 + 收藏表归属列（默认 0=未分组，兼容存量）
CREATE TABLE IF NOT EXISTS bbs_favorite_group (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL DEFAULT 0,
  name TEXT NOT NULL DEFAULT '',
  create_date INTEGER NOT NULL DEFAULT 0,
  UNIQUE (uid, name)
);
CREATE INDEX IF NOT EXISTS idx_fav_group_uid ON bbs_favorite_group(uid);
ALTER TABLE bbs_favorite ADD COLUMN group_id INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_favorite_uid_group ON bbs_favorite(uid, group_id);
