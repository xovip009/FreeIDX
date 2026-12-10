-- D3 高风险后台操作审计：删用户/删主题/删附件/关停插件/退款/清空缓存等破坏性动作留痕。
-- 与 0040 配置审计分开：本表记「动作」而非「配置 diff」，scope=admin，target=接口路径。
CREATE TABLE IF NOT EXISTS bbs_admin_action_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL DEFAULT 0,
  action TEXT NOT NULL,
  target TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '{}',
  create_date INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_admin_action_audit_date ON bbs_admin_action_audit(create_date DESC);
CREATE INDEX IF NOT EXISTS idx_admin_action_audit_action ON bbs_admin_action_audit(action, create_date DESC);
