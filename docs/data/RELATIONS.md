<!-- 整篇块模板 · 关系户籍（git 跟踪）——内容 100% 由 GEN:BLOCK relations 渲染，产物落 docs_dist/data/RELATIONS.md（git 不跟踪，serve 启动/变动重编生成） -->
<!-- 改关系声明只改 canon.d/data.relations.yaml，跑 python tools/canon_orchestrator.py --all 重建 -->

<!-- GEN:BLOCK relations -->
# 集合关系矩阵（机器生成 · 禁止手改）

> **本文件由 `canon.d/data.relations.yaml` 经 `tools/gen_relations_doc.py` 生成，禁止手改。**
>
> 手改会在下次编译时被覆盖，且 G-2 新鲜度闸门会因 diff 而红。
> 改关系声明：改 `canon.d/data.relations.yaml` → 跑 `python tools/canon_orchestrator.py --all`。
> 关系装饰器产出：`tools/gen_db_schema.py` → `server/app/models/*.ts`（**未 preload 不进 toJSON，wire 契约 diff=0**）。

共 **100** 条关系、覆盖 **30** 个模型。

## 关系图（文字表）

> 仅列**两端都在域内**的边（跨域边如 `team_id` 已在矩阵/明细表覆盖），避免全量 202 条过密。

### 店铺·用户·权限域（1 条边）

| 起点 | 关系 | 终点 | 键 / 说明 |
|---|---|---|---|
| `roles` | `belongsTo` | `users` | fk=`role_id` |

### 审批·多态评论域（0 条边）

本域内没有两端都在域内的边。

### 物品·任务域（7 条边）

| 起点 | 关系 | 终点 | 键 / 说明 |
|---|---|---|---|
| `task_instances` | `belongsTo` | `task_instances` | fk=`parent_id` |
| `task_instances` | `hasMany` | `task_instances` | fk=`parent_id` |
| `task_lists` | `belongsTo` | `task_instances` | fk=`task_list_id` |
| `task_lists` | `belongsTo` | `task_templates` | fk=`task_list_id` |
| `task_lists` | `hasMany` | `task_instances` | fk=`task_list_id` |
| `task_templates` | `belongsTo` | `task_instances` | fk=`template_id` |
| `task_templates` | `hasMany` | `task_instances` | fk=`template_id` |


| 关系类型 | 条数 | 说明 |
|---|---|---|
| `belongsTo` | 59 | 子→父（含语义外键，显式 property） |
| `hasMany` | 38 | 父→子（常规外键反向） |
| `hasOne` | 1 | 一对一（全库仅 user_prefs 一组） |
| `morphMany` | 1 | 多态评论（leaves/expenses/shift_swaps/task_instances → comments） |
| `morphTo` | 1 | 多态父模型（comments → leave/expense/swap/task） |
| **合计** | **100** | — |

## 按模型关系明细

| 模型 | 关系 |
|---|---|
| `admin_login_qrs` | `belongsTo member→members` (fk=`user_id`) |
| `admin_sessions` | `belongsTo member→members` (fk=`user_id`) |
| `ai_conversations` | `belongsTo team→teams` (fk=`team_id`)<br>`belongsTo member→members` (fk=`user_id`) |
| `ai_messages` | `belongsTo team→teams` (fk=`team_id`)<br>`belongsTo member→members` (fk=`user_id`) |
| `approval_flow_versions` | `belongsTo approvalFlow→approval_flows` (fk=`flow_id`)<br>`belongsTo team→teams` (fk=`team_id`)<br>`belongsTo createdBy→members` (fk=`created_by`) |
| `approval_flows` | `belongsTo team→teams` (fk=`team_id`)<br>`belongsTo createdBy→members` (fk=`created_by`)<br>`belongsTo updatedBy→members` (fk=`updated_by`)<br>`hasMany approvalFlowVersions→approval_flow_versions` (fk=`flow_id`) |
| `approval_tasks` | `belongsTo team→teams` (fk=`team_id`)<br>`belongsTo approver→members` (fk=`approver_id`)<br>`belongsTo transferredTo→members` (fk=`transferred_to`) |
| `audit_logs` | `belongsTo team→teams` (fk=`team_id`)<br>`belongsTo member→members` (fk=`user_id`) |
| `comments` | `belongsTo team→teams` (fk=`team_id`)<br>`belongsTo member→members` (fk=`user_id`)<br>`morphTo(module: task→task_instances)` |
| `error_log` | `belongsTo team→teams` (fk=`team_id`)<br>`belongsTo member→members` (fk=`user_id`) |
| `form_mounts` | `belongsTo formSchema→form_schemas` (fk=`schema_id`)<br>`belongsTo taskTemplate→task_templates` (fk=`ref_id`)<br>`belongsTo approvalFlow→approval_flows` (fk=`ref_id`)<br>`belongsTo createdBy→members` (fk=`created_by`)<br>`belongsTo updatedBy→members` (fk=`updated_by`) |
| `form_schema_versions` | `belongsTo formSchema→form_schemas` (fk=`schema_id`)<br>`belongsTo createdBy→members` (fk=`created_by`) |
| `form_schemas` | `belongsTo createdBy→members` (fk=`created_by`)<br>`belongsTo updatedBy→members` (fk=`updated_by`)<br>`hasMany formSchemaVersions→form_schema_versions` (fk=`schema_id`)<br>`hasMany formMounts→form_mounts` (fk=`schema_id`)<br>`hasMany formSubmissions→form_submissions` (fk=`schema_id`) |
| `form_submissions` | `belongsTo team→teams` (fk=`team_id`)<br>`belongsTo formSchema→form_schemas` (fk=`schema_id`)<br>`belongsTo submittedBy→members` (fk=`submitted_by`) |
| `impersonation_sessions` | `belongsTo team→teams` (fk=`team_id`)<br>`belongsTo impersonator→platform_admins` (fk=`impersonator_id`)<br>`belongsTo member→members` (fk=`user_id`) |
| `invitations` | `belongsTo team→teams` (fk=`team_id`)<br>`belongsTo role→roles` (fk=`role_id`)<br>`belongsTo member→members` (fk=`invited_by`) |
| `members` | `hasMany adminLoginQrs→admin_login_qrs` (fk=`user_id`)<br>`hasMany adminSessions→admin_sessions` (fk=`user_id`)<br>`hasMany aiConversations→ai_conversations` (fk=`user_id`)<br>`hasMany aiMessages→ai_messages` (fk=`user_id`)<br>`hasMany auditLogs→audit_logs` (fk=`user_id`)<br>`hasMany errorLog→error_log` (fk=`user_id`)<br>`hasMany impersonationSessions→impersonation_sessions` (fk=`user_id`)<br>`hasOne userPref→user_prefs` (fk=`user_id`)<br>`hasMany formSubmissions→form_submissions` (fk=`submitted_by`)<br>`hasMany notifyChannels→notify_channels` (fk=`user_id`)<br>`hasMany notifications→notifications` (fk=`user_id`)<br>`hasMany wxEmployeeSubscriptions→wx_employee_subscriptions` (fk=`user_id`)<br>`belongsTo team→teams` (fk=`team_id`)<br>`belongsTo role→roles` (fk=`role_id`) |
| `notifications` | `belongsTo user→members` (fk=`user_id`)<br>`belongsTo team→teams` (fk=`team_id`) |
| `notify_channels` | `belongsTo user→members` (fk=`user_id`) |
| `platform_admins` | `belongsTo role→roles` (fk=`role_id`) |
| `roles` | `hasMany taskInstances→task_instances` (fk=`role_id`)<br>`hasMany taskTemplates→task_templates` (fk=`role_id`)<br>`hasMany members→members` (fk=`role_id`) |
| `serial_counters` | `belongsTo team→teams` (fk=`team_id`) |
| `task_instances` | `belongsTo role→roles` (fk=`role_id`)<br>`belongsTo team→teams` (fk=`team_id`)<br>`belongsTo parent→task_instances` (fk=`parent_id`)<br>`belongsTo taskList→task_lists` (fk=`task_list_id`)<br>`belongsTo taskTemplate→task_templates` (fk=`template_id`)<br>`belongsTo creator→members` (fk=`creator_id`)<br>`hasMany taskInstances→task_instances` (fk=`parent_id`)<br>`morphMany comments→comments` (task) |
| `task_lists` | `hasMany taskInstances→task_instances` (fk=`task_list_id`) |
| `task_templates` | `hasMany taskInstances→task_instances` (fk=`template_id`)<br>`belongsTo team→teams` (fk=`team_id`)<br>`belongsTo role→roles` (fk=`role_id`)<br>`belongsTo taskList→task_lists` (fk=`task_list_id`) |
| `teams` | `hasMany aiConversations→ai_conversations` (fk=`team_id`)<br>`hasMany aiMessages→ai_messages` (fk=`team_id`)<br>`hasMany auditLogs→audit_logs` (fk=`team_id`)<br>`hasMany errorLog→error_log` (fk=`team_id`)<br>`hasMany impersonationSessions→impersonation_sessions` (fk=`team_id`)<br>`hasMany serialCounters→serial_counters` (fk=`team_id`)<br>`hasMany taskInstances→task_instances` (fk=`team_id`)<br>`hasMany taskLists→task_lists` (fk=`team_id`)<br>`hasMany taskTemplates→task_templates` (fk=`team_id`)<br>`hasMany approvalTasks→approval_tasks` (fk=`team_id`)<br>`hasMany approvalFlows→approval_flows` (fk=`team_id`)<br>`hasMany approvalFlowVersions→approval_flow_versions` (fk=`team_id`)<br>`hasMany formSubmissions→form_submissions` (fk=`team_id`)<br>`hasMany notifications→notifications` (fk=`team_id`)<br>`hasMany members→members` (fk=`team_id`)<br>`hasMany invitations→invitations` (fk=`team_id`)<br>`hasMany tenantConfigs→tenant_configs` (fk=`team_id`) |
| `tenant_configs` | `belongsTo team→teams` (fk=`team_id`) |
| `user_prefs` | `belongsTo member→members` (fk=`user_id`) |
| `users` | `belongsTo role→roles` (fk=`role_id`) |
| `wx_employee_subscriptions` | `belongsTo user→members` (fk=`user_id`) |

## 外键列 → 关系映射

| 子集合 | 外键列 | belongsTo | 反向 hasMany（父侧） |
|---|---|---|---|
| `admin_login_qrs` | `user_id` | `member→members` | `adminLoginQrs→admin_login_qrs` |
| `admin_sessions` | `user_id` | `member→members` | `adminSessions→admin_sessions` |
| `ai_conversations` | `team_id` | `team→teams` | `aiConversations→ai_conversations` |
| `ai_conversations` | `user_id` | `member→members` | `aiConversations→ai_conversations` |
| `ai_messages` | `team_id` | `team→teams` | `aiMessages→ai_messages` |
| `ai_messages` | `user_id` | `member→members` | `aiMessages→ai_messages` |
| `approval_flow_versions` | `created_by` | `createdBy→members` | — |
| `approval_flow_versions` | `flow_id` | `approvalFlow→approval_flows` | `approvalFlowVersions→approval_flow_versions` |
| `approval_flow_versions` | `team_id` | `team→teams` | `approvalFlowVersions→approval_flow_versions` |
| `approval_flows` | `created_by` | `createdBy→members` | — |
| `approval_flows` | `team_id` | `team→teams` | `approvalFlows→approval_flows` |
| `approval_flows` | `updated_by` | `updatedBy→members` | — |
| `approval_tasks` | `approver_id` | `approver→members` | — |
| `approval_tasks` | `team_id` | `team→teams` | `approvalTasks→approval_tasks` |
| `approval_tasks` | `transferred_to` | `transferredTo→members` | — |
| `audit_logs` | `team_id` | `team→teams` | `auditLogs→audit_logs` |
| `audit_logs` | `user_id` | `member→members` | `auditLogs→audit_logs` |
| `comments` | `team_id` | `team→teams` | — |
| `comments` | `user_id` | `member→members` | — |
| `error_log` | `team_id` | `team→teams` | `errorLog→error_log` |
| `error_log` | `user_id` | `member→members` | `errorLog→error_log` |
| `form_mounts` | `created_by` | `createdBy→members` | — |
| `form_mounts` | `ref_id` | `approvalFlow→approval_flows` | — |
| `form_mounts` | `ref_id` | `taskTemplate→task_templates` | — |
| `form_mounts` | `schema_id` | `formSchema→form_schemas` | `formMounts→form_mounts` |
| `form_mounts` | `updated_by` | `updatedBy→members` | — |
| `form_schema_versions` | `created_by` | `createdBy→members` | — |
| `form_schema_versions` | `schema_id` | `formSchema→form_schemas` | `formSchemaVersions→form_schema_versions` |
| `form_schemas` | `created_by` | `createdBy→members` | — |
| `form_schemas` | `updated_by` | `updatedBy→members` | — |
| `form_submissions` | `schema_id` | `formSchema→form_schemas` | `formSubmissions→form_submissions` |
| `form_submissions` | `submitted_by` | `submittedBy→members` | `formSubmissions→form_submissions` |
| `form_submissions` | `team_id` | `team→teams` | `formSubmissions→form_submissions` |
| `impersonation_sessions` | `impersonator_id` | `impersonator→platform_admins` | — |
| `impersonation_sessions` | `team_id` | `team→teams` | `impersonationSessions→impersonation_sessions` |
| `impersonation_sessions` | `user_id` | `member→members` | `impersonationSessions→impersonation_sessions` |
| `invitations` | `invited_by` | `member→members` | — |
| `invitations` | `role_id` | `role→roles` | — |
| `invitations` | `team_id` | `team→teams` | `invitations→invitations` |
| `members` | `role_id` | `role→roles` | `members→members` |
| `members` | `team_id` | `team→teams` | `members→members` |
| `notifications` | `team_id` | `team→teams` | `notifications→notifications` |
| `notifications` | `user_id` | `user→members` | `notifications→notifications` |
| `notify_channels` | `user_id` | `user→members` | `notifyChannels→notify_channels` |
| `platform_admins` | `role_id` | `role→roles` | — |
| `serial_counters` | `team_id` | `team→teams` | `serialCounters→serial_counters` |
| `task_instances` | `creator_id` | `creator→members` | — |
| `task_instances` | `parent_id` | `parent→task_instances` | `taskInstances→task_instances` |
| `task_instances` | `role_id` | `role→roles` | `taskInstances→task_instances` |
| `task_instances` | `task_list_id` | `taskList→task_lists` | `taskInstances→task_instances` |
| `task_instances` | `team_id` | `team→teams` | `taskInstances→task_instances` |
| `task_instances` | `template_id` | `taskTemplate→task_templates` | `taskInstances→task_instances` |
| `task_templates` | `role_id` | `role→roles` | `taskTemplates→task_templates` |
| `task_templates` | `task_list_id` | `taskList→task_lists` | — |
| `task_templates` | `team_id` | `team→teams` | `taskTemplates→task_templates` |
| `tenant_configs` | `team_id` | `team→teams` | `tenantConfigs→tenant_configs` |
| `user_prefs` | `user_id` | `member→members` | — |
| `users` | `role_id` | `role→roles` | — |
| `wx_employee_subscriptions` | `user_id` | `user→members` | `wxEmployeeSubscriptions→wx_employee_subscriptions` |

<!-- /GEN:BLOCK -->

## 坑点与修正记录（2026-09-01 实证 · 手写区）

> 区间内由生成器回写，本段为手写工程记录（snake_case 坑与历史修正，防复发）。

1. **foreignKey 必须显式**：Lucid 默认推 `usersId`/`teamId`（camelCase），与本库 snake_case 列不符 → 每条关系显式 `foreign_key`（缺省推导也不可靠）。
2. **同表多外键属性名冲突**：`boxes.from_team_id`/`target_team_id` 都指向 teams → 默认 belongsTo 属性名都是 `team` 冲突 → 生成器支持 `property` 显式（fromTeam/targetTeam/approver/creator/member/owner/fromUser/toUser/primaryTeam/relatedItem 等）。
3. **生成器原有 2 处错误外键**：`change_requests hasMany change_request_approvals` 用了 `change_request_id`（实际列 `request_id`）；`task_templates hasMany task_instances` 用了 `task_template_id`（实际列 `template_id`）——已修正。
6. **morph 手写移除**：Comments.morphTo + 4 个 morphMany 从手写区移入生成器（canon 声明 `name`/`morph_value`/`morph_map`），属性类型 `Comments[]`/`any` 与手写形态一致。
7. **task_comments 无模型**：旧评论表（已迁 comments 多态）在 canon 有集合但无模型 → 关系声明跳过，避免 `Cannot find module './TaskComments.js'`。
8. **hasManyThrough 参数必须显式**：Lucid 默认推导 camelCase（countryId/userId）→ snake_case 坑；`foreign_key`（through 指向源）与 `through_foreign_key`（related 指向 through）必须显式声明。
9. **hasOne 与自动补全 hasMany 双关系冲突**：`users` 曾同时有 `hasMany user_prefs`（自动补全反向）+ `hasOne user_prefs`（裁定声明）同 fk → 生成脚本 `NO_REVERSE_HASMANY` 排除表，202→201 条。
