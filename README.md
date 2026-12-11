<h1><img src="docs/assets/logo.png" alt="框架 Logo" width="48" height="48" style="vertical-align:-8px;margin-right:12px;object-fit:cover;object-position:50% 42%">低能 AI 模型也能轻松驾驭的应用开发框架</h1>

面向 AI 协作者的应用开发启动框架。让能力较弱的模型也能稳定产出生产级代码。

> **核心判断**：大模型受限于固有的`智能程度`、`随机性`与`上下文窗口`，AI 协作者存在两类结构性失效。首要实践不是要求 AI 更细心，而是从机制上消除出错机会。

两类结构性失效及对应做法：

- `改不全`（跨文件同步缺失，改 A 漏 B/C）→ 关键决策固化为`单一事实源`、`生成物`、`联动清单`与`自动守卫`，机器对产物做`确定性验收`。
- `越改越漂移`（副本越多，版本分叉越严重）→ 事实只写一处，其余派生；改动触发`联动核对`，偏离即被守卫拦下。

框架的另一面是`工程化自动发现与纠正问题`：守卫、联动核对与确定性验收把出错机会压到最低，偏离规范即被机器拦下。AI 仍保有`充分自由度`，只是被规范与流程很好地引导。

### 开源的意义

开发偏好因人而异，所用 Agent 与 harness 的智能程度也各不相同，开发框架理应按各自需要定制。本仓开源不是提供一套开箱即用的通用框架，而是公开一份`工程实践样本`。若你也在用 AI 开发，遇到棘手问题，可让 AI 参考本仓做法：

- 反复`改不全` → 参考事实单源与生成物机制。
- `越改越漂移` → 参考联动清单与守卫配置。
- 需要让较弱模型稳定产出 → 参考流程规范与引导方式。

### 实证

本仓从真实已上线的生产项目剥离而来，开发过程中甚至使用过 `hy3` 这类能力较弱的模型完成部分功能。这正说明本框架`不挑模型`：无论模型强弱，只要遵循规范与引导，都能稳定产出。

## 一、工程手段全景

本仓的工程手段按软件开发的常见层次组织。这是工程师熟悉的主轴；每章另标一个`失效视角`，说明这一层主要防的是哪类 AI 失效。两个视角正交：主轴回答「这是什么、在哪一层」，副轴回答「它为什么存在」。

> **失效视角速记**：`改不全`＝跨文件同步缺失；`漂移`＝副本越多越不一致；`执行缺口`＝规则写了没人执行；`能力不稳`＝弱模型产出不稳定。

| 开发层次 | 天然风险 | 软件工程定性 | 主要手段 | 失效视角 | 章节 |
|---|---|---|---|---|---|
| 协作上下文 | 换工具后事实丢失 | 知识断裂 | 单一入口、按域必读、权威源表 | 改不全 | 二 |
| 数据与契约 | 改 schema 漏 model、漏生成物 | 契约漂移 | canon SSOT、生成物禁手改、统一归口 | 改不全 / 漂移 | 三 |
| 需求到代码 | `SPEC → 文档 → 代码 → 测试` 脱节 | 一致性漂移 | 文档编译、文档守卫、改动联动清单 | 改不全 / 漂移 | 四 |
| 前端 UI 设计 | 视觉双源、对比度回退 | 设计漂移 | 令牌单源、一次发射、设计守卫 | 漂移 | 五 |
| 测试与验收 | 规则写在文档里没人执行 | 执行缺口 | 五运行器、守卫名册、域定向回归 | 执行缺口 | 六 |
| 长效维护 | 加功能零测试、豁免偷偷放宽、重复踩同一坑 | 劣化累积 | 棘轮、稳定性分层、踩坑沉淀 | 漂移 | 七 |
| 多 agent 并行 | 会话争用 index、误动他人 WIP、共享库串味 | 并发冲突 | git-lock 兜底、路径限定提交、库隔离 | 执行缺口 | 八 |
| 发布与运维 | 多会话覆盖、误发未变更端 | 发布失控 | 两端判定、部署锁、版本配对 | 执行缺口 | 九 |
| 工程底座 | 换机跑不起来、规则散落 | 复用障碍 | 仓库结构、上手脚本、规则入口、铁律 | — | 十 |

## 二、协作上下文层

- `天然风险`：换 IDE、换 agent、换会话后，项目事实从记忆里丢失，AI 凭印象踩已知的坑。
- `软件工程定性`：知识断裂——上下文没有单一权威载体。
- `失效视角`：主要防 `改不全`，同时抑制 `漂移`。

### 工程手段

[`AGENTS.md`](AGENTS.md) 是唯一上下文入口，跨 IDE 与跨 agent 通用。项目事实必须落 git 跟踪文件，IDE 私有记忆不算数。入口只放命令边界、恒真环境约束与索引；细节按域放四份嵌套 AGENTS.md。宿主不自动注入时，命中触发条件必须主动读取。

[`docs/system/工程纪律手册.md`](docs/system/工程纪律手册.md) 的 AI 维护者专章给出 C0–C7 编辑清单。核心动作是开发前先核对[改动清单](docs/checklist/README.md)，单源事实只改真源，提交前跑文档守卫。

### 具体组件

| 机制 | 做法 | 拦截的失效 |
|---|---|---|
| 高频红线 | 13 条最高频且代价最大的规则置顶。完整铁律归位[工程纪律手册](docs/system/工程纪律手册.md) | AI 不读长文，反复犯同一类错 |
| 按域必读索引 | server、miniprogram、admin-web、scripts 四域按触发条件指向专属 AGENTS.md。明写这是命令不是建议 | 不知该读哪份，凭主记忆踩域内已知坑 |
| 权威源表 | 每领域只留一个权威文件。铁律看手册，待办看待办表，版本看 canon，历史看 git log | 同一事实多副本，抄错抄旧 |
| 前置三道闸 | 需求自洽、假设显性化、完成定义可验证。任一未过先提问，不开工 | 照做冲突需求，隐性假设返工，做完无法验收 |
| 开工前必做 | 拉代码、备环境、读状态、查联动、读域指令，按固定顺序 | 先编码后 pull，漏查联动与域指令 |
| 后置收口 | 结论、已执行、下一步三段式加需求-实现对照表。证据必须含命令与读数。未闭合项默认零 | 结论埋没，编造绿灯，把能当场修的拖到下一轮 |
| 输出工具优先级 | 并列要点转列表或表格，步骤转流程，风险转高亮块 | 连续散文堆叠，读数与路径难核 |
| 任务收口 | 疑点回写待办。完成项立即归档。提交顺序固定为 commit、git pull merge、push | 只提交不推送，漏写状态 |
| 需求处理 | 默认先规划。唯一例外是给了动作、目标与位置的一句话小事 | 犹豫任务直接动手 |
| 门禁与 CI 口径 | commit 门禁已停用。远端 CI 作为额外门禁。agent 仍按改动域自觉跑回归并报读数 | 把没人拦当成不用跑 |
| 回复风格 | 约八成按 ASD-STE100。一句一想法，主动语态，禁分号 | 长句堆叠，模糊词导致难核 |

## 三、数据与契约层

- `天然风险`：数据库字段、模型、API 契约存在多副本。改 schema 漏 model、漏生成物、漏文档。
- `软件工程定性`：契约漂移（schema drift）——单一事实源缺失。
- `失效视角`：同时防 `改不全` 与 `漂移`。

### 工程手段

事实链路只有一条。

```text
canon.d/<域>.yaml  →  canon.yaml（!include 装配壳）  →  gen_*.py / build_docs.py
→  docs_dist/（产物，git 不跟踪）  →  validate_canon / docs_lint / check_ssot + pytest 守卫
```

易变值只写 [`canon.d/`](canon.d/) 下的 `*.yaml`。生成物由生成器覆盖，手改没有持久性。改 canon 后只跑 [`python tools/canon_orchestrator.py --all`](tools/canon_orchestrator.py)，源到动作的映射与依赖排序收在单一编排器。库结构改动走迁移命令，`server/database/schema.ts` 由 `migration:run` 生成，禁手改。

### 具体组件

| 机制 | 做法 | 防漂移效果 |
|---|---|---|
| 事实只写 canon | 易变值只在 `canon.d/*.yaml`。项目名只在 `canon.d/config.yaml` 的 `system.project_name` | 只有一处可写，其余只留指针 |
| 生成物禁手改 | `canon-*.generated.*`、`docs/data/COLLECTION_FIELDS.md`、`docs_dist/` 由生成器覆盖。`server/database/schema.ts` 另由 `migration:run` 生成 | 手改没有持久性 |
| 统一归口 | 改 canon 后只跑 [`python tools/canon_orchestrator.py --all`](tools/canon_orchestrator.py)。源到动作的映射与依赖排序收在单一编排器 | 消灭局部刷新遗漏 |

## 四、需求到代码一致性层

- `天然风险`：产品 `SPEC`、文档、代码、测试各自演进。文档断链、术语漂移、版本声明过时，改了代码没同步文档与测试。
- `软件工程定性`：一致性漂移——需求到实现的追溯链断裂。
- `失效视角`：同时防 `改不全` 与 `漂移`。

### 工程手段

模板进 git，产物不进。文档用 `{{path}}` 值注入与 `GEN:BLOCK` 块注入，编译入口是 [`tools/build_docs.py`](tools/build_docs.py)，产物横幅带源 sha，读者一眼识别机器来源。文档说法与校验规则同源，避免文档升版而守卫仍查旧版。

改动联动清单是「改 A 必查 B/C/D」的唯一来源。脚本读取 staged 变更逐条核对，不内置规则副本。每份清单写清触发模式、需同步修改项与失败表现。

### 具体组件

| 机制 | 做法 | 防漂移效果 |
|---|---|---|
| 文档编译 | `{{path}}` 值注入与 `GEN:BLOCK` 块注入。模板进 git，产物不进。产物横幅带源 sha | 读者一眼识别机器来源，可比对新鲜度 |
| 文档守卫 | [`scripts/docs_lint.py`](scripts/docs_lint.py) 查死链、反引号路径、术语禁用词、版本断言、孤儿页与 gitignored 死指针。`--files` 可定向快检 | 把 AI 最易漏改的四类场景机器化 |
| 标记同源 | [`docs/system/术语与版本.md`](docs/system/术语与版本.md) 的 `lint:version` 与 `lint:term` 被 docs_lint 直接读取 | 文档说法与校验规则同源，不会文档升版而守卫仍查旧版 |
| 版本五轴解耦 | 体验版号、发布代次、设计版本、后台构建戳、内部包版本各有单源与机器闸。混改会同时废掉两条守卫 | 禁止用一个轴代打另一个轴 |
| 守卫配置 SSOT | `canon.d/guards.yaml` 是豁免与阈值唯一入口。每个类别必须有 note。增删由指纹快照检测 | 放宽闸门必须显式留痕 |
| 漂移自证 | `validate_canon.py` 用事实表扫描代码与文档，并做 fact self check。判据坏掉即 fail-closed | 防闸门恒不命中的假绿 |
| 度量反转 | 用漂移率、断链数与 lint 通过率衡量文档质量，不用字数与覆盖率 | 减少制造改不全的动机 |

#### 改动联动清单

[`docs/checklist/`](docs/checklist/) 的 8 份清单是联动规则的唯一来源。[`scripts/check_change_linkage.py`](scripts/check_change_linkage.py) 读取 staged 变更并逐条核对。

- 严重级别分 BLOCK、WARN 与 INFO。无显式锚点时按关键词启发判断。
- 专项机检查新增小程序页面是否登记 app.json。人工项恒列待办。
- 阻断级缺失未补齐即退出码一，并打印待补项。确属误报可用 `--warn-only` 降级。
- 改 Markdown 后跑 `python3 scripts/docs_lint.py --files <文件>` 与 `python3 scripts/check_change_linkage.py --staged`。

## 五、前端 UI 设计层

- `天然风险`：视觉规范存在双源。主题、令牌、组件在代码与画布上各写一份，改一处漏另一处，对比度悄悄回退。
- `软件工程定性`：设计漂移——渲染事实源与契约事实源分叉。
- `失效视角`：主要防 `漂移`。

### 工程手段

设计体系分三层。契约事实源是 [`canon.d/design.yaml`](canon.d/design.yaml)，渲染事实源是 `miniprogram/styles/themes/*.wxss`，画布只是视觉投影。漂移优先级是 canon 大于 wxss 大于画布，交叉比对由 `tools/validate_design.py` 执行。

### 具体组件

| 机制 | 做法 |
|---|---|
| 主题单源 | `themeRegistry` 存视觉字段。`themeGroups` 是唯一分组轴。`defaultTheme` 必须三方一致。新增主题只改 canon |
| 一次发射 | [`tools/gen_theme_code.py`](tools/gen_theme_code.py) 同时生成主题表、后端白名单块、测试期望与样式导入列表。缺生成块标记即 fail-loud |
| 双值切换 | 手选值存本地与账户。生效值由系统深浅档映射得到。白名单校验，脏值回退默认。深浅变化运行期响应 |
| 两端持久化 | 小程序走 `sy_theme` 与 `users.theme`。后台按 openid 存 `user_prefs`，切换时覆盖 CSS 变量与深色 class |
| 变量契约 | 页面与组件只准 `var(--xxx)`。状态色从 canon 派生到生成物。业务层引用未定义 token 即幽灵 token |
| 生成文档 | [`docs/design/DESIGN_CANON.md`](docs/design/DESIGN_CANON.md) 整篇由块渲染。组件演示页从 canon 分类与主题派生 |

一致性由下列守卫拦截。

- [`tests/test_design_canon.py`](tests/test_design_canon.py)：契约值一致、白名单双向、组件对账、对比度无新增失败、幽灵 token、版本声明，以及每类规则的注入自证。
- `tests/test_themes.py` 与 `tests/test_theme_contrast.py`：主题齐全、变量契约、后端白名单、页面 class 绑定、文字对比度。
- `tests/test_components.py` 与 `tests/test_design_debt.py`：组件清单对账与设计债基线。
- `tools/ssot_route.py`：按 staged 文件派发守卫组合，避免全量重跑，也避免漏跑。

## 六、测试与验收层

- `天然风险`：规则写在文档里却没人执行，新测试漏登记造成回归面假绿，扫描型守卫腐化后恒不命中。
- `软件工程定性`：执行缺口——约定与自动检查之间没有闭环。
- `失效视角`：主要防 `执行缺口`。

### 工程手段

唯一权威是 [`docs/testing/测试体系全貌.md`](docs/testing/测试体系全貌.md)。该文件禁止写死用例数，统计由命令动态取。commit 门禁已停用，远端 CI 作为额外门禁；改哪端跑哪端，报命令与 passed/failed，禁跳过、禁编造绿灯。

### 具体组件

| 运行器 | 被测对象 | 入口 |
|---|---|---|
| pytest | 机器强制规则守卫：架构、主题、组件、作用域、E2E 契约、结构治理 | `tests/*.py` |
| node:test | 小程序逻辑 E2E | `tests/miniprogram/*.test.js` |
| Japa | server 后端集成测试 | `server/tests/*.spec.ts` |
| Playwright | 后台主链路 UI 冒烟，需 `ADMIN_OPENID` 与已部署后端 | `tests/e2e/admin.spec.ts` |
| Vitest | 前端组件与逻辑单测 | `admin-web/src/**/*.test.ts` |

闸门与在册机制如下。

- **守卫名册**：`canon.d/guards.roster.yaml` 由生成器产出。`tests/test_guard_liveness.py` 查名册全覆盖与死输入交代。
- **测试在册**：`test.config.json` 登记 pytest、japa、node_test、vitest 四个系统的文件集合。Playwright 不在册，它需 `ADMIN_OPENID` 与已部署后端，只在发布前人工跑。`python scripts/sync_test_config.py --check` 查出未登记文件。新测试漏登记即回归面假绿。
- **域定向回归**：`canon.d/test-domains.yaml` 定义触发与四件套命令。`bash scripts/run-domain-tests.sh --staged` 自动判域。改 hooks、部署、nginx、待办、bootstrap 必跑 `--domain process`。
- **自觉回归**：commit 门禁已停用。远端 CI 已启用，仅作为额外门禁。改哪端跑哪端，报命令与 passed/failed。禁跳过，禁编造绿灯。根守卫可用两阶段配方加速。
- **守卫的守卫**：扫描型守卫必须有必失败探针。喂违规样本不红即视为空壳。豁免清单带 note 与到期日。

## 七、长效维护层

- `天然风险`：加功能零测试悄悄合入，豁免与清单悄悄放宽，旧品牌回流，密钥误入 git。
- `软件工程定性`：劣化累积——质量基线缺乏单向约束。
- `失效视角`：主要防 `漂移`。

### 工程手段

棘轮只准收紧：上限只减不增，基线只进不退。新增豁免必须写理由并更新快照，到期未重审即 fail-closed。稳定性分层、品牌清零、密钥隔离与待办纪律共同兜住长期演进。

### 具体组件

棘轮清单：

| 棘轮 | 判据 | 工具与配置 |
|---|---|---|
| 覆盖欠账 | 五项欠账上限硬零。加功能必须同步补测，新增未覆盖即红 | [`canon.d/guards.yaml`](canon.d/guards.yaml) 的 `coverage.ratchet`。[`tools/coverage_ratchet.py`](tools/coverage_ratchet.py) 支持 `--snapshot`，到期日强制续审 |
| node 侧 action 覆盖 | 已注册但未覆盖的 action 必须包含于基线，且基线不得残留已消失 action | `node_ratchet.baseline`。`tests/test_action_routes_guard.py` 的 ARCH-19，支持 `--snapshot` |
| 覆盖去重 | 每 action 的权威契约恰一份。冗余副本上限零。跨轨双钉数不得上涨，下压未同步也判红 | [`canon.d/test-dedup.yaml`](canon.d/test-dedup.yaml)，[`tools/gen_dedup_matrix.py`](tools/gen_dedup_matrix.py) |
| 跨轨扫描面下限 | 扫描器正则腐化导致账本静默变空即红。删一腿前必须做变异实验，确认另一腿会红 | `cross_track.floors`，`tests/test_dedup_family.py` |
| 守卫指纹 | 豁免与稳定性清单增删必须更新 sha256 快照，并附理由 | `tests/test_guards_ratchet.py` |
| 行号锚 | 规则注册表的测试落点锚基线。基线外新位点判红，基线内消失提示重钉 | `tools/snapshot_rules_anchor.py` |
| 台账反向完备 | 未注册 action、店围栏豁免、写类 action 无权限点三类台账都做反向完备检查，防开洞 | `canon.d/guards.yaml` 各台账段 |
| 设计裸值 | 十六进制色、rgba、字号与间距的裸值基线只降不升 | `tools/validate_design.py`，`canon.d/guards.yaml` |

其它护栏：

| 机制 | 做法 |
|---|---|
| 稳定性分层 | 冻结、受控、活跃、自由四层。事实在 [`canon.d/stability.yaml`](canon.d/stability.yaml)。判层必须实调 `stability_common.classify`，禁按文件名猜。冻结改动需 QA 审查、批准、`[FROZEN-APPROVED:<理由>]` 标记与全量回归。受控改动需 `[STABLE-CORE]`。门禁停用后标记降为人工纪律 |
| 品牌清零 | 品牌字面量只在配置一处。端上品牌位读配置，禁写第二份字面量。品牌残留守卫扫测试四层目录，并带词表规模、扫描面与注入自证探针 |
| 密钥隔离 | `canon.secrets.yaml` 不进 git。`scripts/secret_scan.py` 扫敏感键名与明文前缀，并覆盖 `.example` 文件。密钥脚本只导出到当前 shell，不写文件，也不进部署链 |
| 方案与待办 | 待办只留活跃行，完成项立即归档。表格结构与状态由机器闸检查。审查报告按日期命名，落 `outputs/` |

#### 重复踩坑经验自动沉淀

同一个坑第二次发生，就把根因与规避写进仓库，让下一次遇到同类问题的 AI 直接查到。这是把 AI 的记忆外置到 git 跟踪文件的长效机制。

- `两次同样失败必回写`（工程纪律手册 §5.6）：跨会话、跨工具、跨任务均算。改动联动类坑写进对应域 [`docs/checklist/`](docs/checklist/) 的失败表现索引；其余写进经验或方案文档。回写前查重，命中既有条目只补复发标记，禁另起一条。
- `疑点入账`：发现可疑假设、口径冲突或死重，立即写入 [`docs/system/待办.md`](docs/system/待办.md)。竞态接续项跨会话写入并立即 commit + push。
- `只留结论`：待办表只留「结论 + 一句判据 + 指针」。完成项立即归档，git log 为变更记录。表结构由机器闸检查。
- `已修复三件套`：修复代码 + 通过的测试 + 变更归档，缺一不算。

## 八、多 agent 并行开发层

- `天然风险`：多个 agent 共享工作区时争用 index，误动他人未提交改动，共享开发库互相串味，测试互删数据。
- `软件工程定性`：并发冲突——写操作无串行化，工作边界无隔离。
- `失效视角`：主要防 `执行缺口` 与 `改不全`。

### 工程手段

并行开发默认靠纪律：路径限定提交，绝不卷入他人 WIP，远端前进用 merge。只有 index 争用或 git pull 被挡死时才启用锁兜底。工作区与数据库按会话隔离，避免互相踩踏。

### 具体组件

| 机制 | 做法 |
|---|---|
| git-lock 兜底 | 仅当多会话争用 index 或 `git pull` 被挡死时，用 `scripts/git-lock safe-commit` 两阶段锁串行化 git 写操作。默认不走，是纯并发锁，不跑门禁 |
| 路径限定提交 | 被对端未提交 WIP 连坐时，先验证自己的文件集回归通过，再 `git commit -- <自己的文件>`，绝不卷入他人 WIP。连坐暴露的遗留当场补齐或登记待办 |
| 并行占位体例 | 接手待办行时在标题尾部带 `〔施工中<会话号>〕`。同行只允许一个标记，基题相同的多行先并族再占，防两个会话抢同一行 |
| 工作区隔离 | 新会话用 worktree。环境可疑先跑 `bash scripts/bootstrap-dev.sh`，禁直接跑测试 |
| 共享库隔离 | 多会话共享本机 MySQL 时，并行跑全量 Japa 或小程序套件会互删测试库。测试库按会话命名隔离。共享 dev 库被多会话并用时，对端未合并的加列会造成串味列，由 schema 新鲜度守卫判红 |
| 测试并发配方 | 根守卫可用两阶段配方加速：先串行跑两枚全局快照守卫，再并行跑其余。串行组固定，防 xdist 快照漂移假红 |

## 九、发布与运维层

- `天然风险`：多会话覆盖同一 index，误发未变更端，版本号用一个轴代打另一个轴。
- `软件工程定性`：发布失控——发布判定与并发控制缺失。
- `失效视角`：主要防 `执行缺口`。

### 工程手段

小程序与后端各比对自身基线，仅变更端发布；上传即成为体验版。发布侧用互斥锁防止两个会话互相覆盖回写。提交侧的 index 争用见第八章。门禁已停用，远端 CI 作为额外门禁，入口是 `.github/workflows/ci.yml` 与 `scripts/ci.sh`。

### 具体组件

| 机制 | 做法 |
|---|---|
| 部署两端判定 | 小程序与后端各比对自身基线。仅变更端发布。上传即成为体验版。ECS 蓝绿由另一脚本负责 |
| 发布互斥锁 | 两个会话各跑一次发布会互相覆盖回写。`scripts/lib/deploy-lock.sh` 提供 mkdir 原子锁，被占方 fail-closed 非零退出。发布窗口与推送窗口分离，推送前重新 fetch 核对远端 |
| 部署锁 | 原子目录锁与超时抢占，入口是 [`scripts/lib/deploy-lock.sh`](scripts/lib/deploy-lock.sh)。ECS 侧另有独立锁 |
| 提交与 Git | 用明确路径提交，禁裸全量暂存。远端前进用 merge，不用 rebase。push 后现查远端 tip |
| 门禁现状 | commit 门禁已停用。远端 CI 已启用，入口是 `.github/workflows/ci.yml` 与 `scripts/ci.sh`。本地仍按域自觉回归。改 hooks、部署、nginx、待办、bootstrap 后必跑 `--domain process` |

## 十、工程底座

- `天然风险`：换机器或新会话起不来，规则散落多处查不到，弱模型不知从哪读起。
- `软件工程定性`：复用障碍——环境与入口没有固化。
- `失效视角`：主要防 `能力不稳`。

### 工程手段

以上手段依赖一套可复用的仓库结构与上手路径。环境由脚本幂等补齐，规则入口集中成表，让能力较弱的模型也有确定的起点。本章其余小节是查表用的底座，不展开叙事。

### 仓库结构

| 目录 | 内容 | 技术 |
|---|---|---|
| `server/` | 后端 API。单入口 `POST /api`，报文 `{ action, data }` | AdonisJS + MySQL（Lucid），Node ≥24 |
| `admin-web/` | Web 管理端：审计、审批、任务、核验、角色、表单库、备份与设置 | Vue 3 + Vite + TypeScript + Tailwind |
| `miniprogram/` | 小程序端：工作台、任务、审批、我的 | 微信小程序原生 TypeScript，自研组件 |
| `packages/common/` | 三端共享类型与 canon 生成物 | 本地 `file:` 依赖 |
| `canon.d/` | 单一事实源：配置、契约、RBAC、设计、部署、守卫与稳定性分层 | YAML |
| `tools/` | canon 生成器、文档编译、契约反查、棘轮工具 | Python / Node |
| `scripts/` | 部署、环境、测试、联动与守卫脚本。清单见 [`scripts/README.md`](scripts/README.md) | Bash / Python / Node |
| `tests/` | 根守卫、小程序桥测试、E2E | pytest / node:test / Playwright |
| `docs/` | Docsify 文档站：方案、架构、数据、设计、运维、测试、清单 | Markdown |
| `skills/feature-dev/` | 功能开发流水线（阶段 0–9） | Skill |

三端同源只是参考实现。端上品牌位读 `canon.d/config.yaml`，禁写第二份字面量。

### 怎么上手

先备环境。脚本幂等，缺失才补。

```bash
bash scripts/bootstrap-dev.sh
bash scripts/dev.sh
```

小程序用微信开发者工具打开 `miniprogram/`。依赖安装必须加 `--install-links=true`。

```bash
cd miniprogram && npm install --install-links=true
```

开发端口为 server `127.0.0.1:3340`。端口单源在 `canon.d/deploy.yaml`。

| 改动域 | 本地验证命令 |
|---|---|
| server | `cd server && npm run test`，`npm run lint` |
| admin-web | `npm run type-check`，`npm run test`，`npm run lint` |
| miniprogram | `npm run typecheck`，`npm run lint` |
| 根守卫 | `python -m pytest tests/ -q` |
| 域定向回归 | `bash scripts/run-domain-tests.sh --staged` |
| 覆盖棘轮 | `python tools/coverage_ratchet.py` |
| 去重与跨轨棘轮 | `python tools/gen_dedup_matrix.py` |
| canon 生成物 | `python tools/canon_orchestrator.py --all` |
| 本地 CI | `bash scripts/ci.sh`，`--static-only` 跳过需数据库步骤 |

一键发布入口是 [`bash scripts/deploy.sh`](scripts/deploy.sh)。线上目录、端口与版本单源在 `canon.d/deploy.yaml`。本仓当前没有线上实例，发布与部署能力作为实践样本供参考。

### 规则入口

| 内容 | 位置 |
|---|---|
| AI 上下文入口：铁律、环境事实、对话协议 | [`AGENTS.md`](AGENTS.md) |
| 当前待办与已知问题 | [`docs/system/待办.md`](docs/system/待办.md) |
| 工程纪律手册 | [`docs/system/工程纪律手册.md`](docs/system/工程纪律手册.md) |
| 术语与版本单源 | [`docs/system/术语与版本.md`](docs/system/术语与版本.md) |
| 系统架构 | [`docs/architecture/系统架构.md`](docs/architecture/系统架构.md) |
| 稳定性分层治理 | [`docs/architecture/稳定性分层治理.md`](docs/architecture/稳定性分层治理.md) |
| 设计体系 | [`docs/design/README.md`](docs/design/README.md) |
| 测试体系 | [`docs/testing/README.md`](docs/testing/README.md) |
| 改动联动清单 | [`docs/checklist/README.md`](docs/checklist/README.md) |
| 本地 CI 入口 | [`scripts/ci.sh`](scripts/ci.sh) |
| 功能开发流水线 | [`skills/feature-dev/SKILL.md`](skills/feature-dev/SKILL.md) |

部署版本号与最近发布批只看 `canon.d/deploy.yaml`。变更历史只看 `git log`。

### 铁律摘要

1. 任务完成即 commit 并 push。
2. 改文件前先读文件。改规则先 docs 后代码。
3. 生成物禁手改。改 `canon.d/` 后跑 `python tools/canon_orchestrator.py --all`。
4. 临时产物只进 `scripts/tmp/`。该目录不得有被跟踪文件。
5. 「已修复」必须在磁盘找到代码与测试。缺一不算。
6. 代码与配置不写项目名，不写旧品牌词。
7. 判层实调 `classify`，禁按文件名猜。
8. 棘轮只准收紧。放宽上限必须附理由并更新快照。
