-- B3 内容举报 / 用户屏蔽 / 发帖敏感词（2026-11-25）
-- 举报：uid 举报人、tid/pid 目标（pid=0 表示整主题）、status 0待处理/1已处理/2已驳回。
--屏蔽：uid 屏蔽人、block_uid 被屏蔽人；前台对自己屏蔽的用户隐藏其内容。
CREATE TABLE IF NOT EXISTS bbs_report (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL DEFAULT 0,
  tid INTEGER NOT NULL DEFAULT 0,
  pid INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  status INTEGER NOT NULL DEFAULT 0,
  handle_uid INTEGER NOT NULL DEFAULT 0,
  handle_note TEXT NOT NULL DEFAULT '',
  create_date INTEGER NOT NULL DEFAULT 0,
  handle_date INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_report_status_date ON bbs_report (status, create_date);
CREATE INDEX IF NOT EXISTS idx_report_target ON bbs_report (tid, pid);

CREATE TABLE IF NOT EXISTS bbs_block (
  uid INTEGER NOT NULL DEFAULT 0,
  block_uid INTEGER NOT NULL DEFAULT 0,
  create_date INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (uid, block_uid)
);
CREATE INDEX IF NOT EXISTS idx_block_target ON bbs_block (block_uid);
