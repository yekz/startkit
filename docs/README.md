# 样例启动项目文档中心

本仓库是**初始化框架**。本目录只描述当前状态与能力，不保留历史方案、审计报告、沿革与归档。变更记录以 `git log` 为准。

## 导航分组

侧栏按 Backstage 实体模型分组。首组「工程纪律」置顶，改任何代码前先看规则。其后四组是**实体**（System / Component / API / Resource），再往下是职能组。目录与分组不是一一对应，以本表为准。

| 组 | 类型 | 内容 | 目录 | 入口 |
|---|---|---|---|---|
| 工程纪律 | 职能 · 置顶 | 工程纪律手册、状态 canon、术语与版本、待办 | `system/` | [栏目首页](/system/README) |
| 系统 | 实体 System | 系统架构、稳定性分层 | `architecture/` | [栏目首页](/architecture/README) |
| 服务 | 实体 Component | 公共服务 15 项：审批流、表单、评论、通知、任务、AI、租户授权、配置、审计备份、上传、活动流、外发、调度、公共库 | `services/` | [栏目首页](/services/README) |
| 接口 | 实体 API | 路由总表、接口参考（生成物） | `data/接口/` | [API 路由总表](/data/接口/api-routes-generated) |
| 数据 | 实体 Resource | 集合字段、集合关系、字段口径、展示名台账 | `data/` | [栏目首页](/data/README) |
| 产品 | 职能 | 产品能力总览、US 清单、业务规则、审批能力矩阵、权限点 | `prd/` | [栏目首页](/prd/README) |
| 体验 | 职能 | 设计 canon、主题系统、组件库、小程序与后台视觉规范 | `design/` | [栏目首页](/design/README) |
| 改动联动 | 职能 | 9 份改动检查清单 | `checklist/` | [栏目首页](/checklist/README) |
| 测试 | 职能 | 测试体系全貌、RBAC 矩阵、覆盖矩阵与对账单 | `testing/` | [栏目首页](/testing/README) |
| 运行 | 职能 | 环境参考、部署、发布回滚、定时任务、安全、故障排查 | `ops/` | [栏目首页](/ops/README) |

**⚙️ = 机器生成物，禁手改。** 侧栏 19 篇带此标记：正文由 `canon.d/*.yaml` 经 `tools/*.py` 渲染或整篇注入，改内容须改 canon 源后跑 `python tools/canon_orchestrator.py --all`，直接改文件会在下次生成时被整份覆盖。判据＝文件首屏自带「机器生成 / 户籍模板 / 整篇 canon 渲染」声明。

## 维护约定

1. 单一权威源＝`canon.d/*.yaml`。改 canon 后跑 `python tools/canon_orchestrator.py --all`。
2. 生成物禁手改：`COLLECTION_FIELDS.md`、`RELATIONS.md`、`接口/*`、`docs_dist/` 由生成器重编。
3. 文档站以 `docs_dist/` 为站点根，由 `python tools/build_docs.py --compile` 从本目录编译。服务入口 `python scripts/serve_docs.py`。
4. 新增文档须跑 `python3 scripts/docs_lint.py --files <文件>`，并挂 `_sidebar.md` 导航。
5. 项目名称由系统设置 `system.project_name` 提供，默认「示例项目」（真值见 `canon.d/config.yaml`）。端上所有品牌位读该配置，禁写第二份字面量。
6. 侧栏一级组折叠由三处协同，升级 docsify 内核须同步核验：① `index.html` 的 `collapsibleSidebarGroups: true`（v5.1 原生，v5.0.0 无此实现）；② `index.html` 的 `SidebarFoldPlugin`，补官方缺的跨刷新记忆（`localStorage` 键 `app.docs.sidebar.collapsed`，按组标题文本索引）；③ `_docsify/custom.css` 末段，放行折叠态下的组标题并自绘箭头（core.css 原规则会把标题一并隐藏）。