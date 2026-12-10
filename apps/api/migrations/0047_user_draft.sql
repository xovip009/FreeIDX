-- 0047_user_draft：用户草稿云同步（A1）。按 uid + 场景(发帖/回帖) + 目标 tid 唯一，
-- payload 存前端草稿结构 JSON；历史版本保留最近 5 条，按 uid + 场景 + 目标定位。
CREATE TABLE IF NOT EXISTS bbs_user_draft (
  uid INTEGER NOT NULL,
  kind TEXT NOT NULL,
  target INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL DEFAULT '{}',
  saved_at INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (uid, kind, target)
);
CREATE INDEX IF NOT EXISTS idx_user_draft_uid_kind ON bbs_user_draft(uid, kind, saved_at DESC);

CREATE TABLE IF NOT EXISTS bbs_user_draft_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  kind TEXT NOT NULL,
  target INTEGER NOT NULL DEFAULT 0,
  payload TEXT NOT NULL DEFAULT '{}',
  saved_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_user_draft_hist ON bbs_user_draft_history(uid, kind, target, saved_at DESC);
