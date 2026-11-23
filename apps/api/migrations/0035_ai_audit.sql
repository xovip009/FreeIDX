-- AI 调用审计（M）：每次 /ai/chat 调用落一条独立审计（provider/model/action/token/耗时/成败/扣费）。
-- 扣费已落 bbs_point_log(reason=ai_chat)，但缺独立元数据（哪个 provider、token 用量、耗时、成败），
-- 排查成本与对账需要独立表。AI 调用低频（日配额 20），写量可忽略；失败也记（ok=0），便于观测上游故障。
CREATE TABLE bbs_ai_audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  uid INTEGER NOT NULL,
  provider TEXT NOT NULL DEFAULT '',
  model TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  stream INTEGER NOT NULL DEFAULT 0,
  ok INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  total_tokens INTEGER NOT NULL DEFAULT 0,
  cost INTEGER NOT NULL DEFAULT 0,
  ms INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT '',
  create_date INTEGER NOT NULL
);
CREATE INDEX idx_ai_audit_uid ON bbs_ai_audit (uid, create_date);
CREATE INDEX idx_ai_audit_date ON bbs_ai_audit (create_date);
