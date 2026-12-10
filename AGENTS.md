# 项目级 AI 指令

> 本文件是唯一上下文入口。它跨 IDE、跨 agent 通用。
> 项目事实必须落在 git 跟踪的文件里。IDE 私有记忆不算数。
> 本文件只放三类内容：命令与边界、跨任务恒真的环境约束、索引。
> 细节按域放在四份嵌套 `AGENTS.md`。改某域文件前，先读该域文件。
> 第一章只留高频红线。完整铁律条文已归位 `docs/system/工程纪律手册.md`。

---

## 一、命令与边界

### 1.1 元规则与现行裁定

**元规则（跨 IDE / 跨 agent）**：本文档是**唯一**上下文入口，跨 IDE、跨 agent 通用。禁止依赖任何 IDE 私有机制（如 WorkBuddy memory）传递项目事实——所有约定、状态、踩坑必须落到本仓库 git 跟踪的文件里，否则在其它工具下等于不存在。

> **本仓是样例启动项目，当前没有已部署环境（2026-11-08 老板裁定）**：本仓用来以后启动别的项目，从它复制起步。因此：
> 1. 开发时**无需考虑生产风险**。没有线上数据、没有停机窗口、没有证书与 DNS 迁移。
> 2. **部署能力必须保留**。`docs/ops/一键部署.md`、`scripts/deploy.sh`、`scripts/deploy-ecs.sh`、nginx 配置长期有效，是给新项目用的。文档只写「当前没有已部署环境」，不写「以后不部署」。
> 3. **本地数据库仍要谨慎**。只新建自己的库与账号，不删除、不改动其他项目的库与账号。
> 4. **代码与配置不写项目名**。禁止出现任何旧品牌词（含旧项目代号、旧产品名与旧域名）。名字按职责：共享包 `@app/common`、测试库 `test_japa_<hex>`、nginx 上游 `node_api`、应用账号 `app`、样例端点 `*.example.com`。判据词表在本仓品牌残留守卫内自包含登记。

> **2026-11-04 门禁停用（老板裁定，覆盖后文所有历史表述）**：commit 门禁（`pre-commit` / `commit-msg` / `pre-merge-commit` / `post-commit`）已停用，钩子装机态因机而异（判据＝`ls .git/hooks`：停用态或移入 `.git/hooks-disabled/`，或干净克隆只剩 `*.sample`），`scripts/git-hooks/` 源码与安装器保留但不默认调用。提交改为 **agent 按改动域自觉跑回归 lint／测试**（无机器拦截），`scripts/git-lock safe-commit` 降为「多会话 index 争用／`git pull` 被挡死」时的纯并发锁兜底，默认不走。冻结/受控层标记 `[FROZEN-APPROVED:<理由>]` / `[STABLE-CORE]` 降为人工纪律：仍须自觉携带，不再机器拦截。`docs/**` 下涉及 pre-commit 门禁的历史审计与踩坑记录按项目规则保留，不作为执行依据；规范性口径一律以本文件高频红线、对话协议与 `docs/system/工程纪律手册.md` §一为准。

> **新仓启用 CI（2026-12-11 老板裁定，覆盖后文所有历史表述）**：远端 CI 已启用。本地入口是 `scripts/ci.sh`。远端入口是 `.github/workflows/ci.yml`。push main 与 PR 触发 single static job：无数据库，跑静态检查与三端 lint/type-check/test。依赖 MySQL 的 Japa 与根 pytest 仍按 §1.2 由 agent 本地自觉跑。远端 CI 只作额外门禁。历史同源裁定见 `docs/testing/测试体系全貌.md` §6。

> **本机工具配置豁免（2026-11-10 老板裁定）**：`devdeck.json` 是本机 DevDeck 服务面板的工具配置。`project` 字段是工具分组键，不是应用代码／部署配置。高频红线 4「代码与配置不写项目名」不适用于本机工具配置。命名清零方案 §10.1 的「非说明性代码／配置 0 处」判据不含本机工具配置。

**第一步**：读下方「高频红线」。完整铁律条文见 `docs/system/工程纪律手册.md`。

#### 高频红线

1. 改或删文件前先 `git pull`。
2. 提交用明确路径。禁裸全量暂存。
3. 任务结束必提交并推送。顺序是 commit → `git pull`(merge) → push。
4. 远端前进用 merge，不用 rebase。
5. 先 docs 后代码。
6. 一个领域只留一个权威文件。禁复制第二份。
7. 过时结论直接改写，不追加。
8. 「已修复」须有代码、测试、状态三件。
9. 生成物禁手改。改 `canon.d/` 后跑 `canon_orchestrator --all`。改 canon 列后再跑一次 `migration:run`。
10. 判层须实调 `stability_common.classify`。禁按文件名猜。
11. 改 hooks、部署、nginx、待办、bootstrap 类文件后必跑 `--domain process`。
12. 需求处理先规划。真实 Bug 走五步闭环。候选方案须老板确认才可实施。
13. 回复约 80% 按 ASD-STE100。一句一想法。主动语态。禁分号。数字与单位留空格。

> 条文单源 = `docs/system/工程纪律手册.md`。2026-11-08 已归位：§三 3.5 禁扫区、3.6 生成物、3.7 Lucid preload，以及 §十三 回复风格全组。
> 本文件不复述条文。命中具体场景时按 3.2 权威源表读对应章节。
> asap 热修复快速通道见 [`docs/system/asap-模式.md`](/system/asap-模式)。老板显式写 asap 才触发。

### 1.2 提交前自觉回归清单

改哪端，跑哪端。完整脚本见各端 `package.json`。

| 端 | 本地启动 | 验证 |
|---|---|---|
| server | `cd server && npm run dev` | `npm run test`(japa) · `npm run lint`(tsc --noEmit) · 迁移 `npm run migration:run` |
| admin-web | `cd admin-web && npm run dev` | `npm run type-check` · `npm run test`(vitest) · `npm run lint` |
| miniprogram | 微信开发者工具构建（**本仓无 build 脚本**） | `npm run typecheck` · `npm run lint`；依赖须 `cd miniprogram && npm install --install-links=true --no-save`（漏装会让 `tests/test_wxml_handlers.py` 复红；漏 `--no-save` 会把锁翻成 copy 形） |
| 根（守卫 / 文档 / wxml 测试） | — | `python -m pytest tests/ -q`（单进程全量；可加速时按两阶段配方，见自觉回归口径第 6 条；`--lf` 只跑上次失败，**不可单独当回归结论**） |
| **域定向回归**（Node 侧：Japa + 小程序 E2E；pytest 侧：工程流程域） | — | `bash scripts/run-domain-tests.sh --staged`（自动判定命中域）；`--domain <域>`（显式，如 `item`）；`--list`（列域）；`--all`；加 `--dry-run` 只看命令不跑。**改 git hooks／部署／nginx／待办／bootstrap 类文件（含 `test.config.json`、`canon.d/deploy.yaml`、`miniprogram/version.ts`）必跑 `--domain process`**＝K4 降档的 F7 工程流程族 21 份（该族已退出 `python -m pytest tests/` 默认面；一键回全量＝`TEST_FULL_FACE=1 python -m pytest tests/ -q`，或 `--all`） |
| canon 生成 | — | `python tools/canon_orchestrator.py --all` |
| 发布 | — | `bash scripts/deploy.sh`（MP + SRV 判定）；ECS 侧 `bash scripts/deploy-ecs.sh` |

**自觉回归执行口径**（无机器拦截，靠 agent 自觉；2026-11-04 起）：
1. 按上表选**改动域**对应命令，只跑命中域；域不确定时跑根守卫 `python -m pytest tests/ -q`。
2. 改 `canon.d/`、`tools/gen_*.py`、miniprogram 页面后先跑 `python tools/canon_orchestrator.py --all`。
3. 改 `.md` 后跑 `python3 scripts/docs_lint.py --files <文件>` + `python3 scripts/check_change_linkage.py --staged`。
4. 改受控/冻结层：实调 `stability_common.classify` 判层 + 自觉携带标记 + 全量回归（见手册 §12）。
5. 跑完在回复里报读数（命令 + passed/failed），任一红先修再提交；**不得跳过、不得编造绿灯**。
6. **远端 CI 已启用**。需要加速根守卫时，自觉按两阶段配方跑：先串行 `python -m pytest -q tests/test_design_canon.py tests/test_guard_liveness.py`，再 `python -m pytest -q -n auto --dist loadfile tests/ --ignore=tests/test_design_canon.py --ignore=tests/test_guard_liveness.py`。串行组固定这两枚全局快照守卫，防 xdist 快照漂移假红。默认仍是单进程全量 `python -m pytest tests/ -q`。

### 1.3 验证收口与联动检查

开发完准备跑测试/提交前，先 `python tools/canon_orchestrator.py --all` 全量重编（7.4，幂等秒级，防 canon 守卫误红），再按 1.2 跑完改动域命令并报读数；改 `canon.d/` 后重跑 orchestrator；改库结构后同步两份 SQL。门禁停用后这一步靠自觉，不再有机器拦截。

**[改动 A 必查 B/C/D]**：开发前先读 [`docs/checklist/`](/checklist/README) 与对应域清单 → 对照「触发修改项 → 需同步修改项」核查（canon 生成链 / action 注册表 / 权限点 / 集合文档 / app.json / 版本号与 deploy.yaml / E2E 映射等）。被测试拦截后回补对应域清单的联动条目。

**功能开发流程（新功能 / 改 DB / 写后端 / 修 bug / 写测试）**：仓库根 `skills/feature-dev/`（`SKILL.md` + `references/`）提供阶段 0–9 执行流水线（定位影响面 → 方案文档 → canon 契约 → 数据层 → 测试先行 → 业务代码 → 自觉回归验收 → 文档回写 → 提交推送 → 技能自迭代），以及改动联动检查脚本 `scripts/check_change_linkage.py`（解析 `docs/checklist/*.md`，输出「改了 A 是否同步了 B/C/D」）。**本仓库做上述开发任务前，先读 `skills/feature-dev/SKILL.md`**，按其中的阶段顺序与依赖执行。提交前自觉跑 `python3 scripts/check_change_linkage.py --staged`（默认遇阻断级联动缺失即 exit 1 阻断；确属误报用 `--warn-only` 降级为告警。旧 pre-commit 钩子的 `LINKAGE_GATE_STRICT=1` 开关随 2026-11-04 门禁停用一并失效，不再作为口径）。

**第二步**：读取 [`docs/system/待办.md`](/system/待办)（当前待办与已知问题）+ `docs/system/STATE_CANON.md`（canon 自动生成状态速览，按需）；按需读取 `docs/architecture/`、`docs/data/`、[`docs/prd/README.md`](/prd/README)、[`docs/design/README.md`](/design/README)。**当前阶段 / 部署版本见 `canon.d/deploy.yaml`；历史变更记录 = `git log`**。

**Git 操作单一事实源**：沙箱已关闭（2026-08-25 用户确认，实测探针通过），git 写操作**直接执行**、不再需要「沙箱外」。其余 Git 规则见 `docs/system/工程纪律手册.md` §一，此处不重复。

### 1.4 对话协议

> 前置目标是让 agent 反思需求，不照做。后置目标是当场收口，不遗留。
> 依据与替换理由：对话协议前置三道闸与后置收口均为了当场对齐需求、不遗留问题。

#### 前置三道闸

改代码前，先过三道闸。任一闸未过，先提问，不开工。

1. **需求自洽**。检查需求内部是否冲突。检查需求与现行文档、canon、代码是否冲突。有冲突就停下报，不照做。
2. **假设显性化**。列出我将依据的假设。标出未经老板确认的假设。假设不超过 5 条。
3. **完成定义**。写清这次做完的可验证判据。判据须是可跑的命令、可看的测试、或可核的文件。

三道闸未过时，禁止开始编码。禁止用固定模板句填完三道闸。

#### 开工前必做

1. **拉取最新代码**：直接 `git pull`（merge 非 rebase）。仅 index 争用时启用 `scripts/git-lock safe-commit` 两阶段锁兜底。
2. **备运行环境**：新建 worktree、换机器、或环境可疑时，先跑 `bash scripts/bootstrap-dev.sh`。禁直接跑测试。明细见 `server/AGENTS.md` 第五章。
3. **读取项目状态**：高频红线（必读）→ `docs/system/待办.md` → `canon.d/deploy.yaml`。架构、数据、PRD、设计按需。
4. **改动 A 必查 B/C/D**：读 `docs/checklist/` 对应域清单，对照核查联动项。
5. **读本域指令**：按 3.1 索引读该域 `AGENTS.md`。

#### 后置收口

回复按「结论 / 已执行 / 下一步」三段式排版。结论先说。结尾附需求-实现对照表。

「已执行」段必须含两项：

1. **证据**。写出命令与 passed/failed 读数。禁跳过。禁编造绿灯。
2. **未闭合项**。默认 0 条。能当场修的必须当场修。只有需要外部权限或老板决策的才允许留。每条写清卡点、责任人、不做的后果。「已登记待办」不算闭环。

「下一步」只在需要老板动作时写。否则省略。

#### 输出工具优先级

**默认结构化，纯文本兜底**。给用户的回答优先用可渲染组件表达。卡片、高亮块、图表、HTML 单页、表格、时间线、步骤条、示意图、代码块，任一可用就要用。

**按内容选型**：

| 内容形态 | 首选形式 |
| --- | --- |
| 3 条及以上并列要点 | 列表或卡片 |
| 数字、对比、多字段记录 | 表格或图表 |
| 步骤、流程、架构 | 步骤条、时间线或示意图 |
| 单条风险、结论、警告 | 高亮块 |
| 原理讲解、全景说明 | HTML 单页 |

**交付前自检**。出现并列要点、对比、数字、步骤、状态任一项，先转组件。连续散文堆叠算不合格输出。

反例：一段接一段的纯文字。正例：要点列表加高亮结论加表格。

**工具名不硬绑**。各 harness 注入的工具不同。按当前上下文实际可用的选，不假设固定工具名。确实没有可用工具时，降级为简短表格并写明原因。

**数据可核**。读数、路径、时间写绝对值。三段式与需求-实现对照表照旧。

#### 任务收口必做

1. **回写项目状态**：疑点写入 `docs/system/待办.md`。完成项立即归档，禁止留表。
2. **提交并推送**：`git status` 核对 → 按 1.2 跑绿并报读数 → `git add <明确路径>` → `git commit -- <明确路径>` → `git pull`(merge) → `git push`。仅 index 争用时改用 `scripts/git-lock safe-commit` 兜底（纯锁，不跑门禁）。
3. **文档同步**：先 docs 后代码，不得执行完才补文档。

#### 需求处理

**默认先规划再动手**。唯一例外：老板给了「动作 + 目标 + 位置」的一句话小事指令（「把 X 改成 Y」），可直接执行。需要犹豫 → 先规划。

### 1.5 部署铁律（两端判定 · 一键发布）

**唯一入口**：`bash scripts/deploy.sh`（MP 小程序体验版 + SRV server 判定；admin-web 已迁 ECS nginx 托管，由 `scripts/deploy-ecs.sh` 负责）。详见 [docs/ops/一键部署.md](/ops/一键部署)；底层手动步骤见 [docs/ops/部署与-onboarding.md](/ops/部署与-onboarding)。**ECS post-receive hook 已禁用**（2026-09-07 用户裁定）：不再 push 自动发布，部署权收归 `deploy.sh` 手动驱动。

**MP 上传即成为体验版**（2026-08-20 拍板 `cli upload` 为默认动作；2026-09-30 老板逐字纠正「现在 deploy.sh 发布小程序是自动成为体验版的」）——**不存在「选为体验版」这一步，禁再提该动作、禁把「改动没看到」归因于未选版**（该误归因曾连坐多轮排障）。上传后扫码前唯一人工项＝体验成员名单（公众平台「成员管理 → 体验成员」）。

**核心原则（不可违反）**：
1. 两端独立判定，互不牵连：MP / SRV 各自比对自身基线 `.deploy-state/<unit>.sha`（gitignored，本地态），仅变更端才部署；`--force` 无视判定强制重部署。
2. SRV 命中变更后 ssh 到 ECS 执行 `bash scripts/deploy-ecs.sh deploy`（脚本内部 git fetch + reset 拉最新）；**禁止本地直接部署 server**。
3. 密钥通路现状（2026-09-17 实测）：生产密钥只在 ECS 侧 `shared/.env` 一次性配置（`deploy-ecs.sh init` 提示填写），`deploy.sh` **不调用** `load-secrets`；`scripts/load-secrets.sh` 仅用于本地/运维命令导出环境变量（真值只进当前 shell / 子进程，**从不写 `.env`、不涂改任何文件**）。真实值来自 gitignored 的 `canon.secrets.yaml`，绝不落库。
4. 易变事实只改对应 `canon.d/<域>.yaml`（如 `deploy.currentExperienceVersion` 在 `canon.d/deploy.yaml`）；`canon.yaml` 自 2026-08-18 起仅作 `!include` 装配壳、不再内联事实，勿直接改。

---

## 二、跨任务恒真的环境约束

> 本节按「框架通用／本机私事／部署事实」三段组织。写法用 ASD-STE100 短句。
> 本机私事只写探测方式，禁写死机器路径、版本号与工具链细节。
> 判据、修复命令、故障史一律按域放在四份嵌套 `AGENTS.md`。

### 2.1 框架通用（跨机恒真）

1. 三端装包必须带 `--install-links=true --no-save`。`@app/common` 是 `file:` 本地依赖：前者落实体拷贝（小程序打包不认软链），后者保住三把锁的 link 形（只带前者会把锁翻成 copy 形，`tests/test_package_lock_shape.py` 必红）。
2. 新增脚本必须双端兼容。平台差异一律运行时探测。
3. 变量紧跟中文时，必须写 `${VAR}`。
4. push 的 refspec 先组好整个字符串存入变量。push 后现查远端 tip。
5. 小程序组件 wxss 必须显式声明 `:host display`。DOM 断言一律用子串选择器。
6. 改库结构走迁移命令。`server/database/schema.ts` 是生成物，禁手改。

### 2.2 本机私事（换机先探测，禁写死）

1. 跑 server 域命令前，node 必须满足 `server/package.json` engines（`>=24.0.0`）。具体版本由 `bash scripts/bootstrap-dev.sh --check` 探测。
2. 跑 `tools/*.py` 必须用带 pyyaml 的 python。解释器由 `bash scripts/bootstrap-dev.sh --check` 探测，禁写死路径。
3. 换机或新建 worktree 后，先跑 `bash scripts/bootstrap-dev.sh`。禁直接跑测试。
4. 跑 Japa 与小程序桥测试必须关沙箱。沙箱会让 AdonisJS 冷启动超过 20 s 窗口。
5. 长时测试与部署脚本一律前台跑。后台任务拿不到沙箱豁免。
6. 判回归前，先排除环境噪声。先做基线对照或复跑。

### 2.3 部署事实（本仓当前无已部署环境）

1. dist 在本机构建。`index.html` 必须在 `ADMIN_WEB_DIST_DIR` 根目录。
2. 部署能力完整保留。`deploy.sh`、`deploy-ecs.sh`、nginx 配置、证书流程与 `docs/ops/` 全套文档长期有效，供新项目照用。
3. 端点、主机、端口、体验版本号的单源仍是 `canon.d/` 与 `docs/ops/`。当前值是样例占位（`*.example.com`），部署新项目时整体替换。
4. 本仓没有线上数据，因此没有停机窗口、回滚与证书迁移这些生产动作。禁在方案里虚构这些环节。

---

## 三、索引

> 下表是常驻索引。命中触发条件时，读对应文件。这一步是命令，不是可选建议。
> 宿主可能不按目录自动注入下表文件。命中触发条件时必须主动读取。
> 根 `AGENTS.md` 不复制下表文件的内容。单一权威源见各行。

### 3.1 按域必读

| 触发条件 | 必读文件 | 承载内容 |
|---|---|---|
| 改 `server/**`、跑 Japa、改库结构、诊断测试假红 | `server/AGENTS.md` | Node 与依赖、MySQL、AI 会话内跑测试、换机准备、假红判定纪律 |
| 改 `miniprogram/**`、写组件 wxss、写渲染级测试 | `miniprogram/AGENTS.md` | 宿主节点、模板与 DOM 断言、`.build` 缓存 |
| 改 `admin-web/**`、构建 dist、写前端守卫 | `admin-web/AGENTS.md` | dist 硬契约、Git Bash 路径换算、vitest 落点 |
| 写 shell 脚本、跑部署、连 ECS、跑 git 推送 | `scripts/AGENTS.md` | 双端兼容、shell 引用、macOS 工具链、ECS、门禁历史 |

### 3.2 权威源

| 领域 | 唯一权威文件 |
|---|---|
| 铁律全文 | `docs/system/工程纪律手册.md` |
| 当前待办与已知问题 | `docs/system/待办.md` |
| 当前阶段与部署版本 | `canon.d/deploy.yaml` |
| 历史变更记录 | `git log` |
| 改动联动清单 | `docs/checklist/` |
| 功能开发流水线（阶段 0–9） | `skills/feature-dev/SKILL.md` |
| 环境与部署文档 | `docs/ops/` |
| canon 自动生成状态速览 | `docs/system/STATE_CANON.md`（按需） |
| 架构 / 数据 / PRD / 设计 | `docs/architecture/`、`docs/data/`、`docs/prd/README.md`、`docs/design/README.md`（按需） |
| 测试体系架构与运行方式 | `docs/testing/测试体系全貌.md`（该域唯一权威 SSOT）；命令速查 = `docs/testing/README.md` |
| 测试性能与优化 | 本文件 §1.2 第 6 条两阶段配方（测试加速命令单一权威源） |
