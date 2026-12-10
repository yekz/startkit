# 第三方依赖与许可

本文件概括本项目直接使用的第三方依赖及其许可证。版本来自各端 `package.json`，许可证来自本地安装的 `node_modules/<包名>/package.json` 的 `license` 字段。完整依赖树与传递依赖以其各自发布包内的 LICENSE 文件为准。

本项目自身代码采用 Apache-2.0，见 [LICENSE](./LICENSE)。

## 后端 server（Node.js）

| 依赖 | 版本 | 许可证 | 用途 |
|---|---|---|---|
| `@adonisjs/*`（core、lucid、ace、bodyparser、cors、drive、lock、otel、repl、static、transmit、assembler、tsconfig 等） | 见 `server/package.json` | MIT | Web 框架、ORM、CLI 与插件 |
| `@japa/*`（runner、assert、expect、expect-type、file-system、spec-reporter） | 见 `server/package.json` | MIT | 测试框架 |
| `@vinejs/vine` | ^4.4.0 | MIT | 请求校验 |
| `@poppinss/events` | ^1.0.2 | MIT | 事件系统 |
| `@outloud/adonis-scheduler` | ^2.0.0 | MIT | 定时任务 |
| `@opentelemetry/api` | ^1.10.0 | Apache-2.0 | 可观测性 |
| `axios` | ^1.21.1 | MIT | HTTP 客户端 |
| `mysql2` | ^3.24.6 | MIT | MySQL 驱动 |
| `dotenv` | ^18.0.10 | BSD-2-Clause | 环境变量加载 |
| `luxon` | ^3.7.2 | MIT | 日期时间处理 |
| `marked` | ^18.2.0 | MIT | Markdown 渲染 |
| `reflect-metadata` | ^0.2.2 | Apache-2.0 | 装饰器元数据 |
| `sharp` | ^0.35.5 | Apache-2.0 | 图像处理 |
| `ssim.js` | ^3.5.0 | MIT | 图像结构相似度 |
| `@faker-js/faker` | ^10.6.0 | MIT | 测试数据生成 |
| `eslint` / `typescript-eslint` / `tsx` / `typescript` 等工具链 | 见 `server/package.json` | MIT / Apache-2.0（TypeScript 为 Apache-2.0） | lint、类型检查与运行 |
| `@esbuild/linux-x64`（可选依赖） | ^0.28.2 | MIT（npm registry license 字段核实） | esbuild Linux 原生二进制 |
| `@holoyan/adonisjs-polymorphic` | ^0.1.1 | 开源依赖（作者确认；registry 未标注具体许可证） | AdonisJS 多态关系插件 |

## 前端 admin-web（Vue 3 + Vite）

| 依赖 | 版本 | 许可证 | 用途 |
|---|---|---|---|
| `vue` | ^3.5.45 | MIT | 前端框架 |
| `vue-router` | ^5.5.0 | MIT | 路由 |
| `@tanstack/vue-query` | ^5.107.1 | MIT | 数据请求状态 |
| `@vueuse/core` | ^15.0.0 | MIT | 组合式工具 |
| `axios` | ^1.21.1 | MIT | HTTP 客户端 |
| `reka-ui` | ^2.11.0 | MIT | 无样式组件 |
| `shadcn-vue` | ^2.9.0 | MIT | 组件集合 |
| `@lucide/vue` | ^1.72.0 | ISC | 图标 |
| `echarts` | ^6.1.0 | Apache-2.0 | 图表 |
| `md-editor-v3` | ^7.1.0 | MIT | Markdown 编辑器 |
| `qrcode` | ^1.5.4 | MIT | 二维码生成 |
| `class-variance-authority` | ^0.7.1 | Apache-2.0 | 样式变体 |
| `clsx` / `tailwind-merge` / `tw-animate-css` | ^2.1.1 / ^3.7.0 / ^1.4.0 | MIT | 样式工具类 |
| `@adonisjs/transmit-client` | ^1.1.0 | MIT | 服务端推送客户端 |
| `vite` / `vitest` / `vue-tsc` / `typescript` / `eslint` / `tailwindcss` 等工具链 | 见 `admin-web/package.json` | MIT（TypeScript 为 Apache-2.0） | 构建、测试、类型与 lint |
| `@playwright/test` | ^1.65.0 | Apache-2.0 | 端到端测试 |

## 小程序 miniprogram

小程序端自研组件体系，零第三方 UI 依赖。运行时仅使用本地共享包 `@app/common`（项目自有代码，随本仓发布）。

| 依赖 | 版本 | 许可证 | 用途 |
|---|---|---|---|
| `@typescript-eslint/*` / `eslint` / `typescript` | 见 `miniprogram/package.json` | MIT / Apache-2.0（TypeScript 为 Apache-2.0） | lint 与类型检查 |
| `jsdom` | ^31.0.0 | MIT | 测试 DOM 环境 |
| `miniprogram-api-typings` | ^5.3.1 | MIT | 小程序 API 类型 |
| `miniprogram-simulate` | ^1.6.2 | MIT | 小程序渲染级测试 |

## 文档站 vendored 资产

| 文件 | 许可证 | 说明 |
|---|---|---|
| `docs/_docsify/docsify.min.js` | MIT | Docsify v5 官方产物，原样 vendored，随仓库发布 |
| `docs/_docsify/search.min.js` | MIT | Docsify v5 官方 search 插件，原样 vendored，随仓库发布 |
| `docs/_docsify/core.css` / `core-dark.css` / `custom.css` | 项目自有样式 | 基于 Docsify 主题定制 |

## 项目自有资产

| 文件 | 说明 |
|---|---|
| `admin-web/public/logo.png`、`miniprogram/assets/logo.png`、`docs/assets/logo.png`、`docs/assets/logo.jpg` | 项目自有资产，随本仓以 Apache-2.0 发布 |

## 发布前待办

- 第三方许可证已核对：`@esbuild/linux-x64` 为 MIT；`@holoyan/adonisjs-polymorphic` 作者确认开源。
- logo 资产为项目自有，随仓库以 Apache-2.0 发布。
- 本项目已启用 CI，也不打包运行时依赖进单一分发物。发布正式版本时，建议在 release 流程中生成完整依赖许可证清单（SBOM）。