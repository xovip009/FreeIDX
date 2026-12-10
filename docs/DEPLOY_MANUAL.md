# FreeIDX · 人工在 Cloudflare 上手动部署指南

> 适用对象：不依赖 CI，**完全用 Cloudflare 控制台 + 本地 wrangler CLI**，一步一步把论坛（含 AI 大模型扩展）上线到 Cloudflare 免费层的人。
> 架构：单一 Worker `freeidx-api` 同时承载「前端静态资源 + API」，依赖三类 Cloudflare 资源——D1（数据库 `freeidx`）+ KV（缓存 `freeidx-cache`）+ R2（附件 `freeidx-files`）。
> 与 `docs/DEPLOY.md`（CI 自动部署）互补：本文只讲**人工操作路径**，每一步都给出「控制台点哪里」或「命令行敲什么」。

---

## 一、两条路径先选清楚

| 路径 | 适合 | 用到的工具 |
|---|---|---|
| **路径 A：纯控制台（Dashboard）** | 只想点鼠标、不想装 Node | 浏览器登录 Cloudflare 后台 |
| **路径 B：wrangler CLI（命令行）** | 本地已装 Node，可批量/可复现 | 终端 + wrangler（已随仓库 `pnpm` 装好） |

> **关键事实**：本项目的 D1 迁移有 **34 个 `.sql` 文件**（`apps/api/migrations/`），靠「控制台里逐个粘贴」不现实——**迁移与种子数据（seed）务必走 CLI**（路径 B 的第 5、6 步），控制台只做「建资源 + 绑变量 + 触发部署」。
> 最省事的组合 = **控制台建好三类资源 + 本地 wrangler 跑迁移/种子/部署**。下面把两种都写全，你按需取用。

---

## 二、路径 A：纯 Cloudflare 控制台操作

### 步骤 0 · 登录并确认账号
1. 浏览器打开 https://dash.cloudflare.com ，用有 **Workers 编辑权限**的账号登录。
2. 左上角确认账号里有 **Workers & Pages**、**D1**、**KV Storage**、**R2** 四个服务入口（免费层均默认开放）。
3. 记下你的 **Account ID**：右上角头像 → Account overview，或 https://dash.cloudflare.com/profile/account-api-tokens 顶部即显示。后续 CLI 会用到。

### 步骤 1 · 创建 D1 数据库
1. 左侧「Storage」→「D1」→「Create a D1 database」。
2. 名称填 `freeidx`（**必须严格同名**，代码里 `wrangler.toml` 的 `database_name="freeidx"` 已写死）。
3. 时区默认 `UTC`，创建完成，记下页面上显示的 UUID（CLI 路径要用；纯控制台可跳过）。
4. 进入该库「Settings」，**确认无绑定即可**——绑定在 Worker 侧做（步骤 4）。

### 步骤 2 · 创建 KV 命名空间
1. 左侧「Storage」→「KV」→「Create a KV namespace」。
2. 标题（Title）填 `freeidx-cache`（**必须严格同名**，`wrangler.toml` 写死）。
3. 创建完成，KV 自动分配一个 32 位 hex ID（CLI 路径回填用）。

### 步骤 3 · 创建 R2 存储桶
1. 左侧「Storage」→「R2」→「Create bucket」。
2. 桶名填 `freeidx-files`（**必须严格同名**，`wrangler.toml` 的 `bucket_name` 已写死）。
3. 位置默认，创建完成。
4. （建议）进入 `freeidx-files` →「Settings」→「Object Lifecycle Rules」→ 新建规则：
   - 前缀（Prefix）`tmp/`，过期（Days）`1` —— 与代码 `apps/api/r2-lifecycle.json` 一致，作为临时附件的最终兜底。

### 步骤 4 · 创建 Worker 并绑定三类资源
1. 左侧「Workers & Pages」→「Create」→ 选「Hello World / 从代码创建」。
2. **命名**：`freeidx-api`（**必须严格同名**，`wrangler.toml` 的 `name` 已写死）。
3. 创建后，进入该 Worker →「Settings」→「Bindings」：
   - **D1 bindings**：添加 `DB` → 选 `freeidx`。
   - **KV Namespace**：添加 `CACHE` → 选 `freeidx-cache`。
   - **R2 Bucket**：添加 `FILES` → 选 `freeidx-files`。
   - 绑定名必须分别是 `DB` / `CACHE` / `FILES`（代码 `env.DB` / `env.CACHE` / `env.FILES` 写死，错了运行时报 undefined）。

### 步骤 5 · 配置密钥（Secret）
仍在该 Worker →「Settings」→「Variables and secrets」：

| 变量 | 必填 | 说明 | 怎么生成 |
|---|---|---|---|
| `JWT_SECRET` | ✅ 必须 | 登录/CSRF 签名 | 浏览器 F12 Console 敲 `btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32))))` 生成 44 字符 base64 |
| `ADMIN_JWT_SECRET` | 建议 | 后台轨独立签名 | 同上另生成一串；不填则回退 `JWT_SECRET` |
| `SECRETS_MASTER_KEY` | 可选 | **AI/邮件等插件密钥的 AES-GCM 主密钥** | 不填则自动从 `JWT_SECRET` 派生，AI 密钥开箱可存；**一旦存过 AI 密钥不要再换它**（换了已存密钥解不开） |
| `TURNSTILE_SECRET` | 视需求 | 人机验证 | 不启用 Turnstile 可不填 |

> 注意：这些是 **Worker 级 Secret**，只能在这里（或 CLI `wrangler secret`）配。写进 GitHub Actions 的 Secrets 对本 Worker 无效（CI 部署文档里也强调过）。

### 步骤 6 · 部署前端 + API 代码
> 控制台「直接粘贴代码」只能粘单文件，本项目是 monorepo（React 前端 + Hono API + TS 构建），**无法在控制台手写代码上传**。正确做法是本地构建后用 CLI 推上去（见路径 B 第 4 步 `wrangler deploy`），控制台侧只做「验证部署成功」。
> 若坚持零命令行：可用 Cloudflare 官方的 **Git 集成**（Workers & Pages → 关联 GitHub 仓库，配置与 `deploy.yml` 等价），但那就回到 CI 路径了。

1. 本地构建后 `wrangler deploy` 成功（见路径 B），回到控制台该 Worker →「Deployments」标签：能看到最新部署、无红色报错。
2. 点「Workers URL」拿到形如 `https://freeidx-api.<你的子域>.workers.dev` 的访问地址。

### 步骤 7 · 应用数据库迁移 + 种子数据（务必走 CLI）
> 控制台**没有**「执行 34 个迁移文件」的入口。这一步只能本地 `wrangler`（路径 B 第 5、6 步）。
> 不跑迁移 = 表不存在 → 前台全站 `Server error`；不跑 seed = 无首管账号、无默认版块，登录不进后台。

### 步骤 8 · 验证
1. 访问 Worker URL → 应看到论坛首页（seed 后的「默认版块」）。
2. 用首管账号（`admin` / `123456`）登录后台（站点 URL + `/admin`），**立即改密**（后台 → 用户 → 找到 uid=1 改密）。
3. 后台 → 扩展 → 「AI 大模型接入」→ 启用，填入供应商密钥（推荐魔搭，注册送免费额度），保存。
4. 前台编辑器工具栏出现 **AI** 按钮（续写/润色/摘要/翻译），登录后点击可用；Markdown 粘贴自动转富文本。
5. 打开任一主题详情页 → 主贴正文下方出现 **AI 摘要** 按钮：点开即对整篇文章生成总结，可复制或收起。

---

## 三、路径 B：wrangler CLI 全流程（推荐，可复现）

> 前置：仓库已 `npx pnpm install`（wrangler 已装到 `apps/api`）。
> 首次使用需登录：`npx wrangler login`（浏览器授权），或用 `CLOUDFLARE_API_TOKEN` 环境变量（API Token 需含 Workers Write + D1 + KV + R2 权限）。

### 步骤 1 · 登录 Cloudflare
```bash
cd F:/WorkBuddy-wj/FreeIDX/apps/api
npx wrangler login
# 或：export CLOUDFLARE_API_TOKEN=<你的API Token>（配合 wrangler.toml 里配 account）
```

### 步骤 2 · 确认三类资源存在
`apps/api/wrangler.toml` 中的 D1/KV **已是本项目真实 ID，不是占位符**；仓库所配账号下应已有对应资源。换账号自建时才执行：
```bash
npx wrangler d1 create freeidx
npx wrangler kv namespace create freeidx-cache
npx wrangler r2 bucket create freeidx-files
```
CI 侧资源缺失默认失败；首次上线需 `workflow_dispatch` 勾 `allow_create_resources=true` 才允许自动创建。

### 步骤 3 · 核对 `wrangler.toml` 的 ID 与目标账号一致
```bash
# 查 D1 UUID
npx wrangler d1 list --json
# 查 KV ID
npx wrangler kv namespace list
# 查 R2（可选）
npx wrangler r2 bucket list
```
把查到的 **D1 uuid** 与 `[[d1_databases]] database_id`、**KV id** 与 `[[kv_namespaces]] id` 核对；若换账号部署，用查到的真实 ID 替换（不要留全零占位值）。R2 桶名固定为 `freeidx-files`，无需填 ID。

### 步骤 4 · 配置密钥
```bash
npx wrangler secret put JWT_SECRET            # 必配
npx wrangler secret put ADMIN_JWT_SECRET      # 建议
npx wrangler secret put SECRETS_MASTER_KEY    # 可选（AI 密钥加密主密钥）
# npx wrangler secret put TURNSTILE_SECRET    # 视需求
```

### 步骤 5 · 应用 34 个数据库迁移
```bash
npx wrangler d1 migrations list freeidx --remote   # 先看远端已应用了哪些
npx wrangler d1 migrations apply freeidx --remote  # 应用全部未应用的迁移（幂等）
```

### 步骤 6 · 导入种子数据（首管账号 + 默认版块 + 站点配置）
```bash
npx wrangler d1 execute freeidx --local=false --file=./seed/seed.sql
# 幂等：全部 INSERT OR IGNORE，重跑不覆盖已有数据
```

### 步骤 7 · 配置 R2 生命周期（临时附件 1 天兜底）
```bash
npx wrangler r2 bucket lifecycle set freeidx-files --file ./r2-lifecycle.json
```

### 步骤 8 · 构建前端并部署 Worker（含静态资源）
```bash
# 前端构建产物进 apps/web/dist，wrangler 会把它作为静态资源一起打包
cd F:/WorkBuddy-wj/FreeIDX
npx pnpm --filter @freeidx/web build
cd apps/api
npx wrangler deploy
```
`wrangler deploy` 成功会打印 `https://freeidx-api.<你的子域>.workers.dev` 的访问地址。

### 步骤 9 · 验证
同路径 A 步骤 8（首页 / 后台改密 / AI 扩展 / Markdown）。

---

## 四、上线后配置 AI 大模型（本项目核心新功能）

1. 后台 → 插件中心（`/admin/extensions`）→ **AI 大模型接入** → 启用。
2. 填入要用的供应商密钥（每行一个，AES-GCM 加密存储，永不回显）。端点/模型对照（已按官方文档校正）：

   | 供应商 | baseUrl | 默认模型 |
   |---|---|---|
   | 魔搭（`moka`，推荐免费层） | `api-inference.modelscope.cn/v1` | `Qwen/Qwen2.5-7B-Instruct` |
   | 千问/通义（`tongyi`） | `dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-turbo` |
   | DeepSeek | `api.deepseek.com` | `deepseek-chat` |
   | 智谱 GLM（`zhipu`） | `open.bigmodel.cn/api/paas/v4` | `glm-4-flash` |
   | 商汤 SenseNova（`tianshu`） | `api.sensenova.cn/compatible-mode/v1` | `SenseChat-Turbo` |
   | Agnes（`agnes`） | 未公开（留空，返回 503） | — |

3. 保存启用 → 前台获得两处 AI 能力（均仅登录用户可用）：
   - **编辑器工具栏 AI 按钮**（发帖/回帖/编辑）：续写 / 润色 / 摘要 / 翻译，结果可一键插入正文；
   - **文章页 AI 摘要**（主题详情页主贴下方）：对已发布文章正文一键生成总结/摘要，结果可复制或收起；未配置密钥或端点不可用时面板内提示错误。
4. 端点/模型可在后台「模型」字段自定义覆盖；改 `AI_PROVIDERS` 常量则需重新 `wrangler deploy`。

---

## 五、常见坑（人工部署高发）

1. **资源命名不一致**：D1/KV/R2/Worker 名字必须分别是 `freeidx` / `freeidx-cache` / `freeidx-files` / `freeidx-api`，绑点名必须 `DB`/`CACHE`/`FILES`。错一个 → 运行时绑定 undefined。
2. **跳过迁移**：34 个迁移必须在部署前跑完，否则「新代码 + 旧 schema」→ 全站 `Server error`。
3. **`wrangler.toml` 占位 ID 没替换**：`database_id`/KV `id` 仍是 `00000000-...` → `wrangler deploy` 报绑定不存在。
4. **密钥写错地方**：AI 密钥走 `ext:ai:secret`（后台配置，用 `SECRETS_MASTER_KEY` 加密），不是 Worker 的 `wrangler secret`。`wrangler secret` 只放 `JWT_SECRET` 等运行时密钥。
5. **前端没构建就 deploy**：静态资源是 `apps/web/dist` 产物，必须先 `pnpm --filter @freeidx/web build` 再 `wrangler deploy`，否则 Worker 上没有 SPA。
6. **首管密码没改**：seed 预置 `admin`/`123456`，生产部署务必第一时间进后台改密。

---

## 六、回滚

- **数据库回滚**：D1 迁移是「只前进不后退」设计（无 down 脚本）。代码回滚 ≠ 数据库回滚，回退旧版本前确认旧代码与新 schema 兼容。
- **Worker 回滚**：控制台该 Worker →「Deployments」→ 点历史版本 →「Rollback」；或 CLI `npx wrangler deployments rollback <version-id>`（版本 ID 在 `npx wrangler deployments list` 里查）。
