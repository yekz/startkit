---
name: feature-dev
description: 功能开发技能。在本仓库做新功能开发、改数据库结构、写 server/admin-web/miniprogram 代码、修 bug、写测试、跑回归与提交时使用。提供阶段 0–9 流水线（定位影响面 → 方案文档 → canon 契约 → 数据层 → 测试先行 → 业务代码 → 自觉回归 → 文档回写 → 提交推送 → 技能自迭代）及各阶段依赖与出口门禁；给出工程铁律、改动联动、canon SSOT、Lucid 规范与定向回归的文档指路索引（规则正文以 docs/ 与 canon.d/ 为单一真相，本技能只指路不复制）。含自迭代：发现技能遗漏先提案经用户确认，再改源并重装软链。
agent_created: true
---

# 功能开发技能

> 本技能面向样例启动框架仓库。它是本仓唯一项目级技能，不含业务语义。
> 规则正文的真相在 `docs/` 与 `canon.d/`。本技能只指路，不复制。

## 核心原则（贯穿全程）

1. **单一权威源**：每个领域只读一个权威文件。文档更新以文档为准。
2. **文档先行**：先方案文档，再代码。开发中与收尾都回写。
3. **约束从严**：字段能 NOT NULL 就 NOT NULL。能加外键就加外键。
4. **轮子优先**：框架与本仓已有能力必须先复用，禁自造。
5. **测试驱动**：先写测试，再写代码。基线数据走 factory/seeder，造数服从产品语义。
6. **自愈**：自己引入的类型错误与测试失败，自己修完再交付。

---

## 流水线（阶段 0–9，按依赖顺序执行，不可跳步）

| 阶段 | 名称 | 依赖 | 出口门禁 |
|---|---|---|---|
| 0 | 定位影响面 | — | 已判定稳定性分层，联动清单已核对 |
| 1 | 三道闸 + 方案文档 | 0 | `check_docs_quick.py` 绿 |
| 2 | canon 契约层 | 1 | `canon_orchestrator.py --all` 零 diff |
| 3 | 数据层（迁移 → 关系 → factory → seeder） | 2 | `check_factory_sync.py --check` 无新增缺列 |
| 4 | 测试先行 | 3 | 新测试先红（修复类另做红验证） |
| 5 | 业务代码 | 4 | 代码自审（preload / 轮子 / 命名 / version） |
| 6 | 自觉回归验收 | 5 | 命中域读数全绿 |
| 7 | 文档回写与进度同步 | 6 | 待办无残留，docs_lint 绿 |
| 8 | 提交与推送 | 7 | push 成功，远端 tip 已核 |
| 9 | 技能自迭代（发现遗漏时） | 8 | 用户确认 + CHANGELOG + 重装 |

阶段逐条展开见 `references/pipeline-details.md`。每阶段该读哪份文档见 `references/navigation.md`。

### 阶段 0 · 定位影响面（必做）

1. 读 `docs/checklist/README.md`，按改动域打开 `docs/checklist/01`–`08` 对应清单，逐条核对「需同步修改项」再动手。
2. 判定稳定性分层。冻结/受控清单 SSOT = `canon.d/stability.yaml`：
   ```bash
   python3 -c "import yaml;d=yaml.safe_load(open('canon.d/stability.yaml',encoding='utf-8'));print(d['frozen']['values']);print(d['controlled']['values'])"
   ```
   判层用 `scripts/lib/stability_common.py` 的 `classify`，禁按文件名猜。
3. 冻结层改动须用户批准，commit 带 `[FROZEN-APPROVED:<理由>]`。受控层改动须 `[STABLE-CORE]`，并跑全量回归。

### 阶段 1 · 前置三道闸 + 方案文档

- 三道闸（任一未过先提问，不开工）：**需求自洽**（与现行文档/canon/代码冲突即停下报）、**假设显性化**（列假设，标未确认项，不超过 5 条）、**完成定义**（可跑命令、可看测试、可核文件）。
- 方案 / 审计 / 探索稿落 `docs/方案/YYYY-MM-DD-标题.md`，登记 `docs/方案/INDEX.md`，挂 `docs/_sidebar.md`。
- 出口：`python3 scripts/check_docs_quick.py docs/方案/<文件>.md` 全绿。

### 阶段 2 · canon 契约层（数据契约唯一入口）

- 先改 `canon.d/*.yaml`，再跑统一归口：
  ```bash
  python tools/canon_orchestrator.py --all
  ```
- 生成物禁手改：`server/database/migrations/100_init_mysql_schema.ts`、`server/app/models/*.ts`、`canon-*.generated.*`、`docs/data/COLLECTION_FIELDS.md`、`docs/data/RELATIONS.md`。
- `server/database/schema.ts` **不在** orchestrator 归口内。改列后另跑 `cd server && npm run migration:run` 重生成（读活库）。
- 出口：`--all` 跑绿，工作树零新改动。

### 阶段 3 · 数据层（严格按此顺序）

1. **迁移**：结构变更由 canon 驱动重编，禁手改 100。新字段默认 NOT NULL。可空仅限时间列 / 层级 parent / JSON / 可选附件 / 审计字段。外键由 `canon.d/data.relations.yaml` 派生。
2. **模型关系**：新增外键双向声明（子 `belongsTo` + 父 `hasMany`）。同表多外键显式 `property`。
3. **Factory**：`server/database/factories/<collection>_factory.ts` 覆盖全部 NOT NULL 列。
4. **Seeder**：基线 `01_BaselineSeeder.ts`，业务 `04_database_seeder.ts`。造数服从 `canon.d/data.rules.yaml` 的产品语义。
- 本地重置：`cd server && npx tsx ace.ts migration:fresh` → `npx tsx ace.ts db:seed`（seeders 按 01–04 文件顺序执行）。
- 出口：`python tools/check_factory_sync.py --check` 通过（FK 占位 warning 不阻断）。

### 阶段 4 · 测试先行（TDD）

- 先写测试再写业务代码。落点：server Japa `server/tests/*.spec.ts`；守卫 pytest `tests/*.py`；admin-web vitest `admin-web/src/**/*.test.ts`；小程序 node:test `tests/miniprogram/*.test.js`。
- 新测试文件必须入册：`python3 scripts/sync_test_config.py --prune`。漏登记 = 回归面假绿。
- teardown 只回收本 spec 创建的数据，禁全表删。共享测试库被污染的症状是「全量跑才红、单跑不红」。
- 修复类改动另做**红验证**：临时移除修复，确认测试真能变红，再恢复。
- 出口：新测试先红。

### 阶段 5 · 业务代码

- 分层：controller 只做「校验 → 委托 service → transformer 出参」。事务与业务下沉 service。
- 关联加载一律 Lucid `preload`，禁 `whereIn + Map` 名称反查。例外：范围过滤 / 权限解析 / timeline JSON 反查 / `withTrashed`。
- DB 列与模型属性均为 **snake_case**。模型必须 `extends AppBaseModel`。
- 轮子优先：校验 `validateSchema()`、日期 `@app/common` fmt（东八区）、日志 logger（禁 `console.log`）、并发 `@adonisjs/lock`、文件 Drive、事务 `lucidDb.transaction()`、错误码 `app/services/util.ts`、租户隔离 `auth/team-access.ts`、乐观锁 `services/lib/concurrent-write-guard.ts`。
- 乐观锁域（team / role / category）transformer 必须输出 `version`（`src.version ?? 1`）。
- 出口：代码自审通过。

### 阶段 6 · 自觉回归验收

1. 先全量重编（幂等秒级）：`python tools/canon_orchestrator.py --all`。
2. 域定向回归：`bash scripts/run-domain-tests.sh --staged`。改 hooks / 部署 / nginx / 待办 / bootstrap 类文件 → 必跑 `--domain process`。
3. 端级按需：server `bash scripts/git-hooks/server-tsc-gate.sh`；miniprogram `npm run typecheck` + `npm run lint`；admin-web `npm run type-check` + `npm run test` + `npm run lint`。
4. 全量守卫：`python3 scripts/sync_test_config.py --check`、`python3 scripts/docs_lint.py`、`python3 scripts/check_change_linkage.py --staged`。
5. 受控/冻结层改动：`bash scripts/verify_ssot.sh`，并自觉携带 `[STABLE-CORE]` / `[FROZEN-APPROVED:<理由>]`。
6. 测试预算：Japa 与小程序 E2E 不跑全量，按域定向。根 `python -m pytest tests/ -q` 全量面只在收口批跑一次。
- 出口：命中域读数全绿。回复报读数（命令 + passed/failed），禁编造绿灯。

### 阶段 7 · 文档回写与进度同步

1. 过时结论直接改写，不追加新旧两套说法。
2. 回写 `docs/system/待办.md`：完成项删行归档，禁残留「已完成」行。
3. 触及 canon / 生成器 → 再跑 `python tools/canon_orchestrator.py --all`。
4. 疑点报告写入待办：P0/P1 用 🔴，P2/P3 用 🟡。
- 出口：待办无残留，docs_lint 绿。

### 阶段 8 · 提交与推送

```bash
git status                        # 核对改动面，禁裸全量暂存
git add <明确路径>
git commit -- <明确路径>          # 路径限定，绝不卷入他人 WIP
git pull                          # merge 非 rebase，仅在已 commit 后
git push
```

- 多会话 index 争用或 `git pull` 被他人 WIP 挡死时，用 `scripts/git-lock safe-commit` 兜底（纯并发锁）。
- 受控层提交带 `[STABLE-CORE]`，冻结层带 `[FROZEN-APPROVED:<理由>]`。标记是人工纪律，无机器拦截。
- 出口：push 成功，`git rev-parse HEAD` 与远端 tip 一致。

### 阶段 9 · 技能自迭代（发现遗漏时，收尾必查）

触发信号（下次会话若仍会踩，即算遗漏）：

1. 按本技能执行却回归变红，根因是技能流程缺项。
2. 技能指路的文档、脚本、命令与仓库现状不符。
3. 用户纠正了技能指导的做法，且该做法会复发。
4. 实际开发流程与技能描述不一致，且实际做法更对。
5. 同类遗漏第二次出现。

执行流程：

1. 向用户提 diff 级提案：位置（文件 + 小节）｜现状｜拟改｜理由（触发信号 + 实证）。禁未确认先改。
2. 确认后改 `skills/feature-dev/` 源文件，并在 `CHANGELOG.md` 追加一行。
3. `bash skills/feature-dev/scripts/install-skill.sh` 重装（幂等）。description 变更须新会话才进加载列表。
4. 技能改动并入当次提交。

边界：仓库文档自身的遗漏 → 修文档并指路，不把正文抄进技能。

---

## 修 Bug 分支（五步闭环）

**先定环境**：排查前确认 dev 还是生产，不确定先问用户。dev = 本地 `127.0.0.1:3340`。生产端点见 `docs/ops/ENV_REFERENCE.md`。两端数据库与密钥不同，判错方向全错。

1. 核实确认：复现 + 日志。
2. 深度归因：禁凭表象臆断。
3. 测试体系反思：盲区、用例数据、测试基座盘点。
4. 改进方案：≥2 个候选，含权衡。
5. 用户确认/选择后才可实施。反馈闭环是决策节点，禁未确认先编码。

---

## 文档指路索引（规则真相在这里）

| 要知道什么 | 读哪里 |
|---|---|
| 全部工程铁律（§一–§十三） | `docs/system/工程纪律手册.md` |
| 对话协议、三道闸、收口格式 | `AGENTS.md` 1.4 |
| 改了 A 要同步 B/C/D | `docs/checklist/README.md` → `01`–`08` 域清单 |
| canon 各域职责与生成链 | `canon.d/*.yaml`、`tools/canon_orchestrator.py` |
| 数据库字段口径 | `docs/data/字段口径.md`、`docs/data/COLLECTION_FIELDS.md`、`docs/data/RELATIONS.md` |
| 稳定性分层 | `canon.d/stability.yaml`、`docs/architecture/稳定性分层治理.md` |
| 当前架构 | `docs/architecture/系统架构.md` |
| 测试与造数体系 | `docs/checklist/07-testing.md`、`server/AGENTS.md` |
| 域定向回归域表 | `canon.d/test-domains.yaml`、`scripts/run-domain-tests.sh --list` |
| 术语与版本 | `docs/system/术语与版本.md` |
| E2E 用户故事映射 | `docs/prd/US-清单.md` |
| 部署 | `docs/ops/一键部署.md` |

---

## 联动检查脚本

`scripts/check_change_linkage.py` 解析 `docs/checklist/*.md`（唯一规则源），输出「改了 A 是否同步了 B/C/D」。

```bash
python3 scripts/check_change_linkage.py                # 工作区改动（含未跟踪新文件）
python3 scripts/check_change_linkage.py --staged       # 提交前自觉回归
python3 scripts/check_change_linkage.py --diff HEAD~1  # 指定提交
python3 scripts/check_change_linkage.py --rule 08      # 只看 server 域
python3 scripts/check_change_linkage.py --warn-only    # 降级不阻断
```

退出码：0 无阻断 / 1 有阻断级缺失 / 2 环境错误。

---

## 常用命令速查

```bash
# canon 契约
python tools/canon_orchestrator.py --all

# 数据库
cd server && npx tsx ace.ts migration:fresh
cd server && npx tsx ace.ts db:seed
cd server && npm run migration:run            # 重生成 server/database/schema.ts
python tools/check_factory_sync.py --check

# 回归（按域定向；全量 Japa/MP 不跑）
bash scripts/run-domain-tests.sh --staged
bash scripts/run-domain-tests.sh --domain process
bash scripts/git-hooks/server-tsc-gate.sh
(cd miniprogram && npm run typecheck && npm run lint)
(cd admin-web && npm run type-check && npm run test && npm run lint)
python3 scripts/sync_test_config.py --check
python3 scripts/docs_lint.py
python3 scripts/check_change_linkage.py --staged
bash scripts/verify_ssot.sh                   # 受控/冻结层改动必跑

# 环境
bash scripts/bootstrap-dev.sh --check         # 换机/新 worktree 先跑
```
