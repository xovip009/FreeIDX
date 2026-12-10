-- A1 历史私信回填：0042 之前写入的私信是 type=7 且 cid=0，会话列表/详情按
-- `bbs_notice.cid = bbs_pm_conversation.cid` 过滤，导致这些历史消息永远读不出来。
-- 本迁移按 (fromuid, recvuid) 归一化成 uid 对，补建会话并把通知挂回对应 cid。
-- 幂等：只处理 cid=0 的历史行；会话按 UNIQUE(uid_low,uid_high) 冲突时用 MAX 取尾值，重跑不回退。
WITH pairs AS (
  SELECT CASE WHEN fromuid <= recvuid THEN fromuid ELSE recvuid END AS uid_low,
         CASE WHEN fromuid <= recvuid THEN recvuid ELSE fromuid END AS uid_high,
         MAX(nid) AS max_nid,
         MAX(create_date) AS max_date
  FROM bbs_notice
  WHERE type = 7 AND cid = 0 AND fromuid > 0 AND recvuid > 0 AND fromuid <> recvuid
  GROUP BY CASE WHEN fromuid <= recvuid THEN fromuid ELSE recvuid END,
           CASE WHEN fromuid <= recvuid THEN recvuid ELSE fromuid END
)
INSERT INTO bbs_pm_conversation (uid_low, uid_high, last_nid, last_date)
SELECT uid_low, uid_high, max_nid, max_date FROM pairs WHERE 1 = 1
ON CONFLICT(uid_low, uid_high) DO UPDATE SET
  last_nid = MAX(bbs_pm_conversation.last_nid, excluded.last_nid),
  last_date = MAX(bbs_pm_conversation.last_date, excluded.last_date);

-- 通知侧回填 cid。EXISTS 守卫保证只更新能匹配到会话的行（NOT NULL 列不会被写成 NULL），
-- 重复执行时 WHERE cid=0 已不成立，命中 0 行。
UPDATE bbs_notice
SET cid = (
  SELECT c.cid FROM bbs_pm_conversation c
  WHERE c.uid_low = MIN(bbs_notice.fromuid, bbs_notice.recvuid)
    AND c.uid_high = MAX(bbs_notice.fromuid, bbs_notice.recvuid)
)
WHERE type = 7 AND cid = 0
  AND fromuid > 0 AND recvuid > 0 AND fromuid <> recvuid
  AND EXISTS (
    SELECT 1 FROM bbs_pm_conversation c
    WHERE c.uid_low = MIN(bbs_notice.fromuid, bbs_notice.recvuid)
      AND c.uid_high = MAX(bbs_notice.fromuid, bbs_notice.recvuid)
  );
