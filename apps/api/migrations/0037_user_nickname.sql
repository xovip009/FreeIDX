-- 用户昵称（nickname）与用户名（username）分离：
--  username 注册时确定、全局唯一、普通用户不可改（0001 已有 UNIQUE INDEX bbs_user_username）；
--  nickname 是可改的显示名，允许重复，缺省为空（展示时回落 username，兼容存量账号）。
-- 注册/后台建号时 nickname 初始化为 username；普通用户经 POST /api/user/nickname 自助修改。
ALTER TABLE bbs_user ADD COLUMN nickname TEXT NOT NULL DEFAULT '';
