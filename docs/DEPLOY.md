# FreeIDX 二次开发 · Cloudflare 部署指南

> 适用：本项目（基于 [cobubu/FreeIDX](https://github.com/cobubu/FreeIDX) 二次开发，新增 Markdown/HTML 编辑器 + 多供应商 AI 大模型接入）。
> 架构：**单一 Cloudflare Worker**（`freeidx-api`）同时承载静态前端（Vite 产物）与 API，依赖 D1（`DB`）+ KV（`CACHE`）+ R2（`FILES`）。全程免费层可用。

## 0. 这次二开改了什么

| 能力 | 位置 | 说明 |
|---|---|---|
| Markdown 粘贴自动转 HTML | `apps/web/src/components/MarkdownHelper.ts`、`Composer.tsx` | TipTap 本身是富文本（HTML），新增粘贴时检测 Markdown → 转 HTML 插入 |
| AI 辅助写作（续写/润色/摘要/翻译） | `apps/web/src/components/AiAssistButtons.tsx` + 后端 `apps/api/src/extensions/ai/index.ts` | 编辑器工具栏 AI 按钮，按供应商调 OpenAI 兼容 `chat/completions` |
| 文章 AI 摘要 | `apps/web/src/components/AiArticleSummary.tsx` + `ThreadPage.tsx` | 主题详情页主贴下方对整篇文章一键总结/摘要，结果可复制 |
| 多 LLM 供应商 | 后端 AI 扩展 | 千问/通义、DeepSeek、智谱、魔搭、商汤、Agnes，密钥 AES-GCM 加密存 `ext:ai:secret` |

> ⚠️ AI 端点是 `POST /ai/chat`（**非** `/api` 前缀）。原因：扩展契约 ③ `registerRoute` 只接管非 `/api` 路径（`index.ts:194`），且 CSRF 中间件只校验 `/api`（`csrf.ts:33`），故走 `loadViewer` 登录态把关（sid/JWT 双轨，cookie 天然不可跨站伪造），外加 per-uid 内存限流（每分钟 20 次）。未登录 401、未配密钥 503。

## 1. 部署前：准备 Cloudflare 资源

CI（`.github/workflows/deploy.yml`）**默认只复用已有资源**：D1/KV/R2 任一缺失都会失败。首次上线才需要显式授权创建。两种方式：

**方式 A（推荐）：靠 CI 部署**
- `apps/api/wrangler.toml` 中 D1/KV 已写入本项目真实 ID，不是占位符；R2 桶名固定为 `freeidx-files`。
- 首次手动触发：Actions → `Deploy to Cloudflare` → Run workflow → 勾选 `allow_create_resources=true`（资源不存在时允许创建），需要初始数据时再勾 `run_seed`。
- 之后每次推 `main`：迁移自动 apply（`--remote`），校验远端 schema 与 `schema.sql` 快照一致，构建并部署，最后请求 `/healthz` 验收（非 `status=ok` 即部署失败）。
- 生产环境 `production` 可在仓库 Settings → Environments 配置 required reviewers 做发布审批。

**方式 B：本地 wrangler 手动**
```bash
npx pnpm install
cd apps/api

# 1. 确认 wrangler.toml 中的 D1/KV ID 属于你的账号；换账号自建时按下面命令创建后替换：
#    npx wrangler d1 create freeidx
#    npx wrangler kv namespace create freeidx-cache
#    [[d1_databases]] database_id = <你的 D1 ID>
#    [[kv_namespaces]]   id        = <你的 KV ID>

# 2. 建 R2 桶（若目标账号下还没有）
npx wrangler r2 bucket create freeidx-files

# 4. 配置密钥（必须）
npx wrangler secret put JWT_SECRET
# 可选：独立后台签名密钥、Turnstile、邮件主密钥
npx wrangler secret put ADMIN_JWT_SECRET
npx wrangler secret put TURNSTILE_SECRET
npx wrangler secret put SECRETS_MASTER_KEY   # 不配则从 JWT_SECRET 派生，开箱可用

# 5. 应用数据库迁移
npx wrangler d1 migrations apply freeidx --remote
npx wrangler d1 execute freeidx --local=false --file=./seed/seed.sql

# 6. 部署
npx wrangler deploy
```

### 必配 Secret 一览
| Secret | 必填 | 作用 |
|---|---|---|
| `JWT_SECRET` | ✅ | 登录/CSRF 签名 |
| `ADMIN_JWT_SECRET` | 建议 | 后台轨独立签名（不配回退 JWT_SECRET） |
| `SECRETS_MASTER_KEY` | 可选 | 插件密钥（含 **AI 密钥**）AES-GCM 主密钥；不配自动从 JWT_SECRET 派生 |
| `TURNSTILE_SECRET` | 视需求 | 人机验证 |

> 这些是 **Worker 级 Secret**（Dashboard → Workers → freeidx-api → Settings → Variables and secrets 或 `wrangler secret put`）。写进 GitHub Actions Secrets **不生效**（`deploy.yml` 不透传）。

## 2. 配置 AI 大模型（核心新功能）

AI 是扩展插件，**出厂安装但停用**（`manifest.enable:0`）。启用 + 填密钥全在后台，零改码、零重新部署：

1. 部署后登录后台（seed 导入的首管账号）。
2. 后台 → 扩展/插件 → **AI 大模型接入** → 启用。
3. 在表单里填入要用的供应商 API 密钥（每个供应商一行，AES-GCM 加密存储，永不回显）：

   | 供应商（schema 键） | 默认 baseUrl | 默认模型 |
   |---|---|---|
   | 千问/通义（`tongyi`） | `dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-turbo` |
   | DeepSeek | `api.deepseek.com` | `deepseek-chat` |
   | 智谱 GLM（`zhipu`） | `open.bigmodel.cn/api/paas/v4` | `glm-4-flash` |
   | 魔搭 ModelScope（`moka`） | `api-inference.modelscope.cn/v1` | `Qwen/Qwen2.5-7B-Instruct` |
   | 商汤 SenseNova（`tianshu`） | `api.sensenova.cn/compatible-mode/v1` | `SenseChat-Turbo` |
   | Agnes（`agnes`） | （未公开，留空） | （留空） |

   > 端点/模型取自各供应商**官方 OpenAI 兼容文档**（商汤 `console.sensecore.cn` 兼容模式、魔搭 `modelscope.cn` API-Inference、通义 dashscope 兼容模式、DeepSeek/智谱官方端点）。
   > - **魔搭**注册送每日免费调用额度，最适合免费层；模型名须用 ModelScope **Model-Id** 格式（如 `Qwen/Qwen2.5-7B-Instruct`），可在 ModelScope 模型页查当前在架 ID。
   > - **商汤**为 SenseNova（大装置）平台，端点 `api.sensenova.cn/compatible-mode/v1`；模型在控制台「服务管理」开通后用标题名作 `model`。
   > - **Agnes 无公开 OpenAI 兼容 LLM 端点**（它是本环境自身模型，非可被外部调用的供应商），端点与模型均留空；`/ai/chat` 对该供应商直接返回 503。如未来有真实端点，改 `AI_PROVIDERS` 常量 `baseUrl` 并重新部署即可。
   > 其余供应商亦可在后台「模型」字段传自定义 model 名覆盖默认值；端点不符时以官方文档为准（改 `AI_PROVIDERS` 常量需重新部署）。

4. 保存后启用 → 前台编辑器的工具栏即出现 **AI** 按钮（续写/润色/摘要/翻译），未登录用户不可用。

> 未填任何供应商密钥时：端点返回 503，AI 按钮虽在（`contributeBootstrap` 恒注 `aiEnabled`）但点击会提示「API key not configured」。若要按钮完全不出现，可把扩展设为停用状态。

## 3. 本地开发

```bash
npx pnpm install

# 数据库迁移 + 种子（本地模拟）
npx pnpm db:apply
npx pnpm db:seed

# 起 Worker（含静态前端）
npx pnpm dev:api
# 访问 http://localhost:8787

# 本地密钥（不提交，放 apps/api/.dev.vars，wrangler dev 自动读取）
echo "JWT_SECRET=$(openssl rand -hex 32)" > apps/api/.dev.vars
```

校验（门禁与 CI 一致）：
```bash
npx pnpm typecheck      # tsc 全绿
npx pnpm i18n:check     # 词条/硬编码中文/类型生成门禁
npx pnpm lint           # eslint
npx pnpm test
```

## 4. 验证清单

- [ ] `npx pnpm typecheck` 通过（API + Web + shared）
- [ ] `npx pnpm i18n:check` 通过（`FrontKey` 已含 `ai_*` 键）
- [ ] `npx pnpm build` 出 web 产物到 `apps/web/dist`（合并进 Worker 静态资源）
- [ ] 部署后后台启用 AI 扩展并填密钥 → 编辑器工具栏出现 AI 按钮
- [ ] 登录后点 AI 按钮 → 续写/润色/摘要/翻译返回文本，可「插入正文」
- [ ] 主题详情页主贴下方点「AI 摘要」→ 整篇文章生成总结，可复制
- [ ] 未登录访问 `/ai/chat` → 401；未配密钥 → 503
- [ ] Markdown 粘贴：在编辑器贴 `# 标题`、`**粗体**`、`- 列表` → 自动转富文本

## 5. 已知约束 / 待办

- **限流是内存级**（per-isolate）：免费层 Worker 多实例下计数不跨实例共享，仅为轻量防滥用，非精确配额；如需严格配额可接 KV 计数。
- **供应商端点需以官方为准**：商汤/魔搭/通义端点已按官方文档校正；各供应商模型列表会不定期调整，魔搭建议用当前在架 Model-Id，商汤在控制台开通后用标题名。端点变更改 `AI_PROVIDERS` 常量后重新部署。
