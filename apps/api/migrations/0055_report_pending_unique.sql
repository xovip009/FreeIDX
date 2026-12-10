-- B4 举报并发防重：同一用户对同一目标的「待处理」举报只允许一条。
-- 部分唯一索引只覆盖 status=0（待处理），处理完（status=1/2）后允许再次举报，保持「待处理防重」口径。
-- 前置 SELECT 查重在并发下会被两个请求同时通过，此索引是落库侧兜底。
CREATE UNIQUE INDEX IF NOT EXISTS uk_report_pending ON bbs_report (uid, tid, pid) WHERE status = 0;
