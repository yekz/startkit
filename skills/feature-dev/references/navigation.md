# 导航索引 · 什么时候读哪份文档

本文件是 `feature-dev` 的指路补充：告诉每个阶段**该读哪份文档、读哪一段、为什么**。
所有路径均为仓库相对路径。

## 按阶段导航

| 阶段 | 要解决什么问题 | 读哪份文档 | 读哪一段 |
|---|---|---|---|
| 0 定位影响面 | 我改的东西会牵动什么 | `docs/checklist/README.md` | 先读 README，再按改动域打开 `01`–`08` 对应清单 |
| 0 定位影响面 | 改动是不是冻结/受控层 | `canon.d/stability.yaml` | `frozen:` / `controlled:` 清单；判层实调 `scripts/lib/stability_common.py` |
| 1 方案文档 | 三道闸怎么过、方案怎么写 | `AGENTS.md` 1.4 对话协议 | 前置三道闸、后置收口格式 |
| 1 方案文档 | 方案档命名与登记 | `docs/方案/INDEX.md` + `docs/_sidebar.md` | 命名 `YYYY-MM-DD-标题.md`；两处都要挂 |
| 2 canon 契约 | canon 各域管什么、改了生成什么 | `docs/checklist/01-canon-ssot.md` | 生成物与消费方映射表 |
| 2 canon 契约 | 改完 canon 必须跑什么 | `docs/checklist/08-server-backend.md` | canon 统一归口、模型/迁移禁手改 |
| 3 数据层 | 字段能不能为 NULL、外键怎么建 | `docs/data/字段口径.md` + `docs/checklist/04-schema-migration.md` | 字段口径先改；迁移硬约束与线上 DDL |
| 3 数据层 | 造数要遵守什么产品语义 | `canon.d/data.rules.yaml` | 全局扫一遍规则 |
| 3 数据层 | factory 要覆盖哪些列 | `server/AGENTS.md` | MySQL 与造数基线、跑测试纪律 |
| 4 测试先行 | 测试落点与登记 | `docs/checklist/07-testing.md` | 四套测试面与守卫速查 |
| 4 测试先行 | 小程序测试怎么跑 | `miniprogram/AGENTS.md` | 宿主节点、编译缓存、测试入口 |
| 5 业务代码 | 分层与查询范式 | `docs/architecture/系统架构.md` | 分层约定、租户隔离 |
| 5 业务代码 | 哪些轮子必须复用 | `docs/system/工程纪律手册.md` §三 + §四 | 代码规范、Lucid preload、数据与存储 |
| 6 自觉回归 | 提交前要跑什么 | `AGENTS.md` 1.2 + `AGENTS.md` 1.3 | 提交前自觉回归清单、联动检查 |
| 6 自觉回归 | 域怎么定向 | `canon.d/test-domains.yaml` + `bash scripts/run-domain-tests.sh --list` | 域表 SSOT 与域成员 |
| 7 文档回写 | 待办表怎么维护 | `docs/system/工程纪律手册.md` §2.5 | 变更归档、删行即归档结果 |
| 8 提交推送 | 推送顺序与边界 | `docs/system/工程纪律手册.md` §一 | Git 协作与提交 |
| 8 提交推送 | 部署怎么走 | `docs/ops/一键部署.md` | 两端判定；`bash scripts/deploy.sh` |
| 9 技能自迭代 | 发现技能遗漏怎么办 | `skills/feature-dev/SKILL.md` | 阶段 9：触发信号 → 提案确认 → 改源 → CHANGELOG → 重装 |

## 按文档找阶段（反向索引）

| 文档 | 属于哪个阶段 | 关键要点 |
|---|---|---|
| `docs/system/工程纪律手册.md` | 全部（尤其 1/6/7/8） | 铁律全集。改规则须先用户确认 |
| `AGENTS.md` | 每次会话开头 | 高频红线 + 提交前自觉回归 + 对话协议 |
| `docs/checklist/01`–`08` | 0/6 | 每份三段式：触发 → 需同步 → 失败表现 |
| `canon.d/stability.yaml` | 0/3/6 | 分层清单 SSOT，被脚本直读 |
| `canon.d/data.*.yaml` | 2/3 | 枚举/集合/规则/RBAC/错误码单一事实源 |
| `canon.d/test-domains.yaml` | 6 | 域定向回归域表 SSOT |
| `docs/data/COLLECTION_FIELDS.md` | 3 | 字段户籍，GEN:BLOCK 禁手改 |
| `docs/data/RELATIONS.md` | 3 | 关系户籍，GEN:BLOCK 禁手改 |
| `docs/architecture/系统架构.md` | 5 | 当前架构唯一权威源 |
| `docs/architecture/稳定性分层治理.md` | 0/6 | 分层设计权威源（清单以 yaml 为准） |
| `docs/checklist/07-testing.md` | 4/6 | 四套测试面与守卫索引 |
| `docs/prd/US-清单.md` | 7 | E2E 映射：每个 US 至少一个用例 |
| `docs/system/术语与版本.md` | 1/7 | 术语与版本号唯一源 |
| `docs/ops/一键部署.md` | 8 | 两端独立判定部署 |
| `server/AGENTS.md` / `miniprogram/AGENTS.md` / `admin-web/AGENTS.md` / `scripts/AGENTS.md` | 改对应端前 | 各域恒真环境约束 |

## 不在这里的规则

凡是上表没列到具体段落的，一律按需精读、以仓库原文为准。本导航只定位，不替代原文。
