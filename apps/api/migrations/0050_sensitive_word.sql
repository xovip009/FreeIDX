-- B2 敏感词库结构化：独立词表（增删改/启停/备注）+ 命中日志。
-- 兼容：词表写后同步 bbs_kv.mod_words 读缓存，写侧闸门 assertNoBadWord 零改动继续读 KV。
CREATE TABLE IF NOT EXISTS bbs_sensitive_word (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  word TEXT NOT NULL,
  level INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  note TEXT NOT NULL DEFAULT '',
  operator_uid INTEGER NOT NULL DEFAULT 0,
  create_date INTEGER NOT NULL DEFAULT 0,
  update_date INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS uk_sensitive_word ON bbs_sensitive_word (word);
CREATE INDEX IF NOT EXISTS idx_sensitive_word_enabled ON bbs_sensitive_word (enabled, id);

CREATE TABLE IF NOT EXISTS bbs_sensitive_hit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  word TEXT NOT NULL DEFAULT '',
  uid INTEGER NOT NULL DEFAULT 0,
  scene TEXT NOT NULL DEFAULT '',
  tid INTEGER NOT NULL DEFAULT 0,
  create_date INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_sensitive_hit_date ON bbs_sensitive_hit (create_date DESC);
