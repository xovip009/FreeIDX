-- B1 举报闭环扩展：举报单带版块归属（供按版块授权过滤）、通知幂等位（处理结果只通知一次）。
ALTER TABLE bbs_report ADD COLUMN fid INTEGER NOT NULL DEFAULT 0;
ALTER TABLE bbs_report ADD COLUMN notify_status INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_report_fid_status ON bbs_report (fid, status, create_date);
