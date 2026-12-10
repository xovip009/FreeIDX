-- B3 多管理员角色：超级管理员仍为 gid=1（天然全站）；版主/运营/超级版主走独立角色表，支持按版块授权。
-- 不复用 bbs_group（那是用户成长组体系），避免语义混用。
CREATE TABLE IF NOT EXISTS bbs_staff_role (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  role TEXT NOT NULL,
  fid INTEGER NOT NULL DEFAULT 0,
  status INTEGER NOT NULL DEFAULT 1,
  operator_uid INTEGER NOT NULL DEFAULT 0,
  create_date INTEGER NOT NULL DEFAULT 0,
  UNIQUE (uid, role, fid)
);
CREATE INDEX IF NOT EXISTS idx_staff_uid ON bbs_staff_role (uid, status);
CREATE INDEX IF NOT EXISTS idx_staff_fid ON bbs_staff_role (fid, role, status);
