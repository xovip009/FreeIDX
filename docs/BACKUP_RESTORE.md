# D1 备份与恢复（C3）

适用：Cloudflare D1 数据库 `freeidx`（名字取自 `apps/api/wrangler.toml` 的 `database_name`）。
所有脚本在项目根目录执行；产物目录 `backups/d1/` 已被 `.gitignore` 忽略，不会进仓库。

## 1. 备份

工具：`scripts/backup-d1.mjs`（`wrangler d1 export` 的包装，带产物校验与轮转）。

| 项目 | 约定 |
|---|---|
| 频率 | 生产库**每天至少 1 次**；发版、应用迁移、后台批量导入/删除前**额外备份 1 次** |
| 保留 | 默认保留同库最近 **10** 份 `<db>-<时间戳>.sql`；`--keep 0` 关闭轮转 |
| 位置 | `backups/d1/`（本地，禁止提交）+ 可选 R2 异地 `freeidx-files` 桶 `d1-backups/` 前缀 |
| 校验 | 导出后检查文件存在且 > 32 bytes；过小直接失败，避免「备份成功但文件是空的」 |

```bash
# 远端全量（默认；自动发现业务表 + 追加 FTS5 结构 DDL，无需手工 --table）
node scripts/backup-d1.mjs
# 异地备份：本地落盘 + 上传 R2（fail-soft，上传失败不影响本地成功）
node scripts/backup-d1.mjs --to-r2
# 严格模式：R2 失败以退出码 4 结束（供 CI/定时任务告警）
node scripts/backup-d1.mjs --to-r2 --r2-strict
# 本地 wrangler dev 库
node scripts/backup-d1.mjs --local
# 只导数据、不含建表语句（恢复时不会撞 CREATE TABLE）
node scripts/backup-d1.mjs --no-schema
# 只导指定表
node scripts/backup-d1.mjs --table bbs_user --table bbs_thread
```

### FTS5 虚表（v2.9.63 起备份自包含）

库里 migration `0045_fts_search.sql` 建了 `ft_thread` / `ft_post` 两个 FTS5 **external-content** 虚表。
`wrangler d1 export` 只要库含虚表就报 `cannot export databases with Virtual Tables (fts5)`（连 `--table ft_thread` 也失败），
这是 Cloudflare 平台限制。解决方案分两步，最终备份**自包含 FTS 结构、换库恢复后搜索可用**：

1. **备份**：`backup-d1.mjs` 默认先用 `sqlite_master` 发现业务表（排除虚表与 shadow 表）一次性 `--table` 导出，
   再从 `sqlite_master` 提取 2 张虚表 + 6 个触发器的 `CREATE` DDL（`IF NOT EXISTS`）追加到 `.sql` 末尾。
   shadow 表（`*_data/_idx/_content/_docsize/_config`）不导——external-content 表的数据本就存于主表，无需备份。
   `--no-fts` 可关闭 DDL 追加；`--local` / `--table` 自定义清单时不追加。
2. **恢复**：`restore-d1.mjs` 在导入后自动对库内 FTS 虚表执行 `INSERT INTO ft_*(ft_*) VALUES('rebuild')`，
   从主表全量重建索引。`--replace` 时触发器 DDL 在 INSERT 之后才建、索引必空，rebuild 是必须的；
   `data-only` 时存量索引可能与恢复数据漂移，rebuild 同样幂等安全。dry-run 演练也会 rebuild 并提示 FTS 状态。

> FTS5 虚表与 shadow 表在 D1 中**禁止 DROP**（`SQLITE_AUTH`）。`--replace` 的 DROP 阶段已排除
> `ft_*` / `sqlite_*` / `_cf_*` 内部表；虚表靠 `CREATE ... IF NOT EXISTS` 复用、索引靠 rebuild 重建。
> 已验证：全新库 `--replace` 恢复后 `ft_thread`/`ft_post` 行数与主表完全一致（51/51、58/58）。

### 异地 R2（C1）

- 桶：`freeidx-files`（`wrangler.toml` 的 FILES 绑定），前缀 `d1-backups/`，与 `tmp/` 生命周期规则隔离。
- 凭据：优先环境变量 `CF_API_TOKEN` / `CF_ACCOUNT_ID`，缺省读项目根 `.cf_token` / `.cf_account`。
- 轮转：本地与 R2 同口径，各保留最近 `--keep` 份（默认 10）。
- fail-soft：R2 上传/轮转失败只告警、退出码仍 0；加 `--r2-strict` 才以退出码 4 结束。
- 注意：脚本必须真正**删除** `CLOUDFLARE_*` 环境变量（设空串会被 wrangler 当有效账号 → 7404）。

## 2. 恢复演练（必须先做）

```bash
node scripts/restore-d1.mjs backups/d1/freeidx-20261130XXXXXX.sql --dry-run
```

演练行为（与旧版一致，未引入任何写入）：

- 把备份导入一个**独立 `--persist-to` 临时目录**里的本地 D1（进程号命名，结束即清理）；
- 导出对象清单（`sqlite_master` 的 `type:name`）与本地终态库比对，打印新增/缺失对象；
- 打印行数对比：覆盖范围已从早期 6 张核心表扩展到 `apps/api/schema.sql` 中的**全部 55 张业务表**
  （备份与目标库都不存在的表自动跳过，适配只备份部分表的场景）；
- **全程不带 `--remote`**，不会读取、更不会写入远端库。

对象清单差异很大属正常（例如只备份了部分表）；重点确认「备份应有的对象都在、核心表行数符合预期」。

## 3. 真实恢复

默认备份（`node scripts/backup-d1.mjs` 不带 `--no-schema`）**含 CREATE TABLE**，直接把整份 SQL 灌进已有库必然报
`table ... already exists`。因此真实恢复默认走 **data-only**，并提供 **--replace** 供需要重建结构的场景。

```bash
# 远端（默认 = data-only）：过滤 CREATE TABLE，仅 INSERT OR REPLACE；目标库须已有同结构表
node scripts/restore-d1.mjs backups/d1/freeidx-20261130XXXXXX.sql
# 本地 wrangler dev 库
node scripts/restore-d1.mjs backups/d1/freeidx-20261130XXXXXX.sql --local
# 需要重建表结构：按依赖顺序 DROP 目标表后，把原始备份（含 CREATE TABLE）整库导入
node scripts/restore-d1.mjs backups/d1/freeidx-20261130XXXXXX.sql --replace
# 非交互终端 / CI：显式跳过确认（交互终端下不加此参数，会要求输入 yes）
node scripts/restore-d1.mjs backups/d1/freeidx-20261130XXXXXX.sql --yes
```

两种模式（互斥，默认 data-only）：

| 模式 | 处理 | 适用 |
|---|---|---|
| `--data-only`（默认） | 按分号切分（跳过引号内分号），丢弃 `CREATE TABLE` / `CREATE INDEX` 等建对象语句，把 `INSERT INTO` 改写为 `INSERT OR REPLACE INTO` 后导入 | 目标库已存在同结构表；发版/误删数据后的快速回滚。**这是默认可用的灾备路径** |
| `--replace` | 先用演练得到的对象清单按依赖顺序（叶子表→父表）`DROP TABLE IF EXISTS`，再导入原始备份（建表 + 数据） | 备份中含结构变更、需要整库重建；要求备份含 `CREATE TABLE` |

流程（两种模式共有）：

1. 先用临时库导入备份，拿到对象数与表行数作为预期值（与 dry-run 相同）；
2. 检查近 24h 是否有本库备份，无则告警（不自动中止，由操作者判断）；
3. **打印目标库现状**：对象数 + 各业务表行数；
4. **显式确认**：交互终端需输入 `yes`；非交互终端必须加 `--yes`，否则以退出码 4 拒绝执行（绝不默认同意）；
5. 按所选模式导入；
6. 对演练中有基线的表逐一 `SELECT COUNT(*)`，与临时库行数比对；
7. 任一表行数不一致 → 以退出码 3 失败，输出 `校验失败：... 行数与备份不一致`。

> `--data-only` 不会删除目标库中备份里没有的表/行；它只覆盖备份中出现的行。若目标是"让库与备份完全一致"，请用 `--replace`。
> `--replace` 会**物理删除**目标表，执行前务必确认已有可回滚的当前库备份。

恢复完成后建议再跑一次验收：

```bash
curl -fsS "$SITE_URL/healthz"     # status=ok 表示 D1/KV/R2 三个 binding 均可达
cd apps/api && node scripts/schema.mjs check-remote   # 若本地已应用同样迁移
```

## 4. 已知不兼容点与处理

| 场景 | 现象 | 处理 |
|---|---|---|
| 备份含 `CREATE TABLE`，目标库已有同表 | `table ... already exists` | **默认 data-only 模式已规避**（过滤建表语句 + `INSERT OR REPLACE`）；若要重建结构用 `--replace` |
| 备份只有数据（`--no-schema`），演练临时库是空的 | 演练导入失败，跳过行数比对（告警但继续真实恢复） | 先确保目标库结构与备份一致；演练价值有限时可直接恢复并依赖目标库行数校验 |
| FTS5 虚表 | 整库 `d1 export` 报 `cannot export databases with Virtual Tables (fts5)` | v2.9.63 起备份自动追加 FTS 结构 DDL、恢复自动 rebuild，见第 1 节；`--no-fts` 可退回纯业务表 |
| 演练/校验覆盖面 | 早期只覆盖 6 张核心表，列名/行数漂移发现不了 | 已扩展到 `schema.sql` 的全部业务表（55 张）；备份里没有的表自动跳过 |
| `--replace` 用于 data-only 备份 | 演练库为空 → 拿不到对象清单，脚本以退出码 6 中止 | `--replace` 必须用含 `CREATE TABLE` 的备份重新导出 |
| 非交互终端未加 `--yes` | 以退出码 4 拒绝执行 | CI / 脚本里显式传 `--yes`，不要把"无人值守"等同于"默认同意" |
| 远端导入失败（token 过期/网络） | wrangler 非零退出，脚本透传退出码 | 修复 Cloudflare 凭据后重试；不要用 `--local` 冒充远端恢复 |
