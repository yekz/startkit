# 检查清单 · 测试体系联动（测试 ↔ 被测代码 ↔ 文档 ↔ 生成物）

> 面向 AI 的「改测试/改语义必同步」清单。触发修改项 → 需同步修改项 → 失败表现。

## 触发修改项

<!-- trigger: tests/*.py -->
<!-- trigger: tests/miniprogram/* -->
<!-- trigger: server/tests/*.spec.ts -->
<!-- trigger: canon.d/data.rules.yaml -->
<!-- trigger: canon.d/data.coverage.yaml -->
<!-- trigger: server/database/seeders/*.ts -->
<!-- trigger: server/database/factories/*.ts -->

- 改行为/语义（换班开关、时间轴默认视图、AI 空店聚合等）
- 改测试 / 改 seed 数据 / 改 `canon.d/data.rules.yaml`
- 跑全量 pytest 前（多会话共享工作区）

## 需同步修改项

- [ ] 改测试 → `canon.d/data.us.yaml` 的 `test_loc` 同步（R2 联动）<!-- link: when="(tests|admin-web/tests)/.*\.test\.js$|tests/miniprogram/page-driven-helpers\.js$" hint="锚点逐字取 R2 守卫自己的常量 `scripts/check_e2e_mapping_sync.py::EXPECTED_TEST_PATTERN`——只有 node:test／page-driven 设施算用户故事面；根 pytest `tests/*.py` 是治理守卫档，R2 文件头明记「不触发：… *.py / *.md 等非测试文件」（守卫 tests/test_linkage_conditional_block_noise.py）" -->
- [ ] 新 seed 数据 → `canon.d/data.coverage.yaml` 由 `tools/gen_coverage_yaml.py` 派生（已收进统一归口 `canon_orchestrator.py --all`）+ `test_seed_canon_contract.py`<!-- link: when="server/database/(seeders|factories|seeder_lib)/" hint="条件式条目：只有真动 seed/factory 数据面才谈得上派生覆盖表，改测试文件不构成新 seed（守卫 tests/test_linkage_conditional_block_noise.py）" -->
- [ ] 改 `canon.d/data.rules.yaml` → 统一归口 `canon_orchestrator.py --all`（内部含 `gen_rules_js.py`）+ frontend_loc 指向真实文件（删页必同步更新 loc）<!-- link: when="canon\.d/data\.rules\.yaml" hint="条件式条目：本条的触发前提就是改了规则源本身" -->
- [ ] 语义/权限类变更 → 测试基座盘点（harness 默认前置、fixtures 样例、400 负例是否需演进正例）
- [ ] 跑全量 pytest 前 → 并行未提交 WIP 会一起被编译/测试 → 先 `git stash push --keep-index` 隔离
- [ ] **新增测试文件＝五本账要同批跟着走**（单跑新文件照绿，红只在真门禁的 pytest 并行段暴露）：① 磁盘登记 `test.config.json` → `python3 scripts/sync_test_config.py --check`，命中再 `--prune` 写盘；② 跨轨双钉对账单 `docs/testing/跨轨双钉对账单.md` → `python3 tools/gen_dedup_matrix.py --cross-track` 重出（新 spec 里出现 MP 侧已钉的同一 action 即顶起该 action 的 Japa 位点数；双钉总数上限只降不升，触顶禁放宽）；③ 中文文案分桶 `label其他` 棘轮 → 断言**被比较侧**禁内联中文面值，测试自 seed 的数据改本文件具名常量（守卫＝`tests/test_assert_copy_triage.py` ⑩，分账口径见 中文文案断言分域分拣口径 §5.30）。④ R2 映射档联动 → 触碰 `tests/***.test.js`（含只在既存 stest 内加断言、不新增用例）必须**同笔** staged `canon.d/data.us.yaml::test_loc`，取号＝`python3 scripts/check_e2e_mapping_sync.py --next-id`（守卫＝`scripts/check_e2e_mapping_sync.py`，兜底＝`tests/test_ssot_coverage.py::test_s4_r2_mapping_sync_guard`）。⑤ 字面量形态两闸 → 禁把 canon 枚举的全值集写成数组字面量（守卫＝`tests/test_structural_governance.py` G-2③②′，**该闸扫源不过滤注释**，注释里复述那枚数组同样判红），`tests/miniprogram/**.js` 里形似字符串 id 的列名须用**同一行**的 `// fixture-allow: <值>` 豁免（守卫＝`tests/test_fixture_literal_guard.py::test_string_id_shape_ratchet`，注释另起一行＝无效）

## 守卫测试速查（预提交会拦什么）

| 守卫 | 拦什么 | 位置 |
|---|---|---|
| A6 | 原生对话框基线超限 | tests/test_architecture.py |
| A7 | 只读 action 未登记白名单 / lib 乐观锁裸写 | tests/test_architecture.py |
| G-2 | canon 生成物新鲜度 / 内联副本 / 字段口径漂移 | tests/test_structural_governance.py |
| G-4 | 集合注册 / 字段文档一致 | tests/test_structural_governance.py |
| G-7 | 生成物新鲜度 | tests/test_structural_governance.py |
| G-8 | team_id 隔离（裸 team_scoped 无令牌） | tests/test_structural_governance.py |
| G-10 | 核心集合必须在业务态盘点白名单内 | tests/test_structural_governance.py |
| G-2③ | 通知点登记表键集 ≡ `notification_type` 枚举值集 | tests/test_structural_governance.py |
| G-R4 | 规则 frontend_loc 指向真实文件 | tests/test_rules_registry.py |
| STABILITY | 冻结层无标记 fail-closed / 受控层缺 `[STABLE-CORE]` 拦截（分层清单 SSOT = canon.d/stability.yaml） | tests/test_stability_guard.py + pre-commit + commit-msg |
| R2 | 测试改动须同步 E2E 映射 | pre-commit 联动守卫 |
| coverage fresh | coverage.yaml 落后 | tests/test_coverage_family.py |
| 登记表零漂移 | 磁盘有测试文件未登记进 `test.config.json`（含 `enabled=false` 形态漂移） | tests/test_sync_test_config.py |
| 双钉对账单同步 | `docs/testing/跨轨双钉对账单.md` 与工具现查分叉（新增 Japa spec 顶起某 action 位点数） | tests/test_dedup_family.py |
| 中文文案分桶棘轮 | 新 spec 断言被比较侧内联中文面值，顶破 `label其他` 桶只降不升上限 | tests/test_assert_copy_triage.py |
| 品牌词跨层 | 四层测试面出现禁词（含注释与夹具；词表取自 AGENTS.md 红线） | tests/test_brand_residue_guard.py |

| `typecheck:next` 并行判据 | server 与 miniprogram 各自带 `@typescript/native-preview`；日常类型面用 native 编译器复核，正式门仍是 `tsc`／`vue-tsc` | `npm run typecheck:next`（两端，rc=0 且 0 条 error TS） |
| TS 主版本升级门槛 | 三端同升前先过两道上游门：`typescript-eslint` 的 peer 上界 `<6.1.0`，`vue-tsc` 无可用于 TS 7 的版本（3.3.14 在 TS 7 下崩于 `ERR_PACKAGE_PATH_NOT_EXPORTED`） | 现查 `npm view <pkg> peerDependencies`；升级前用 `npx -y -p typescript@<新版> tsc --noEmit -p <端>/tsconfig.json` 实测 |

## 四层分工与新测试落点

七路审计（2026-11-10）实测四层文件数：root 179 / Japa 131 / 小程序 63 / admin-web 20。审计起点为 178 / 131 / 63 / 19，增量是本轮新增的品牌词守卫与并行在飞改动。

| 层 | 命令 | 守什么 |
|---|---|---|
| root pytest `tests/**` | `python -m pytest tests/ -q` | 仓库自身形状：canon 生成物、契约新鲜度、文档结构、锁形、域表、跨端静态扫描 |
| server Japa `server/tests/**` | `cd server && npm run test` | 后端真实行为：action 出网、权限 fail-closed、事务、通知 |
| 小程序 node `tests/miniprogram/**` | `bash scripts/run-domain-tests.sh --domain <域>` | 端到端：真后端进程内直调，页面与组件在真实链路上的表现 |
| admin-web vitest `admin-web/src/**/*.test.ts` | `cd admin-web && npm run test` | 纯前端单元：工具函数、store、组件契约 |

### 有意双保险（已合议禁删）

「一层守源码、一层守产物」不是重复。删任一份都留缺口。三组实况：

1. **显示名与昵称优先序**：`tests/test_display_name_guard.py` 扫源码文本（admin-web 模板 + server 拼名代码）↔ `server/tests/task_admin_names.spec.ts` 断言接口出网（owner/clerk 两列取不同值才证明优先序）。源码扫描覆盖多个拼名站点，出网断言证明真实输出。
2. **东八时间**：`tests/test_batch_c_guard.py` 钉 `time.ts` 源码形状（禁 `new Date(裸串)`、禁本地取时字段）↔ `admin-web/src/utils/time.test.ts` 切进程 TZ 断言真实输出。形状闸拦「写回旧写法」，行为闸拦「实现换了还错」。
3. **action 契约**：`tests/test_action_contract_freshness.py` 逐字节比对生成物 ↔ `server/tests/gen_action_types_in_guard.spec.ts` 自证生成器不退化 ↔ `tests/miniprogram/contract-keys-guard.test.js` 守消费方按键白名单。生成链三段各守一段，漂移由 pytest 侧拦（小程序档文件头明记该分工）。

### 只在 root 层单点守卫（权威层，禁在其它三层复制）

写入动词（`tests/test_write_action_perms_guard.py`）、canon 注释禁决策日志（`tests/test_architecture.py`）、md 表结构（`tests/test_rbac_matrix_fresh.py`）、package-lock 形状（`tests/test_package_lock_shape.py`）、域表 `test-domains`（`tests/test_test_domains_fresh.py`）。这五条的对象是仓库自身形状，其它三层拿不到更强判据，复制只会制造第二份口径。

### 新增测试落哪层

- 只关乎仓库自身形状（文件内容、生成物字节、配置键、跨端同构）→ root pytest。
- 关乎后端真实行为（入参校验、权限、事务、出网字段）→ Japa。
- 关乎小程序页面或组件的真实链路表现 → `tests/miniprogram`。
- 关乎 admin-web 纯前端函数或组件 → vitest。

跨层写同一判据前，先对照上表确认目标层是不是权威层。是则应写在权威层，其它层不放副本。

## 失败表现（踩坑索引）

- pre-commit 全量 node 测试抓旧语义用例失败（行为变更未清残留）
- G-R4「文件明明存在却说不存在」——先怀疑并行刚删了文件
- 无辜吃并行债务（A6 基线 / G-8 扫未跟踪文件）——先看工作区是否干净

## 类型检查耗时基线（同机实测，各跑两轮取第二轮）

| 面 | TS 6.0.3 | TS 7.0.2 | tsgo（native） |
|---|---|---|---|
| server `tsc --noEmit` | 4.68 s | 1.78 s | 0.65 s |
| miniprogram `typecheck` | 2.04 s | 1.10 s | 0.24 s |

三组均 rc=0、0 条 `error TS`。

类型安全旗标的逐项代价（同一棵树，TS 6.0.3，括号内＝单次判定墙钟）：

| 旗标 | admin-web | server | miniprogram | 状态 |
|---|---|---|---|---|
| `noUncheckedIndexedAccess` | 109 | 155 | 107 | 已开启，371 处修净 |
| `exactOptionalPropertyTypes` | 108 | 228 | 2 | 未开启 |
| `noImplicitOverride` | 0 | 141 | 0 | 已开启 |
| `noPropertyAccessFromIndexSignature` | 97 | 771 | 267 | 未开启 |
| `allowUnreachableCode`/`allowUnusedLabels` | 0 | 1 | 0 | 已开启 |

`noImplicitOverride` 与两枚 allow\* 已开启（零成本档，`override` 由模型生成器直出，守卫改为容忍修饰词）。`noUncheckedIndexedAccess` 已开启，371 处按语义收窄修净：三端 `tsc`／`vue-tsc` 零错，canon 编排器 13 步全绿且生成物零漂移，admin-web vitest 148 用例全绿。剩余两枚按「类型安全收益／改动风险」排序推进：先 `exactOptionalPropertyTypes`，再 `noPropertyAccessFromIndexSignature`（该项主要是索引签名对象的点号访问，正解是补具名类型而非方括号化）。
判据用途：类型检查不是本仓耗时瓶颈（根守卫面一次约 110 s，类型面 4.7 s），故升级动因不应建立在「跑得快」上；要提速且不动依赖，用 `typecheck:next`。

ESLint `strictTypeChecked` 升级代价（2026-11-06 实测，admin-web，typescript-eslint 8.71.0，255 文件）：

| 配置 | error | warning |
|---|---|---|
| `tseslint.configs.recommended`（现态） | 0 | 2115 |
| `tseslint.configs.strictTypeChecked`（源码修复后终态） | 420 | 2115 |

源码修复前同一测量为 412 error／2111 warning。修复后新增 8 处 error，其中 `no-non-null-assertion` +4、`no-unsafe-member-access` +4。
终态 420 处按规则分布前十：`no-unnecessary-condition` 106、`restrict-template-expressions` 66、`no-floating-promises` 56、`no-unsafe-member-access` 51、`require-await` 22、`no-unnecessary-type-conversion` 19、`no-non-null-assertion` 18、`no-unnecessary-type-assertion` 15、`no-confusing-void-expression` 14、`no-unsafe-call` 14。
三条重点规则前后持平：`no-unnecessary-condition` 106 处／22 文件、`no-floating-promises` 56 处／17 文件、`no-misused-promises` 1 处／1 文件。
`no-non-null-assertion` 由 14 处升到 18 处，增量全部来自旗标修复中带不变量注释的非空断言。升级前须先清这 18 处，或把该规则单列豁免。
裁定：2026-11-07 老板拍板「升 strict-type-checked」，已落地（见下节），不再待决。上表 420 error 是切换瞬间、未收敛时的基线读数。

## ESLint strictTypeChecked 落地结果（2026-11-07，admin-web）

- 配置：`admin-web/eslint.config.js` 由 `...tseslint.configs.recommended` 升级为 `...tseslint.configs.strictTypeChecked`（带说明注释），规则覆盖块位于该展开之后。
- 验收：`npm run lint` → **0 error / 2321 warning**；`npm run type-check`（`vue-tsc --noEmit`）→ **0 error**。warning 主要是 vue 格式类（html-indent / singleline-html-element-content-newline / max-attributes-per-line 等），按任务允许保留。
  - 阶段3 双域改造（`/app/*` 与 `/platform/*`）落地后复测：`npm run lint` → 0 error / 2337 warning，`npm run type-check` → 0 error，`npm test`（vitest）→ 19 文件 / 148 用例全绿。warning 增量 16 条全部来自新增 3 个 /platform 页面的 vue 格式类规则，无新增 error。
- 起点：`recommended` 0 error / 2115 warning；切到 `strictTypeChecked` 瞬间 420 error / 2115 warning（255 文件，机器清单 `scripts/tmp/eslint-strict.json`）。

### 真修（保持 error）

- `no-non-null-assertion` **18 处**全部真修（显式判空早返回 / 局部常量收窄 / 模块加载时判空抛错的兜底常量），未用 `as`、`eslint-disable`、关规则绕过。涉及 `teams/theme.ts`（THEMES/BASES/STYLES[0] 与 RADII.default 四处改为 FALLBACK_* 常量）、`layouts/AdminLayout.vue`、`pages/ApprovalFlowView.vue`、`composables/use-approval-realtime.test.ts`、`utils/query-key.test.ts`。
- `no-floating-promises` **56 处** + `no-misused-promises` **1 处** + `unbound-method` **1 处**真修（`void` / `.catch` / 块体包裹 / `vi.hoisted` 暴露 mock 变量避免方法脱离对象）。
- `restrict-template-expressions` **66 处**：规则保持 `error`，仅在 rules 块配 `allowNumber` / `allowBoolean` / `allowNullish: true`（规则参数，非豁免）——66 处全是 number / boolean / nullish 类标量插值。
- `--fix --fix-type problem,suggestion` 自动修 93 处（`no-confusing-void-expression` 14、`no-unnecessary-type-assertion` 11、`no-unnecessary-type-arguments` 2、`no-unnecessary-template-expression` 1 等），并真修 autofix 引入的 2 处回归（`ui/sidebar/SidebarProvider.vue` 三元表达式改 if/else、`pages/FormSchemaView.vue` 删除无引用类型别名）。
- 保持 `error` 的规则：`no-explicit-any`、`no-unused-vars`、`no-non-null-assertion`、`no-floating-promises`、`no-misused-promises`、`unbound-method`、`restrict-template-expressions`（配参）、`no-unnecessary-type-assertion`、`no-confusing-void-expression`、`no-unnecessary-type-arguments`、`no-unnecessary-template-expression`（后四条 autofix 后 0 命中）。

### 类型债务清零（2026-12-09，admin-web）

起点 14 条规则、**278 处** warning，全部真修到 0；`eslint.config.js` 逐条翻回 `error`，`lint` 脚本改为 `--max-warnings 0`。

| 规则 | 起点处数 | 修法 |
|---|---|---|
| `no-unnecessary-condition` | 107 | 删契约已保证非空的 `?.`／`\|\|`／`??` 防御；运行期确需兜底的处所把出参类型改为可选字段 |
| `no-unsafe-member-access` | 51 | `FormRule`／`RenderableOption` 抽到 `schema-form-types.ts`，`SidebarMenuButtonProps` 抽到 `sidebar-menu-button-types.ts` |
| `no-unsafe-assignment` | 30 | `parseJson<T>` 类型化 JSON 边界＋上面的类型抽取 |
| `require-await` | 21 | 测试桩统一 `Promise.resolve`，同步点击处理器去 `async` |
| `no-unnecessary-type-conversion` | 19 | 逐条应用 ESLint suggestion 删除冗余 `String()`／`Number()` |
| `no-base-to-string` | 18 | `stringValue()` 显式分支；对象走 `JSON.stringify`，避免 `[object Object]` |
| `no-unsafe-call` | 14 | `getPayload()` 返回值显式类型断言 |
| `no-unsafe-return` | 7 | `parseJson<T>` 与块体返回 void 桩 |
| `no-dynamic-delete` | 2 | 响应式对象置 `undefined`；错误表清空字符串 |
| `restrict-plus-operands` | 2 | 数字拼接改模板插值 |
| `no-unsafe-argument` | 2 | `parseJson<T>` 收窄 any 实参 |
| `no-redundant-type-constituents` | 2 | 删 `unknown` 联合与失效的 SFC 类型交叉 |
| `use-unknown-in-catch-callback-variable` | 2 | catch 参数标 `unknown` |
| `unified-signatures` | 1 | 合并 `'change\|remove'` 重载 |

合计 278 处。`npm run lint` → 0 error / 0 warning；`npm run type-check`（`vue-tsc --noEmit`）→ 0 error；`npm run test`（vitest）→ 19 文件 / 143 用例全绿。

口径：未整档关闭 `strictTypeChecked`，未对测试目录整体关 `require-await`，未用大范围 `/* eslint-disable */`。

## 阶段3 双域与平台 action 接入（2026-11-07，admin-web）

- 单应用双域路由：`/app/*`（租户后台，现有页面整体挂载，`meta.scope=tenant`）与 `/platform/*`（SaaS 管理后台，`meta.scope=platform`）；`router.beforeEach` 按 `auth.scope`（来自会话 `admin_sessions.source`）做硬隔离，手动敲跨域 URL 一律弹回本域首页，不依赖前端隐藏菜单。
- 菜单分区：`layouts/nav-config.ts` 新增 `platformNavs`／`tenantNavs`／`tenantFooterNavs` 三套「按域渲染」视图；原 `navs`／`footerNavs` 继续作为 `permissionForPath` 的权限映射 SSOT（键为历史 `/xxx` 路径，守卫去掉 `/app` 前缀后查询），防回退测试 `nav-config.test.ts` 未改动、保持有效。
- 文案边界（阶段5 文案分诊）：仅按方案 §四 把「全部店铺」下拉迁到平台域并改称「全部租户」；`placeholder="选择店铺"` 及其余所有「店铺」字样一律保留，未做全局替换（守卫 `tests/test_assert_copy_triage.py` 钉住大量断言面值）。

### 重查结论（后端契约归口前）

- `server/app/api/registry.ts` 实查已注册 5 枚平台 action：`platform.tenant.list`／`platform.account.list`／`platform.config.list`／`platform.audit.list`／`platform.impersonate.start`（`auth:['user','platform']` + 各自 `perms`），以及 `admin.selectTenant`／`admin.switchTenant`；扫码 `admin.checkLoginQr` 的 `status='select_tenant'` + `candidates` + `select_key` 分支亦已落地（`server/app/controllers/admin-auth.ts`）。故此前的「待后端补 action」标注已撤回。
- `packages/common/action-contract.d.ts`（生成物，禁手改）**尚未归口重编**该族契约条目，故前端不引用未生成的 `ActionContract` 条目；出参按 `server/app/controllers/PlatformController.ts` 与 `server/app/models/*` 的真实白名单投影声明本地显式 interface（未编造接口名）。`admin-web/src/api/assert-legal-keys.ts` 对未登记 action 放行，开发期按键断言不受影响。最终以收口时归口重编后的产物为准；若届时字段形态调整，按契约同步改本地 interface。

### 真实接入面

| 页面 | 调用 action | 说明 |
|---|---|---|
| `/platform/tenants` 租户列表 | `platform.tenant.list` | 跨租户列表，列＝租户／状态／套餐／创建时间；行操作「查看详情」按钮 |
| `/platform/tenants/:id` 租户详情 | `platform.tenant.list` | 后端**无独立详情 action**，复用列表按 `:id` 投影单行，只展示真实字段（不含编造的成员数） |
| `/platform/accounts` 平台账号 | `platform.account.list` | 列＝账号／OpenID／角色 ID／状态 |
| `/login` 扫码分流 | `admin.checkLoginQr` → `status='select_tenant'` → `admin.selectTenant` | 多租户候选按钮（表格行操作一律按钮），凭 `select_key + team_id` 签发会话；平台会话 `source='platform'` 驱动 `auth.scope` 落 `/platform` 域 |

- 平台菜单「全局配置／全局审计／进入租户」后端已有对应 action（`platform.config.list`／`platform.audit.list`／`platform.impersonate.start`），但页面不在 `/platform` 最小集内，暂指向租户列表占位并标注「待接入」——这是页面未建，不是接口待补。只读 impersonation 会话下写类 action 由服务层白名单强制 403，前端不新增写操作。
- 严格复用既有组件与 design token：三页只组合 `PageHeader`／`SectionTitle`／`Badge`／`Button`／`Table*`，未新增组件、未新增样式、未新增依赖；复用既有 `post()` API client 与鉴权。

- 最终复测：`npm run lint` → **0 error / 2352 warning**；`npm run type-check`（`vue-tsc --noEmit`）→ **0 error**；`npm test`（vitest）→ **19 文件 / 148 用例全绿**。warning 增量来自新增 /platform 页面与 LoginView 选择租户分支的 vue 格式类规则，无新增 error；2321 是 A1 收敛后、2337 是双域首轮落地后的历史读数，本节 2352 为接真实 action 后的当前读数。
