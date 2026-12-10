# 检查清单 · 后台 admin-web 联动

> 面向 AI 的「改后台必同步」清单。触发修改项 → 需同步修改项 → 失败表现。

## 触发修改项

<!-- trigger: admin-web/src/views/*.vue -->
<!-- trigger: admin-web/src/components/*.vue -->
<!-- trigger: admin-web/src/api/*.ts -->
<!-- trigger: admin-web/src/router/index.ts -->
<!-- trigger: admin-web/src/layouts/*.vue -->

- 新增页面 / 新增 API 消费 / 消费新字段
- 改 `RegionDashboardView` / `TeamView` / `ScheduleView` 等页面
- 改组件库 / 原生 t-dialog 使用

## 需同步修改项

- [ ] 新增页面 → **决定归属菜单组或合入目标页**：加入 `layouts/nav-config.ts` 的 `navs`／`footerNavs`（有独立菜单，仍是最小权限映射 SSOT，`nav-config.test.ts` 防回退）或目标页右上角 `.page-actions` 入口（合入）；**新增入口须配权限 v-if（`can('perm')`）**，防止越权用户点进 403
- [ ] 新增页面 → `router/index.ts` 路由 + 导航菜单（漏了菜单看不到/404）。
      **SaaS 双域（2026-11-07 起）**：租户域页面挂 `/app/*`（`tenantNavs`／`tenantFooterNavs`），平台域页面挂 `/platform/*`（`platformNavs`）；
      `router.beforeEach` 按父路由 `meta.scope` 与 `auth.scope` 双向硬隔离 —— 平台会话进不了租户域、租户会话进不了平台域，
      漏挂 `meta.scope` 会被隔离中间件按「无域」处理。域内页面一律只组合既有组件与 design token，不新增组件/样式。
- [ ] 改「角色」页 / `role.*` action → 作用域按会话 `source` 隔离：平台会话只读写 `scope=platform`，租户会话只读写 `scope=tenant`（`RolesController.roleScopeOf`）；C 端档 `scope=c` 永不出现在后台。新建角色由后端写入当前模式 scope，前端不传。
- [ ] 新增 API 消费 → `src/api/` 模块 + 后端 action 注册（见 [`02-server-action`](/checklist/02-server-action)）
- [ ] 消费新字段 → `src/types` 同步（TS 编译报错）
- [ ] 新增接口 → 末段动词显式归类：非写进 `A7_NONWRITE_VERBS`、写进 `tests/fixtures/write-verbs.js`（`tests/test_architecture.py`）
- [ ] 改 `RegionDashboardView` → A6 原生对话框基线（t-dialog 计数，`tests/test_architecture.py`）
- [ ] 新增 `window.alert/confirm/prompt` → **必须同步 A6_BASELINE 并注释原因**（实测登记制，2026-08-25 §6 回补；漏登记 → HEAD 本身红阻塞全仓提交）
- [ ] **新增 `variant="text"` 操作按钮 → 禁止**（A9 守卫，`tests/test_architecture.py`；操作按钮一律 `variant="outline"`，2026-08-25 用户裁定全量按钮化）
- [ ] 新增「加载中」文案 → 禁止，统一用 `<t-loading size="large" />`（转圈；2026-08-25 用户裁定 loading 统一）

## 注意事项

- **admin-web 无模拟登录**：`member.impersonate` 真实前端实现在小程序 `member/index.ts`（R-AUTH-4 frontend_loc 已指小程序入口），勿在后台另造
- TeamView 等改按钮/菜单 → 与小程序店铺页契约镜像（后台 = 接 UI 非造后端）
- 只改 admin-web 时部署务必 `bash scripts/deploy.sh --web-only`（必要时 `--force`），避免把并行未提交 WIP 带上生产

## 失败表现（踩坑索引）

- 菜单看不到 / 路由 404 / TS 编译报错
- A6 FAIL（原生对话框基线超限——先判并行 WIP 归属，勿裸改基线）
