# 检查清单 · server action（registry ↔ 域 Controller ↔ 客户端 ↔ 权限）

> 面向 AI 的「新增/改名 server action 必同步」清单。触发修改项 → 需同步修改项 → 失败表现。
>
> 背景：action 统一经小程序 HTTP POST `/api` 调用 `server/app/api/registry.ts` 注册的 action。本清单随架构迁移重指到 server 现状。

## 触发修改项

<!-- trigger: server/app/api/registry.ts -->
<!-- trigger: server/app/controllers/*.ts -->
<!-- trigger: server/app/services/*.ts -->
<!-- trigger: server/app/auth/*.ts -->
<!-- trigger: canon.d/data.rbac.yaml -->

- `server/app/api/registry.ts` 注册表新增/改名 action（`ACTION_TO_MODULE` / `ACTION_TO_HANDLER` / `ACTION_META` / `ACTION_ID_PARAM`）
- 新增域 Controller（`server/app/controllers/<域>.ts`）或改其导出方法
- 新增/改 service 层（`server/app/services/*.ts`）的 action 业务实现
- 改 `server/app/auth/*` 权限口径（resolveXxxScope / visible-teams / ai-scope 等）

## 需同步修改项

- [ ] `server/app/api/registry.ts` 的 `ACTION_META`（每个 action 的 auth/perms 元数据）与 `ACTION_TO_HANDLER` 显式映射（`'域.动作'` → `{module, method, defaults}`，漏了线上 404）<!-- link: when="server/app/api/registry\.ts|server/app/controllers/|server/app/auth/" -->
- [ ] `server/app/controllers/*.ts` 域 Controller 导出方法须与 registry 的 `ACTION_TO_MODULE` / `ACTION_TO_HANDLER` 对应<!-- link: when="server/app/api/registry\.ts|server/app/controllers/" hint="服务内部实现改动（不动注册面）与本条无关，禁按路径全量提示（守卫 tests/test_linkage_conditional_block_noise.py）" -->
- [ ] 小程序 `miniprogram/utils/request.ts` 的 `call<T>` 类型 + action 契约类型（由 `tools/gen_action_contract.py` 生成，消费方见 `call<T>`）——契约与 registry 漂移会 TS 编译失败<!-- link: when="server/app/api/registry\.ts|server/app/controllers/" hint="契约类型只随 action 面漂移；纯 service 逻辑改动不触发 TS 编译失败形状" -->
- [ ] 新增/改名 action → 重跑 `python3 scripts/gen_api_docs.py` 重生成 `docs/data/接口/api-routes-generated.md` + `api-reference-generated.md`（**`canon_orchestrator --all` 不含此步**；pre-commit 里的自动重生成已停用，漏了由 root pytest `tests/test_gen_api_docs.py::test_d_committed_products_are_fresh` 拦下）<!-- link: when="server/app/api/registry\.ts|server/app/controllers/" -->
- [ ] admin-web 对应 API 模块（若后台也消费该 action）
- [ ] RBAC 权限点：`canon.d/data.rbac.yaml` 登记（漏了功能在线上被权限拦截）。**豁免分支**：`auth: ['user']` 无权限点 action（全员可用、范围由服务端可见店收窄，先例 `audit.schedule_flow` / `report.attendance_daily` / `report.attendance_monthly`）**不登记** RBAC，但必须在 `registry.ts` 的 `ACTION_META` 注记豁免理由，且方案文档写明口径依据<!-- link: patterns="canon.d/data.rbac.yaml" when="server/app/api/registry\.ts|server/app/auth/" -->
- [ ] action 变更影响用户故事：`canon.d/data.us.yaml` 的 `test_loc` 与对应 US 同批登记（R2 联动）<!-- link: when="server/app/api/registry\.ts|server/app/controllers/" hint="用户故事映射只随注册面（新增/改名 action）漂移；纯 service／auth 内部改动不新增用户故事位，禁按节内路径全量提示（守卫 tests/test_linkage_conditional_block_noise.py）" -->
- [ ] 新增非写 action（末段动词只读/聚合/校验语义）→ `tests/test_architecture.py` 的 `A7_NONWRITE_VERBS`<!-- link: when="server/app/api/registry\.ts|server/app/controllers/" hint="动词归类闸只按注册面（新/改 action）判定；服务内部改动不新增动词，禁全量提示" -->
- [ ] 新增**写** action（改业务态或有外部副作用）→ `tests/fixtures/write-verbs.js`（A7 归类闸数据源＝`scripts/lib/route_actions.py::scan_registered_actions_union()`；漏了 A7 FAIL「动词未归类」，判据须注 handler 落点）<!-- link: when="server/app/api/registry\.ts|server/app/controllers/" -->
- [ ] **小程序侧覆盖**：新 action 须在 `tests/miniprogram/*.test.js` 出现 `call('<action>')` **字面**（计数口径＝注释剥离后 `ACTION_RE` 精确 token，注释与测试标题串不算），且本批新增的页面 handler 须在测试内被驱动；两者漏一，`tests/test_coverage_family.py` 按 `canon.d/guards.yaml::coverage.ratchet` 拦提交（L2 后端未覆盖 / 未驱动 handler 各 +1）。**处置方向＝补测下压，禁以上调上限消化**（ratchet 只进不退，铁律 7.2；上限调整属受控层，须审批＋`[STABLE-CORE]`）——范式见 `canon.d/data.us.yaml::test_loc` 条目 90（2026-09-28 分类下拉批：契约例落 `coverage-item.test.js` ＋ `canon.d/test-dedup.yaml` 登记权威文件）<!-- link: when="server/app/api/registry\.ts|server/app/controllers/" hint="覆盖棘轮按注册表里的 action 计数（`call('<action>')` 字面）；纯 service 改动不新增 action，漏测形状不成立（守卫 tests/test_linkage_conditional_block_noise.py）" -->
- [ ] **auth 数组禁给全局池资源挂店围栏步**：目标集合在 canon 是 `team_scoped: false`（全局字典／全局池、无 `team_id` 列）的动作，`ACTION_META` 的 auth **禁含** `team`/`owner`/`owned`/`perm`——四步均硬要 `data.team_id`，「全店模式」（端上 team_id 传空串）调它必 400「缺少店铺 ID」。正解＝走 `['user','anyteamperm']`（`requireAnyTeamPerm` 逐可见店校验权限点、不读 `data.team_id`）＋**服务层租户归属闸**兜底他租户隔离，并登记 `canon.d/guards.yaml::no_team_fence_actions` 台账（守卫 `tests/test_no_team_fence_actions.py` 反向完备：新增 `anyteamperm` 动作漏登即红）<!-- link: when="server/app/api/registry\.ts|server/app/controllers/" hint="店围栏判据的落点是 ACTION_META 的 auth 数组与 handler 落点＝注册面；只动 canon 权限点或 service 内部不构成新的围栏步（守卫 tests/test_linkage_conditional_block_noise.py）" -->
- [ ] 受控层改动（`server/app/auth/*`、canon 生成物、治理文档）→ commit 带 `[STABLE-CORE]` + 全量回归（见 [`08-server-backend`](/checklist/08-server-backend) 清单）

## 新增 action 完整链路（从 0 到上线）

`server/app/controllers/<域>.ts` 实现方法 → `server/app/api/registry.ts` 注册（`ACTION_TO_MODULE` + `ACTION_TO_HANDLER` + `ACTION_META`）→ `canon.d/data.rbac.yaml` 权限点 → 测试（Japa spec + pytest 门禁）→ `canon.d/data.us.yaml::test_loc` 登记（R2）→ 部署（MP 小程序经 HTTP POST /api 调 server；SRV 走 ECS）。

## server action 内部联动表

| 触发修改 | 需同步修改 | 失败表现 |
|---|---|---|
| 新增 Controller 方法 | registry.ts 注册（`ACTION_TO_HANDLER` / `ACTION_META`）+ `ACTION_TO_MODULE` 映射 | 线上 404 |
| 服务引用 canon 枚举 | 保持引用生成物（`server/app/canon-*.generated.ts`），禁内联 | G-2 内联副本守卫 |
| 改 action 契约类型 | 小程序/后台消费方类型同步（重跑 `tools/gen_action_contract.py`） | TS 编译失败 |

## 失败表现（踩坑索引）

- 线上 `{code: 404, msg: 'action not found'}`（只写 Controller 没在 registry 注册）
- 前端 TS 报「类型 ApiActions 上不存在属性」
- root pytest 报 API 生成表过期（`test_gen_api_docs.py::test_d_committed_products_are_fresh`）
- pre-commit R2 守卫要求 E2E 映射同步
