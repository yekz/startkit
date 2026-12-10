# 产品能力总览（初始化框架）

> 本档描述当前能力边界，不记录历史演进。项目名称由系统设置 `system.project_name` 提供，默认「示例项目」。

## 一、框架组成

| 端 | 技术栈 | 入口 |
|---|---|---|
| 服务端 | AdonisJS + MySQL + Lucid | `server/` |
| Web 后台 | Vue3 + Vite + TypeScript | `admin-web/` |
| 小程序 | 微信原生 + TypeScript + 自研 `s-*` 组件 | `miniprogram/` |
| 三端共享 | 函数级共享包 | `packages/common/` |
| 事实源 | 分片 YAML + 统一重编入口 | `canon.d/` + `tools/canon_orchestrator.py` |

## 二、保留能力

| 能力 | 说明 |
|---|---|
| 租户与授权 | `teams` / `team_members` / `user_role_teams`，`team_id` 单轨租户隔离 |
| RBAC | 角色为纯权限模板，权限点与 action 元数据在 `canon.d/data.rbac.yaml` |
| 审批引擎 | 通用能力，业务类型由注册表挂入 |
| 任务域 | `task_templates` / `task_instances` / `task_lists` |
| 表单引擎 | `form_schemas` / `form_schema_versions` / `form_mounts` / `form_submissions` |
| 通知与评论 | `notifications` / `notify_channels` / `comments` |
| AI | 问答、图片核验、会话与纠错 |
| 系统配置 | `global_config` + `canon.d/config.yaml`，后台设置页按分类渲染 |
| 设计体系 | 主题、令牌、组件库与视觉规范 |
| 测试与部署 | 根守卫、Japa、小程序测试、admin vitest、部署与回滚脚本 |

## 三、边界

| 项 | 当前状态 |
|---|---|
| 数据库结构 | 由唯一初始迁移 `100_init_mysql_schema.ts` 建齐 canon 集合与框架表 |
| 文档 | 只保留本目录列出的框架文档，历史方案与归档档已清档 |
| 品牌位 | 统一读 `system.project_name`，构建期元数据使用中性名 |
| 外部域 | 惠支付、海橙嗨选、爆款信号、售后、积分、库存物品、排班假勤、区域等产品面不在此框架内 |

## 四、事实源与判据

- 集合与字段＝`canon.d/data.collections.yaml`，派生文档＝`docs/data/COLLECTION_FIELDS.md`。
- action 与权限＝`server/app/api/registry.ts` ＋ `canon.d/data.rbac.yaml`。
- 配置键＝`canon.d/config.yaml`；运行时读取＝`server/app/services/ConfigService.ts`。
- 改动联动规则＝`docs/checklist/*.md`；提交前跑 `scripts/check_change_linkage.py --staged`。