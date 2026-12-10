# E2E 覆盖补全 — QA 工程师共享简报

你是 QA 工程师，正在补全微信小程序「示例应用」的端到端（E2E）测试覆盖。
这是**纯测试编写任务**：不要修改 `server/` 或 `miniprogram/` 下任何应用源码，只创建/完善你被分配的测试文件。

> **状态**：本文是小程序 E2E 的**编写规范**，与代码同步维护。环境、命令、接口描述按当前单轨 MySQL 现状维护；如与 `harness.js` / `bridge/` 实现不一致，**以代码为准并回报**。
> **RBAC 段与 403 段为承重内容**——`tests/test_e2e_cure_contracts.py` 逐条断言（文档漂移即红），勿轻改。

## 环境
- 工作目录 = **仓库根**（macOS / Windows 双端均适用；脚本内部按平台探测，勿写死平台路径）。
- Node：**≥24**（`server/package.json` engines 强制 `node >=24.0.0`）。macOS 本机在 `~/.nvm/versions/node/v24.14.1/bin`。
- 运行你的文件（**唯一入口**：它负责 tsconfig 指向、`DB_*` 定向提取、并发/进程隔离参数）：
  ```
  bash scripts/run-miniprogram-tests.sh tests/miniprogram/<你的文件>.test.js
  ```
  不带参数则跑 `tests/miniprogram/*.test.js` 全量。
- **必须关沙箱跑**：AdonisJS 启动时要写 `.adonisjs/` 路由类型文件，沙箱内会被拒（表现为启动超时，极易误判成测试代码写错）。

## Harness（先读 `tests/miniprogram/harness.js`）
- 入口三件套（**没有 `setup()`**）：
  ```js
  const db = await resetDb();                 // 返回 db；truncate 全表，语义等价于重建测试库
  setupApp({ primaryTeamId: TEAM_1 });      // 配置全局 app 态（登录态/主店）
  const w = await seedFull(db);               // 各文件本地定义的种子（见下）
  ```
- `db` 是 `TestDb` —— **测试态数据层 facade**，**实际落 MySQL 测试库**（全部异步）。旧名 `SqliteDb`/`sqlite-db.js` 系 better-sqlite3 时代遗留，已于 2026-10-02 改名收口（名字描述职责、不绑引擎，勿据旧名推断存储）。
  实现面（权威见 `tests/miniprogram/bridge/test-db.js` 头部）：`db.all(name)`、`db.seed(name, docs)`、`db.clear()`、
  `db.createCollection(name)`、`db.collection(name).doc(id).update(data)` / `.get()`、`db.RegExp({ regexp, options })`、
  `db.command`（算子 `in/nin/all/neq/lt/lte/gt/gte/exists/and/or/inc/mul/push/set/remove/unset`）。
  **未实现** `where / get / count / limit / skip / orderBy / field / col / aggregate` —— 依赖查询形状前先读该文件确认，不要按云 SDK 习惯写。
- `asActor(id)` 切换当前 actor（改全局）。
- `call(action, data, actor)` 进程内直调新后端；成功返回 `res.data`；失败抛出 `Error`（带 `.code`，如 400/403/404/409）。
  用 `await assert.rejects(() => call(...), (e) => e.code === 403, 'msg')` 断言拒绝。
- `stest(name, fn)` 注册串行测试（全局互斥锁，测试体逐个跑，可安全共享全局状态）。**权威定义在 harness.js**（`const { stest } = require('./harness')`；page-driven-helpers 兼容 re-export）。
- `waitFor(predicate, timeoutMs)` 轮询等待业务状态就绪（超时 fail-loud，带快照）；`flush()` 排空微任务/渲染。
- 世界 `w`：由各文件本地 `seedFull(db)` 返回，字段为**整数 id**——`w.owner`（全部权限）、`w.manager`（店长 persona；〔2026-11-04 收尾 Q1 乙〕fallback 已清空，现须有显式授权行才有权限）、`w.staff`（店员 persona，同上）、`w.other`。店铺 `TEAM_1` / `TEAM_2`，成员带 `primary_team_id`。
  〔2026-11-04 平台化删团队组＋排班组〕区域主管角色（`role_builtin_supervisor`）随区域面退役；`w.supervisor` 这个 persona 仍留在 fixtures 里，但按 manager 语义映射（不再有「抑制 fallback」的授权行）。
  〔2026-11-04 收尾 Q1 乙〕`role_builtin_manager`／`role_builtin_staff` 两枚内置角色同样退役（迁移 286 清数据）：fixtures 里的 manager／staff **persona 仍需要**（造「非老板」actor 用），但它们的权限不再来自 fallback 档。

## 编译职责（ARCH-09 铁律，2026-08-26 起强制）
- **纯契约文件（call 直连、无页面渲染）零编译**：`coverage-*`（按域家族，`coverage-full-*` 编号家族已全部退役）、`ai-global`、`domains`、`inventory-teamscope`、`member-fallback-regression` —— 不得出现 `compile()`/`loadPage()`/`renderPage()`/`runFlow()`/`runOps()` 或 import 渲染入口（`flow-runner`/`page-e2e-runner`/`simulate-harness`）。**权威清单 = `tests/test_render_dependency_guard.py` 的 `CONTRACT_FILES`**（该守卫 enforce）。
- **渲染文件**（page-driven-*、us-e2e-*、closed-loop、defects、pages 等）才编译：pdh 的 runSpec 在 loadPage 前 `ensureCompiled()`（幂等）；flow-runner 顶部显式 `compile()`。
- `stest`/`seedFull` 从 harness/pdh 取用**不触发编译**；只有真正 loadPage/renderPage 才会跑 tsc。
- 验证编译是否被触发：`MP_COMPILE_TRACE=1 bash scripts/run-miniprogram-tests.sh <file>` —— 出现 `[harness][compile-trace] compile 被触发` 即该文件在编译（契约文件不应出现）。

## Fixture 身份常量（ARCH-08 铁律，2026-08-26 起强制）
- **禁止在测试代码里裸写 fixture 字面量**：店铺 id/名、用户 id、成员 id、`m1`..`m9` 一律从 `tests/miniprogram/fixtures/ids.js` 引用（`const { TEAM_1, OWNER, ... } = require('./fixtures/ids');`）。
- 守卫：`tests/test_fixture_literal_guard.py`（pytest 全量 + pre-commit 门禁）扫描 tests/miniprogram/，裸 quoted token 即红。
- 豁免：确属业务字符串/文案（非 fixture id）时，该行加 `// fixture-allow: <值>` 附理由（如 `// fixture-allow: 店铺A  # 业务文案断言，非 fixture id`）；整文件豁免须登记 `canon.d/guards.yaml fixture_literal_allow.files` 并附理由。
- 特殊局部测试身份（`u_ghost`/`u_xiaoli`/`u_noauth` 等）不在 ids.js、不受守卫拦截，但新世界身份应优先提升登记到 ids.js。

## RBAC 规则（F1-1）— 权限断言关键
- **〔2026-11-04 收尾 Q1 乙〕老板单角色形态生效**：`member_fallback_perms` 已**清空**（manager／staff 两档退役），未持任何 `user_role_teams` 授权行的成员拿到**空集**（fail-closed 方向＝宁少授权不多授权）。授权一律走显式角色行；兜底档不再存在。
- 内置角色`builtin_roles` 只留 `role_builtin_owner`（老板）；`role_level` 收为 owner 单档。manager／staff 的**角色数据**由迁移 286 清除，表结构保留。
- 推论：需要 `task.manage` 的 handler → owner 通过，其余 403。**`report.view` 权限点已摘除**（Q2 丙），三枚 audit action（`audit.list`／`audit.export`／`audit.monthly`）改为 `auth:['user']` ＋ handler 内 owner 护栏（`assertAnyTeamOwner`）⇒ 非老板调用直接 403，与权限点无关。
- 写权限类断言时，允许的 actor 用 owner；被拒的 actor 用 staff（**注意**：staff 现在 fallback 为空集，若其本无显式授权行则一切受权动作皆 403，这属预期）。

## 403 语义对齐铁律（TS-12-4，PR 评审卡点）

两类 403 **共用 `403` 码、`assert.rejects(e => e.code === 403)` 无法区分成因**——断言本身不能区分「因无权限」还是「因非成员」。测试作者自律是唯一防线，故立此硬规则：

- **权限边界 403**：一律用「本店成员且缺该权限」的 actor（如 `u_staff`，其 fallback 仅 `team.view/item.manage/box.manage/transfer.apply/defect.create/defect.view/approval.view（aftersale.* 两档 2026-10-22 随售后域删除注销）`），标签明确写「**缺权限**」；用来验证「某权限点确实拦截了无该权限者」。
- **店铺 / 可见性 403**：才用 `u_other` / `u_guest`（非本店成员 / 无可见店铺），标签写「**非成员 / 无可见店铺**」；这是 `requireTeamAccess` 的 membership 闸门，不是权限闸门。
- **禁止**：用 `u_other`/`u_guest` 去断言「权限 X 拦截」——一旦真因 membership 返回 403，权限 bug 会被静默掩盖。
- 进阶（可选，从断言层区分）：`assert.rejects` 同时校验 `e.message` 含关键字（「无权访问该店铺」vs「无权限」），使误用即红；前置：确认权限层的 msg 文案稳定、不随文案重构漂移。

## Action 命名 — 必须精确匹配注册表
- **单一注册表**：`server/app/api/registry.ts` 的 `ACTION_META`（全部 action 的 auth/perms 元数据）。
  协议 = `POST /api` 的 `{ action, data }`，鉴权在 `ApiController` 内按 `ACTION_META` 逐 action 执行。
- **契约类型**：`packages/common/action-contract.d.ts`（入/出参类型，由 `server/scripts/gen_action_types.ts` 生成，勿手改）。
- 很多是**点分式**，例如 `leave.balance.list`、`task.list.create`、`schedule.matrix.all`、`task.assignee.add`、`userRole.grant`。
- **错误的驼峰猜测（如 `leave.balanceList`）会返回 404「未知 action」而失败**。写每个测试前确认该 action 字符串确实存在于 `ACTION_META`。
- 若分配的某个 action 在注册表中**不存在**，用 `test('...', { skip: 'action not in ACTION_META' }, () => {})` 跳过，并在报告里注明。

## 每个被分配 action 至少写
1. 一条 happy-path（owner/manager/staff 视 handler 而定）断言返回 id/结构，且数据落到正确的 `test_<coll>` 表（用 `await db.all('test_<coll>')`）。
2. 一条权限/校验边界（非特权 actor → 403；缺失/非法必填 → 400；不存在 id → 404）若该 handler 支持。读 controller + service 文件确认**真实必填字段与错误码**，不要猜。

## AI 网络 action 注意
- 运行时 `process.env.QWEN_API_KEY` 可能**已注入** → `ai.ask` 等会发起**真实外部调用**。
- 优先用 harness 的 `setAiMock` / `clearAiMock`（或 `clearAiKey()`）做确定性替身；无法替身且会打真实外部端点的一律跳过：
  `test('ai.xxx 依赖外部 QWEN_API_KEY，跳过真实网络调用', { skip: 'needs external QWEN_API_KEY' }, () => {})`。
- 参考 `tests/miniprogram/coverage-ai.test.js`、`ai-global.test.js` 里已有的写法。

## 参考现有测试风格
读 `coverage-task.test.js`（`call`/`asActor`/`assert.rejects` 用法、403/400/404 断言、动态日期锚避免时间炸弹）、`coverage-schedule.test.js`、`coverage-item.test.js`、`coverage-defect.test.js`（原 coverage-aftersale.test.js 随售后域删除），对齐风格与 `require` 头部（node:test、assert、harness 导入）。`call` 签名以 `harness.js` 为准。

## 库存可见店并集口径（2026-08-25 拍板）— 专项 `inventory-teamscope.test.js`
- 口径：库存可见店 = 白名单（getVisibleTeamIds）∪ 主店区域店合集（主属店 region_id ∪ 授权 region_ids 空=全区域有归属店 的全部 active teams）。
- 主店空不区分 owner：一律回落白名单，无可见行即空集（2026-09-21 A22① 删「owner 且主店空 → 全部 active 店」跨租户特判）。
- 显式传 team_id 仍走 requireTeamAccess 单店强校验（无放大）；**写操作**白名单语义不动。
- **R-P4（2026-09-28 老板裁「放开读＋藏按钮」）**：`item.detail` 已并入**租户读口径**（同租户兄弟店行可读、越租户仍拦死），写能力改由响应体能力位 `can_manage` 表达——判据＝服务端现场过一遍**与写侧同一道** `requireTeamAccess`（未过闸时 `my_role` 保持空串，端上禁按 `my_role` 反推）；端上按 `can_manage === true` fail-closed 门控编辑/操作/撤销入口。断言样例：`server/tests/tenant_read_scope.spec.ts`（兄弟店 → `can_manage=false`／本店 staff → `true` 且 `my_role='staff'`／老板 → `true` 且 `my_role='owner'`）、`tests/miniprogram/page-driven-item.test.js` 两 spec（兄弟店只读：可读但入口全撤；本店对照：staff 照常可操作）。
- **403→200 翻转登记**（既有用例的「不泄漏」反向断言按新口径主动翻转）：
  - owner 无主店 → item.summary/item.list `__all__` 全店 403→200；
  - 店长/区域授权用户主店区域 → 区域内他店 403→200（item.teams 下拉多出区域他店行）；
  - 显式跨店读（如 owner 读 `TEAM_2`）仍 403（requireTeamAccess 单店闸门不变）；**例外**：`item.detail` 自 2026-09-28 R-P4 起并入租户读口径——同租户兄弟店行 200（写入口由能力位 `can_manage` 门控）、越租户仍拒，见上节。

## 迭代
用上面的命令跑你的文件，修复到 `# fail 0`（skip 允许）。常见失败原因：
(a) action 名错（404）→ 改为点分式，并在 `ACTION_META` 中确认存在；(b) 缺必填字段（400）→ 读 controller 找真实必填；(c) 权限断言用了错 actor（如 manager 因 F1-1 缺权限）→ 改用 owner；(d) 日期/格式校验只是格式正则 `^\d{4}-\d{2}-\d{2}$`（不校验月日是否真实存在）→ 想触发日期 400 用不匹配格式如 `2026/13/40`。

## 交付
报告：(a) 最终 `# tests / # pass / # fail / # skipped`；(b) 文件路径；(c) 跳过的 action 及原因；(d) 注意到的**真实代码缺陷**（返回结构不一致、错误码不对等）— 只列不修，明确报告。
不要动其它 `coverage-*.test.js` 文件。不要 commit。
