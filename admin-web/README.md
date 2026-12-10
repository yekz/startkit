# admin-web · Web 管理后台（仿 Sortly）

老板 / 店长（`owner` / `manager`）电脑端主力工具。

## 目录

| 目录 | 内容 | 阶段 |
|---|---|---|
| `prototype/` | 五页静态线框原型（零依赖，双击可打开） | 线框示例 |
| `src/` | Vue3 + Vite + TS + shadcn-vue/Reka UI + Tailwind v4 + ECharts 工程化实现 | 工程实现 |
| `dist/` | 构建产物（gitignored，线上由 ECS nginx 托管） | - |

## 技术要点

- 路由：**hash 模式**（`createWebHashHistory`），刷新/直链任意子路由无需服务端回退配置；URL 形如 `/#/inventory`。
- UI：shadcn-vue + Reka UI + Tailwind v4（`src/styles/theme.css` 为 CSS-first 入口）+ ECharts（`echarts/core` 按需，饼/柱/仪表/折线）。
- API：`POST {VITE_API_BASE}` 打到 server（AdonisJS）的 action 网关，body `{action,data}` + Bearer token；`admin.login` 仅 owner 可登录。
- 生产 API 基址：`VITE_API_BASE=/api` **相对路径同源反代**（零 CORS；禁改绝对 URL）。该值由部署脚本自动注入——本机直出 dist 时见 `scripts/deploy.sh` 构建命令，ECS 侧构建时见 `scripts/deploy-ecs.sh` 生成的 `admin-web/.env.production`（该文件 gitignored，无需手工准备）。
- 开发：`npm run dev`（端口 5181 `strictPort`；vite 同源代理 `/api` → 本机 server `127.0.0.1:3340`）；测试 `npm run test`；类型 `npm run type-check`。
- 构建：`vite.config.ts` 设 `emptyOutDir=true`，每次构建自动清空 `dist`（防 hash 旧资源堆积混入）。部署侧另有保障：`scripts/deploy-ecs.sh` 注入本地产物前先 `rm -rf` 目标目录。

## 页面

1. `/inventory` 库存总览（文件夹树 + 卡片网格 + 搜索筛选 + 批量操作 + 详情）
2. `/review` 审核中心（待审核 / 通过 / 驳回 / 历史）
3. `/reports` 统计报表（KPI + 饼/柱/仪表/折线，接 report_cache）
4. `/audit` 审计日志（筛选 + CSV 导出）
5. `/settings` 备份与设置（三层备份状态 / 全量导出 / 导入恢复 / 店铺成员审核规则）

**铁律**：深色主题、临期红标 / 正常绿点 / 蓝色主色（不适用「涨红跌绿」）。
