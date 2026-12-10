# 示例应用 · 连锁门店任务与审批平台

> **本仓是样例启动项目，当前没有已部署环境。** 它用来以后启动别的项目：复制这个仓库起步，替换标识与端点即可。
> 因此开发时无需考虑生产风险。部署能力完整保留（`scripts/deploy.sh`、`scripts/deploy-ecs.sh`、nginx 配置、`docs/ops/` 全套文档长期有效），但当前没有线上实例。
> 代码与配置不得写项目名。事实单源见根 [`AGENTS.md`](AGENTS.md) 第一章。

微信小程序员工端 + Web 管理后台双端同源。覆盖任务派发与核验、审批流、月度审计、角色与表单配置、通知与备份。

<p align="center"><img src="docs/assets/logo.png" alt="示例应用 Logo" width="160"></p>

## 仓库结构

| 目录 | 内容 | 技术 |
|---|---|---|
| `server/` | 后端 API。单入口 `POST /api`，报文 `{ action, data }` | AdonisJS + MySQL（Lucid），Node ≥24 |
| `admin-web/` | 老板后台：月度审计、审批、任务、核验、角色、表单库、审计日志、备份与设置 | Vue 3 + Vite + TypeScript + Tailwind |
| `miniprogram/` | 员工端：工作台、任务、审批、我的 | 微信小程序原生 TypeScript，自研组件 |
| `packages/common/` | 三端共享类型与 canon 生成物 | 本地 `file:` 依赖 |
| `canon.d/` | 单一事实源：配置键、数据契约、RBAC、设计令牌、部署与稳定性分层 | YAML |
| `tools/` | canon 生成器、文档构建、代码扫描 | Python / Node |
| `scripts/` | 部署、环境、测试与守卫脚本。清单见 [`scripts/README.md`](scripts/README.md) | Bash / Python / Node |
| `tests/` | 根守卫（pytest）、小程序桥测试、E2E | pytest / node:test / Playwright |
| `docs/` | Docsify 文档站：方案、架构、数据、设计、运维、测试、清单 | Markdown |
| `skills/feature-dev/` | 功能开发流水线（阶段 0–9） | Skill |

## 快速开始

先备环境。脚本幂等，缺失才补。

```bash
bash scripts/bootstrap-dev.sh
```

再起开发环境。同时启动 server 与 admin-web。

```bash
bash scripts/dev.sh
```

小程序用微信开发者工具打开 `miniprogram/`。依赖安装必须加 `--install-links=true`。

```bash
cd miniprogram && npm install --install-links=true
```

开发端口：server `127.0.0.1:3340`。端口单源在 `canon.d/deploy.yaml`。

## 验证

| 改动域 | 命令 |
|---|---|
| server | `cd server && npm run test`，`npm run lint` |
| admin-web | `npm run type-check`，`npm run test`，`npm run lint` |
| miniprogram | `npm run typecheck`，`npm run lint` |
| 根守卫（正则 / 架构 / 文档 / WXML） | `python -m pytest tests/ -q` |
| 域定向回归 | `bash scripts/run-domain-tests.sh --staged` |
| 小程序逻辑 E2E | `bash scripts/run-miniprogram-tests.sh` |
| canon 生成物 | `python tools/canon_orchestrator.py --all` |

## 部署

一键发布，自动判定小程序与后端两端。

```bash
bash scripts/deploy.sh
```

ECS 侧蓝绿发布由 `scripts/deploy-ecs.sh` 负责。线上目录、端口与版本单源在 `canon.d/deploy.yaml`。
小程序上传成功即成为体验版。没有「选为体验版」这一步。

## 项目状态与规则入口

| 内容 | 位置 |
|---|---|
| AI 上下文入口：铁律、环境事实、对话协议 | [`AGENTS.md`](AGENTS.md) |
| 当前待办与已知问题 | [`docs/system/待办.md`](docs/system/待办.md) |
| 工程纪律手册 | [`docs/system/工程纪律手册.md`](docs/system/工程纪律手册.md) |
| 系统架构 | [`docs/architecture/系统架构.md`](docs/architecture/系统架构.md) |
| 数据契约与集合字段 | [`docs/data/`](docs/data/) |
| 设计体系 | [`docs/design/README.md`](docs/design/README.md) |
| 产品需求 | [`docs/prd/README.md`](docs/prd/README.md) |
| 功能开发流水线 | [`skills/feature-dev/SKILL.md`](skills/feature-dev/SKILL.md) |

部署版本号与最近发布批只看 `canon.d/deploy.yaml`。变更历史只看 `git log`。

## 铁律摘要

1. 任务完成即 commit 并 push。
2. 改文件前先读文件。改规则先 docs 后代码。
3. 生成物禁手改：`canon-*.generated.*`、`docs/data/COLLECTION_FIELDS.md`、`server/database/schema.ts`。改 `canon.d/` 后跑 `python tools/canon_orchestrator.py --all`。
4. 临时产物只进 `scripts/tmp/`。该目录不得有被跟踪文件。
5. 「已修复」必须在磁盘找到代码与测试。缺一不算。
