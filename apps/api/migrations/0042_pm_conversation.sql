-- A1 私信会话化：会话表 + 通知表加会话/回复列（全部幂等，低水位库可直接补齐）
CREATE TABLE IF NOT EXISTS bbs_pm_conversation (
  cid INTEGER PRIMARY KEY AUTOINCREMENT,
  uid_low INTEGER NOT NULL DEFAULT 0,
  uid_high INTEGER NOT NULL DEFAULT 0,
  last_nid INTEGER NOT NULL DEFAULT 0,
  last_date INTEGER NOT NULL DEFAULT 0,
  UNIQUE (uid_low, uid_high)
);
CREATE INDEX IF NOT EXISTS idx_pm_conv_low ON bbs_pm_conversation(uid_low, last_date DESC);
CREATE INDEX IF NOT EXISTS idx_pm_conv_high ON bbs_pm_conversation(uid_high, last_date DESC);
ALTER TABLE bbs_notice ADD COLUMN cid INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bbs_notice ADD COLUMN reply_to_nid INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_notice_cid ON bbs_notice(cid, nid);
