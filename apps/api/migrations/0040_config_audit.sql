-- D2 后台配置审计：插件配置变更记录（谁改的、改前改后；私钥永不入表，只记脱敏占位）
-- scope: 'ext' 插件配置 | 'setting' 站点设置
-- before/after: JSON 文本（secret 字段值统一为 "[redacted]"）
CREATE TABLE IF NOT EXISTS bbs_config_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  scope TEXT NOT NULL,
  target TEXT NOT NULL,
  uid INTEGER NOT NULL DEFAULT 0,
  action TEXT NOT NULL,
  before TEXT NOT NULL DEFAULT '{}',
  after TEXT NOT NULL DEFAULT '{}',
  create_date INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_config_audit_scope_target ON bbs_config_audit(scope, target, create_date DESC);
