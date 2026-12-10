# 公共服务 · 栏目首页

本栏目与 `architecture/` 并列为一级文档目录。每份文档描述一个功能服务的**当前能力与入口**，不记录历史演进。

| 服务 | 文档 | 主入口 |
|---|---|---|
| 审批流引擎 | [审批流引擎](/services/审批流引擎) | `server/app/services/ApprovalFlowService.ts`、`server/app/services/lib/FlowEngine.ts` |
| 审批注册表与接入流程 | [审批注册表与接入流程](/services/审批注册表与接入流程) | `canon.d/data.capabilities.yaml`、`tools/gen_approval_registry.py` |
| 表单引擎 | [表单引擎](/services/表单引擎) | `server/app/services/FormSchemaService.ts`、`FormMountService.ts`、`FormSubmissionService.ts` |
| 评论服务 | [评论服务](/services/评论服务) | `server/app/services/CommentsService.ts` |
| 通知服务 | [通知服务](/services/通知服务) | `server/app/services/notify.ts`、`notification.ts` |
| 任务服务 | [任务服务](/services/任务服务) | `server/app/services/TaskService.ts`、`TaskDutyService.ts` |
| AI 服务 | [AI 服务](/services/AI服务) | `server/app/services/ai-shared.ts`、`ask-context.ts`、`ai-answer-blocks.ts` |
| 租户与授权 | [租户与授权](/services/租户与授权) | `server/app/auth/`、`server/app/services/team-service.ts` |
| 系统配置 | [系统配置](/services/系统配置) | `server/app/services/ConfigService.ts` |
| 审计与备份 | [审计与备份](/services/审计与备份) | `server/app/services/audit.ts`、`admin-backup.ts` |
| 附件与上传 | [附件与上传](/services/附件与上传) | `server/app/services/upload.ts`、`thumbnails.ts` |
| 活动流与关注 | [活动流与关注](/services/活动流与关注) | `server/app/services/lib/ActivityFeed.ts`、`FollowEvents.ts` |
| 外发通道 | [外发通道](/services/外发通道) | `server/app/services/feishu.ts`、`wechat.ts` |
| 调度与提醒 | [调度与提醒](/services/调度与提醒) | `server/app/tasks/`、`server/app/listeners/` |
| 公共库 | [公共库](/services/公共库) | `server/app/services/lib/` |

## 约定

1. 服务事实源＝代码与 `canon.d/*.yaml`。文档只做索引与边界说明，禁抄第二份值。
2. 新增或退役服务时，同步更新本表与 `docs/_sidebar.md`。
3. 服务间调用一律经注册表或 service 出口，禁跨服务直读他人表。
