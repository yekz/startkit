<!-- 整篇块模板 · 户籍（git 跟踪）——内容 100% 由 GEN:BLOCK collections 渲染，产物落 docs_dist/data/COLLECTION_FIELDS.md（git 不跟踪，serve 启动/变动重编生成） -->
<!-- 改字段口径只改 canon.d/data.collections.yaml，跑 serve 或 python tools/build_docs.py --compile 重建 -->

<!-- GEN:BLOCK collections -->
# 集合字段矩阵（机器生成 · 禁止手改）

> **本文件由 `canon.yaml` 的 `data.collections` 经 `tools/gen_field_docs.py` 生成，禁止手改。**
>
> 手改会在下次生成时被覆盖，且 G-2 新鲜度闸门会因 diff 而红。
> 改字段口径：改 `canon.yaml` 的 `data.collections` → 跑 `python tools/gen_field_docs.py`。
> 集合名即 MySQL 表名（Lucid ORM，单库无前缀隔离；dev/prod 物理分离）。

共 **33** 个集合、**386** 个字段。

- 店铺作用域（必带 `team_id`）：**17** 个 —— `ai_conversations`、`approval_flow_versions`、`approval_flows`、`approval_tasks`、`audit_logs`、`comments`、`error_log`、`form_submissions`、`impersonation_sessions`、`invitations`、`members`、`serial_counters`、`task_instances`、`task_lists`、`task_templates`、`teams`、`tenant_configs`
- 非店铺作用域：**16** 个 —— `admin_login_qrs`、`admin_sessions`、`ai_messages`、`backup_logs`、`form_mounts`、`form_schema_versions`、`form_schemas`、`global_config`、`notification_point_configs`、`notifications`、`notify_channels`、`platform_admins`、`roles`、`user_prefs`、`users`、`wx_employee_subscriptions`
- 临时/系统态（不入业务态盘点白名单）：**5** 个 —— `admin_login_qrs`、`admin_sessions`、`backup_logs`、`impersonation_sessions`、`invitations`

## admin_login_qrs

`非店铺作用域` · `不入盘点白名单（临时/系统态）`

| 字段 | 类型 | 口径 |
|---|---|---|
| `code` | string | 登录码，大写 |
| `status` | string | 枚举：`admin_login_qr_status` |
| `user_id` | integer | 可空（登录码未消费时无用户） |
| `expires_at` | datetime |  |
| `device_id` | string | 设备标识 |
| `created_at` | datetime | 创建时间 |
| `consumed_at` | datetime | 扫码消费时间 |

## admin_sessions

`非店铺作用域` · `不入盘点白名单（临时/系统态）`

| 字段 | 类型 | 口径 |
|---|---|---|
| `user_id` | integer |  |
| `token_hash` | string? | sha256 存储（071 迁移净效果；登录必有） |
| `created_at` | datetime |  |
| `expires_at` | datetime | 7 天有效 |
| `source` | string | 登录来源（normal=正常登录 / invite=邀请口令快速登录）；改 invite_code 时自动 sweep invite token 强制下线 |

## ai_conversations

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | genId('ai') |
| `team_id` | integer | 可空：NULL 表示全局 AI 对话模式（不绑定店铺） |
| `user_id` | integer | 归属用户 user_id |
| `title` | string |  |
| `created_at` | datetime | ISO 8601 +08:00 |
| `updated_at` | datetime |  |

## ai_messages

`非店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer |  |
| `conversation_id` | integer |  |
| `team_id` | integer | null = 全局归并会话 |
| `user_id` | integer | 发言用户 user_id |
| `role` | string | 枚举：`ai_message_role` |
| `content` | string |  |
| `entities` | object[] | array? |
| `created_at` | datetime |  |

## approval_flow_versions

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 自增主键 |
| `flow_id` | integer | 关联 approval_flows.id（外键） |
| `team_id` | integer | 冗余快照（便于 team_scoped 查询 + 全局模板回滚） |
| `business_type` | string | 冗余快照（便于按业务类型过滤历史版本） |
| `name` | string | 流程名快照（版本锁定后流程可能改名） |
| `version` | integer | 被快照的版本号（= approval_flows.version 变更前的值） |
| `definition` | string | 被快照的 FlowDefinition JSON（版本锁定时内容的完整拷贝） |
| `created_by` | integer | 触发本次版本快照的操作人 members.id（席位主键） |
| `created_at` | datetime | 快照创建时间 |

## approval_flows

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 自增主键 |
| `team_id` | integer | null = 全局模板（跨店回退）；非空 = 店级自定义覆盖 |
| `business_type` | string | leave / expense / stock / swap — 该模板服务的业务类型 |
| `name` | string | 流程名称（展示用，≤128） |
| `version` | integer | 版本号（每次 update bump + 写 approval_flow_versions 快照） |
| `is_active` | boolean | 是否当前生效。唯一索引 uk_active_per_team 键含本列，故同 (business_type, team_id) 至多 1 行 active 且至多 1 行 inactive；回退只把本行置 false 保留，再自定义必须复活该行而非插第二条（插第二条则下一次回退撞键 500） |
| `definition` | string | FlowDefinition JSON 快照：{ nodes: [...], policies: {...}, rules: {...} } |
| `created_by` | integer | 创建人 members.id（席位主键） |
| `updated_by` | integer | 最近修改人 members.id（席位主键） |
| `created_at` | datetime |  |
| `updated_at` | datetime |  |

## approval_tasks

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 自增主键 |
| `team_id` | integer |  |
| `business_type` | string | leave / expense / stock / swap — 审批业务类型 |
| `business_id` | integer | 业务表主键（如 leaves.id / expenses.id） |
| `node_seq` | integer | 审批链序号（1=第一级） |
| `node_key` | string | 节点键（n1 店长 / n2 区域主管 / n3 总部审核 等） |
| `node_name` | string | 节点展示名 |
| `approver_id` | integer | 该节点当前审批人 members.id（席位主键；创建时按策略解析；pending 态 null） |
| `status` | string | pending / approved / rejected / transferred |
| `comment` | string | 审批意见 |
| `review_at` | datetime | 审批动作时间（通过/驳回/转交时置值） |
| `transferred_to` | integer | 转交给他人时的目标 members.id（席位主键） |
| `kind` | string | 任务种类（approval / withdraw / reopen / cc 等），不传时取 approval（值域内唯一默认值） |
| `reminded_at` | datetime | 最近一次催办时间（1h 限流判据） |
| `remind_count` | integer | 累计催办次数 |
| `created_at` | datetime |  |
| `updated_at` | datetime |  |

## audit_logs

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `team_id` | integer |  |
| `user_id` | integer |  |
| `on_behalf_of` | integer | 模拟登录态的真实发起人 id（非模拟态为 null；审计追溯「谁以谁的名义操作」B5） |
| `action` | string | item.create/item.update/review.approve/… |
| `target_type` | string |  |
| `target_id` | integer |  |
| `before` | object |  |
| `after` | object |  |
| `created_at` | datetime |  |

## backup_logs

`非店铺作用域` · `不入盘点白名单（临时/系统态）`

| 字段 | 类型 | 口径 |
|---|---|---|
| `type` | string | 枚举：`backup_type` |
| `file` | string | 备份文件路径 |
| `size` | bigint | 备份文件大小（字节；默认 0） |
| `doc_count` | integer | 备份文件总数（默认 0；L2 单文件备份） |
| `checksum` | string | MD5（失败/跳过时可空） |
| `status` | string | 枚举：`backup_status` |
| `file_id` | string? | L2 单文件备份的 fileID（云存储）；L2-files 用 file_ids |
| `file_ids` | array | L2-files 备份保存的文件 ID 列表（旧 cron retain 清理过期文件用） |
| `error` | string? | 备份失败原因（status=failed/missing 时） |
| `count` | integer? | 成功备份文件数（默认 0） |
| `total` | integer? | 应备份总数（默认 0） |
| `missing` | integer? | 缺失/失败文件数（默认 0） |
| `created_at` | datetime | 创建时间 |

## comments

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | genId('tc') |
| `team_id` | integer |  |
| `module_type` | string? | 多态关联类型（task/leave/expense/swap；唯一口径） · 枚举：`module_type` |
| `module_id` | integer? | 多态关联目标 id（与 module_type 配对） |
| `user_id` | integer |  |
| `content` | string? | ≤500（与 images 至少一项非空，服务端强制；varchar(255) 装不下，用 TEXT） |
| `images` | array | 评论图片（/uploads/... 相对路径数组，≤6） |
| `reply_to` | string | string? |
| `created_at` | datetime |  |

## error_log

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `team_id` | integer |  |
| `openid` | string |  |
| `action` | string |  |
| `req_id` | integer |  |
| `message` | string | 错误摘要（ClientController MAX_MESSAGE=500，服务端 5xx 报文亦入库，longtext 避免溢出） |
| `stack` | string | 调用栈（ClientController MAX_STACK=2000，真实 MP 调用栈常 >255 字符，longtext 避免溢出） |
| `created_at` | datetime |  |
| `source` | string | 枚举：`error_log_source` |
| `client_source` | string |  |
| `kind` | string | 枚举：`error_log_kind` |
| `client_type` | string |  |
| `page` | string |  |
| `user_id` | integer |  |

## form_mounts

`非店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 自增主键 |
| `slot` | string | 挂载点（业务模块注册，值域见枚举 form_mount_slot） · 枚举：`form_mount_slot` |
| `ref_type` | string | 挂载目标类型（global / approval_form / approval_flow / team / task_template；层级优先单源见 FormMountService.MOUNT_TIER_ORDER） · 枚举：`form_mount_ref_type` |
| `ref_id` | integer | 挂载目标主键（global / approval_form 时 null；team→teams.id；task_template→task_templates.id；approval_flow→approval_flows.id） |
| `ordinal` | integer | 一槽多表单的展示/校验顺序（升序；默认 0） |
| `schema_id` | integer | 挂载的 form_schemas.id |
| `version` | integer | 钉死的版本号（发布新版不自动跟随，须手动改选） |
| `enabled` | boolean | 是否启用（false = 该挂载视同未挂载） |
| `created_by` | integer | 创建人 members.id（席位主键） |
| `updated_by` | integer | 最近修改人 members.id（席位主键） |
| `created_at` | datetime |  |
| `updated_at` | datetime |  |

## form_schema_versions

`非店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 自增主键 |
| `schema_id` | integer | 归属 form_schemas.id |
| `version` | integer | 版本号（= 发布时的 form_schemas.current_version） |
| `name` | string | 表单名快照（表单改名不影响历史版本展示） |
| `form_rules` | string | 本次发布的 form_rules 完整快照 JSON |
| `created_by` | integer | 触发本次发布的操作人 members.id（席位主键） |
| `created_at` | datetime | 发布时间 |

## form_schemas

`非店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 自增主键 |
| `name` | string | 表单名（≤60 字，挂载器下拉展示用） |
| `description` | string | 表单用途说明（≤300） |
| `form_rules` | string | 草稿工作副本 JSON 数组（form-create rule 子集）：[{field, type, title, required, props...}] |
| `status` | string | 表单状态（draft / published / disabled；仅 published 可被挂载） · 枚举：`form_schema_status` |
| `current_version` | integer | 已发布的最大版本号（0 = 从未发布；每次发布 +1 并写 form_schema_versions 快照） |
| `created_by` | integer | 创建人 members.id（席位主键） |
| `updated_by` | integer | 最近修改人 members.id（席位主键） |
| `created_at` | datetime |  |
| `updated_at` | datetime |  |
| `deleted_at` | datetime? | 软删时间（空 = 未删；与全仓 teams/items/task_lists 口径一致） |

## form_submissions

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 自增主键 |
| `team_id` | integer | 归属店铺（team-scope 隔离，唯一租户） |
| `slot` | string | 挂载点（同 form_mounts.slot） · 枚举：`form_mount_slot` |
| `ref_type` | string | 归属业务实体类型（多态，不加物理 FK） · 枚举：`form_ref_type` |
| `ref_id` | integer | 归属业务实体主键（多态） |
| `schema_id` | integer | 引用 form_schemas.id |
| `schema_version` | integer | 钉死的版本号（提交时按 form_mounts.version 快照，保证历史可重现） |
| `content` | string | 填写数据 JSON（field→value 映射）；image 字段存路径数组 |
| `ai_result` | string | AI 核验结果 JSON：{by_field: {<field>: {score, passed, issues[], summary, fallback}}, passed, summary, fallback}（字段级） |
| `ai_status` | string | 表单级 AI 聚合状态（任一字段 fallback→skipped；否则任一未通过→rejected；全过→passed） · 枚举：`form_ai_status` |
| `submitted_by` | integer | 提交人 members.id（席位主键） |
| `submitted_at` | datetime | 提交时间 |
| `task_instance_id` | integer | 派生任务回链（交接班 handover_content → 次日会签 task_instances.id；其余 slot 恒 null） |
| `created_at` | datetime |  |
| `updated_at` | datetime |  |

## global_config

`非店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | string，固定键 |
| `value` | object | any |
| `updated_by` | integer? |  |
| `updated_at` | datetime |  |
| `key` | string | 业务键（唯一索引） |

## impersonation_sessions

`店铺作用域` · `不入盘点白名单（临时/系统态）`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | =token（genId('imp')） |
| `team_id` | integer |  |
| `created_at` | datetime |  |
| `expires_at` | datetime | 12h |
| `token` | string | 会话令牌（唯一索引） |
| `impersonator_id` | integer |  |
| `user_id` | integer |  |
| `revoked` | boolean | 软删标记 |

## invitations

`店铺作用域` · `不入盘点白名单（临时/系统态）`

| 字段 | 类型 | 口径 |
|---|---|---|
| `team_id` | integer | 目标租户 |
| `code` | string | 邀请口令（入伙前的一次性凭据） |
| `role_id` | integer | 入伙后授予的角色（指向 roles.id） |
| `nickname_hint` | string | 邀请时填的提示名（被邀请人尚未设置昵称时的占位） |
| `status` | string | 邀请状态（pending/accepted/expired/revoked） · 枚举：`invitation_status` |
| `invited_by` | integer | 邀请人（members.id） |
| `expires_at` | datetime | 过期时间 |
| `accepted_member_id` | integer | 接受后落成的成员行（members.id）；发放与接受必须同租户，服务层断言 |
| `accepted_at` | datetime | 接受时间 |
| `created_at` | datetime | 创建时间 |

## members

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 自增主键；业务表的人员外键一律引用本列（一行＝一个微信在一个租户里的身份） |
| `team_id` | integer | 所属租户（作用域即本行，不再另存一张角色作用域表） |
| `openid` | string | 微信 openid；唯一键是 (openid, team_id)，同一微信在两个租户是两行 |
| `role_id` | integer | 本租户内的角色（指向 roles.id，权限模板单源） |
| `status` | string | 成员状态（active/pending/left/removed） · 枚举：`member_status` |
| `nickname` | string | 本人设置的昵称（提示名，未绑微信时也可有） |
| `display_name` | string | 展示名（微信昵称回落由服务端出网时决定） |
| `avatar_url` | string | 头像地址 |
| `phone` | string | 手机号（本租户内独立，不跨租户合并） |
| `theme` | string | 主题（同一微信在两个租户各记各的，互不影响；判据 auth.js DEFAULT_THEME / THEME_WHITELIST） |
| `feishu_open_id` | string | 飞书自建应用 open_id（ou_xxx），用于应用消息定向发送；群 webhook 作为回落 |
| `perf_review_enabled` | boolean | 是否参与业绩考核（人级，租户内一档）：false＝本人不计入考核口径，业绩卡仍照常显示其当日业绩 |
| `bind_code` | string | 绑定码（未绑微信的占位身份行绑定真实微信用，6 位数字，用后置 NULL） |
| `bind_expire_at` | datetime | 绑定码过期时间 |
| `invited_by` | integer | 邀请人（members.id） |
| `invited_at` | datetime | 邀请时间 |
| `joined_at` | datetime | 入伙时间 |
| `left_at` | datetime | 本人离职时间（status=left 时写入） |
| `removed_at` | datetime | 移除时间 |
| `created_at` | datetime | 创建时间 |
| `last_login_at` | datetime | 本租户身份最近一次登录时间 |
| `updated_at` | datetime | 更新时间 |

## notification_point_configs

`非店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 自增主键 |
| `notify_type` | string | 通知点 key（取值单源＝data.enums.yaml 的 notification_type 枚举） · 枚举：`notification_type` |
| `enabled` | bool | 是否启用（false = 触发点直接跳过，不落库不外发） |
| `external` | bool | 是否外发（false = 仅站内通知中心，channels 收敛为空） |
| `cc_user_ids` | object | 外发抄送人 members.id 数组（席位主键；JSON；每次触发给每人一份完整副本，站内 + 按 external 外发；应用层 guard 不建物理 FK） |
| `wechat_rate_limit_seconds` | integer | 微信通道限流窗口秒数（维度=收件人×通知点；0=不限流；只作用微信通道，飞书不参与限流） |
| `created_at` | datetime |  |
| `updated_at` | datetime |  |

## notifications

`非店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `user_id` | integer | 收件人 members.id（席位主键；应用层 guard，不建物理 FK——参照 audit_logs 历史快照先例） |
| `actor_user_id` | integer | 通知来源人 members.id（席位主键；审批人/催办人/单据发起人/积分操作人——「这条通知因谁而产生」；应用层 guard，不建物理 FK；展示层批量独立 query 补头像）；NULL=系统触发（cron 定时任务/系统自动账变） |
| `team_id` | integer | 归属店 teams.id（路由锚点；team_scoped=false 仅语义不参与可见性过滤） |
| `notify_type` | string | 事件 key（取值域见 canon 枚举 notification_type；取值 desc 即小程序展示标签） · 枚举：`notification_type` |
| `title` | string | 通知标题（≤100） |
| `content` | string | 通知内容文本（≤500） |
| `page` | string | 路由（如 pages/approval/detail?kind=leave&id=1&team_id=2；前端 navTo 直用，须落在 miniprogram/app.json 已注册路由内） |
| `data_json` | object | 外发卡片结构化 payload（{key:{value}}，对齐 notify.ts KEY_LABELS；仅站内/未外发可为 null） |
| `channels` | object | 目标外发通道数组（如 ["feishu","wechat"]；「能发全发」：可用通道全发，无优先级）；空=仅站内 |
| `sent_channels` | object | 已成功外发的通道数组（如 ["feishu"]）——重试时跳过，只补发未发/失败通道。重试只补未发/失败通道，不重发已成功通道 |
| `dispatch_status` | string | 外发队列聚合状态（全目标通道终态后置终态） · 枚举：`dispatch_status` |
| `retry_count` | integer | 外发重试计数（聚合） |
| `last_error` | string | 最近一次外发错误（脱敏后落，禁用 URL/密钥） |
| `sent_at` | datetime | 外发完成时间（全部通道成功时） |
| `read_at` | datetime | 已读时间（null=未读） |
| `created_at` | datetime |  |
| `updated_at` | datetime |  |

## notify_channels

`非店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 自增主键 |
| `user_id` | integer | 关联 members.id（席位主键；物理 FK → members(id)） |
| `channel_type` | string | 通道类型（feishu/wechat/email，当前只实现 feishu） · 枚举：`channel_type` |
| `webhook_url` | string | Webhook URL（展示脱敏；发送网关完整读取） |
| `is_primary` | bool | 用户的主通道（发送网关首选） |
| `scope` | string | 通知范围过滤（null=all） |
| `status` | string | 启停状态（active=发送；disabled=跳过） · 枚举：`notify_channel_status` |
| `last_sent_at` | datetime | 最近发送成功时刻（心跳；通道存活检测） |
| `created_at` | datetime |  |
| `updated_at` | datetime |  |

## platform_admins

`非店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `openid` | string | 平台账号的微信 openid（唯一；平台账号不隶属任何租户） |
| `role_id` | integer | 平台角色（指向 roles.id，scope=platform） |
| `nickname` | string | 昵称 |
| `display_name` | string | 展示名 |
| `avatar_url` | string | 头像地址 |
| `status` | string | 账号状态 · 枚举：`user_status` |
| `created_at` | datetime | 创建时间 |
| `last_login_at` | datetime | 平台后台最近一次登录时间 |
| `updated_at` | datetime | 更新时间 |

## roles

`非店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 预置固定角色 ID（自定义角色用 genId('role')） · 枚举：`role_builtin` |
| `name` | string | 角色名，≤20 字，全局唯一 |
| `permissions` | string[] | 权限点清单（取值 = canon.d/data.rbac.yaml 的 all_perms；单一事实源，不在此枚举，避免双源漂移） |
| `scope` | string | 准入分层（platform=平台后台／tenant=租户后台／c=C 端一律拒登后台） · 枚举：`role_scope` |
| `builtin` | bool | 预置标记（老板/店长/店员）；builtin 可改名改权限不可删（默认 true） |
| `desc` | string? | 说明 |
| `created_by` | integer | 审计 |
| `created_at` | datetime | 审计 |
| `updated_at` | datetime | 审计 |
| `version` | integer | 乐观锁版本号（初始 1；每次 update +1；update 必须携带传入 version 校验，不一致返回 409） |

## serial_counters

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | genId 或 `${team_id}:${YYYYMMDD}`（幂等键） |
| `team_id` | integer |  |
| `day` | string | YYYYMMDD（当天序号前缀） |
| `seq` | integer | 当天已用序号（原子 inc 递增） |
| `updated_at` | datetime |  |

## task_instances

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | genId('ti') |
| `team_id` | integer | 归属店 |
| `template_id` | integer | 来源模板；手动任务（origin='manual'）无模板 = NULL（无模板为 NULL；见迁移 130） |
| `business_type` | string | 关联业务类型（交接链路写 handover；既有任务为 null） |
| `business_id` | integer | 关联业务表主键（handover → form_submissions.id） |
| `name` | string | 模板快照 |
| `rule_text` | string | 模板快照 |
| `threshold` | integer | 模板快照 |
| `description` | string | 描述（≤500） |
| `assignee_id` | integer | 责任人 user_id（M7 前字段，兼容保留） |
| `assignee_ids` | string[] | 责任人列表（M7 权威字段；与 assignee_id 并存，cron task_gen 生成 `[assignee]`） |
| `available_at` | datetime | 最早可完成时间 ISO +08:00（由模板 available_time + 日期算出；punch 类由当日排班算出；null = 不限） |
| `allow_early` | bool | 是否允许在 available_at 之前完成（null=跟随模板 task_templates.allow_early；§2 需求 4C） |
| `early_completed` | bool | 本次完成是否为提前完成（now < available_at 且放行） |
| `early_reason` | string | 提前完成原因（提前完成时必填；考勤申诉凭证） |
| `completion_nature` | string | 完成性质（completeInstance 在完成时刻一次性判定写入；null=未完成） · 枚举：`task_completion_nature` |
| `due_at` | datetime | 到期时间 ISO +08:00 |
| `status` | string | 任务实例状态（状态机） · 枚举：`task_instance_status` |
| `closed_at` | datetime | 关闭时间（管理端 task.batchClose 写入；非空即已关闭） |
| `closed_by` | integer | 关闭操作人 members.id（席位主键；历史快照，no_db_fk——参照本表 assignee_id 先例） |
| `reject_count` | integer | 驳回次数 / 是否已提醒 |
| `notified` | bool | 是否已发提醒（默认 false） |
| `completed_at` | datetime | 完成时间 / 会签已签署人（M7） |
| `completed_by` | string[] | 完成时间 / 会签已签署人（M7） |
| `task_list_id` | integer? | 关联清单 / 父任务（M7） |
| `parent_id` | integer? | 关联清单 / 父任务（M7） |
| `mode` | integer | 会签/或签模式（1=会签，2=或签；默认 2） · 枚举：`task_instance_mode` |
| `priority` | string | 优先级（P0-P3） · 枚举：`priority_level` |
| `origin` | string | 实例来源（template=自动生成 / manual=手动创建；默认 template） · 枚举：`task_instance_origin` |
| `target` | string | 分配目标快照（继承模板；负责人在创建那一刻固化进 assignee_ids，运行时不再动态解析排班——store＝当天值班人共签一条，duty＝当天值班人每人一条） |
| `role_id` | integer? | 角色快照（继承模板；target=role 时为被授予该角色者） |
| `checkpoint_photos` | array | 多点位提交照片 `[{key, file_id}]` |
| `client_token` | string? | 幂等键（M7） |
| `photo_file_id` | integer | 提交照片 / AI 结果快照（ai_result.checkpoint_results 存各点位判定） |
| `image_url` | string | 提交照片 / AI 结果快照（ai_result.checkpoint_results 存各点位判定） |
| `ai_result` | object | 提交照片 / AI 结果快照（ai_result.checkpoint_results 存各点位判定） |
| `verify_history` | array | 核验历史 [{at,status,summary,manual?,note?,score?,issues?,checkpoint_results?,all_passed?,fallback?}]（ 新增：每次核验/驳回追加一条，详情页「核验历史」块展示；上限 50 条） |
| `escalated_at` | datetime? | 升级时间 / 备注 |
| `note` | string? | 升级时间 / 备注 |
| `creator_id` | integer | 创建人（M7；manual 为提交人） |
| `deleted_at` | datetime? | 软删（M7） |
| `created_at` | datetime | 审计 |
| `updated_at` | datetime | 审计 |

## task_lists

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | genId('tl') |
| `team_id` | integer | 归属店铺（可空）：全局清单（scope=global）team_id 为空，对所有店可见可挑（照 task_templates 先例；team_scoped 仍为 true，全局语义只在服务层解） |
| `scope` | string | 清单作用域 · 枚举：`task_list_scope` |
| `name` | string | ≤30 必填 |
| `icon` | string |  |
| `members` | object[] | []`（{user_id, role: owner/editor/viewer}，创建人强制 owner） |
| `custom_fields` | object[] | []`（{key, type: single_select/multi_select/member/datetime/number/text, options?}） |
| `created_by` | integer |  |
| `created_at` | datetime |  |
| `updated_at` | datetime |  |
| `deleted_at` | datetime | 软删 |

## task_templates

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | genId('tt') |
| `team_id` | integer | 归属店铺（唯一租户）（可空）：系统模板（is_system=true, scope=global）team_id 为空，对所有店生效（canon task_template_scope 本就声明「team_id 空」） |
| `code` | string | 系统模板定位键（普通模板为 null，禁硬编码 id 引用）。当前无系统模板行占位，列保留待新系统模板挂入。 |
| `is_system` | bool | 系统模板标记（防删防改名：deleteTemplate/updateTemplate 拦截） |
| `allow_early` | bool | 模板默认是否允许在 available_at 之前完成（需求 4C） |
| `name` | string | 模板名，≤60 字 |
| `type` | string | 模板类型 · 枚举：`task_template_type` |
| `cycle_type` | string | 循环类型（weekly 存 1-7，monthly 存 1-31） · 枚举：`task_template_cycle_type` |
| `cycle_days` | number[] | 循环单位（与 cycle_type 同源：daily/weekly/monthly） · 枚举：`task_template_cycle_type` |
| `due_time` | string | 到期时间 HH:mm（默认 18:00） |
| `assignee_ids` | string[] | 固定责任人 user_id 列表（`target=fixed` 时） |
| `target` | string | 分配目标（默认 fixed） · 枚举：`task_template_target` |
| `role_id` | integer? | `target=role` 时关联 roles.id（roles 表主键） |
| `scope` | string | 模板作用域 · 枚举：`task_template_scope` |
| `available_time` | string | 模板缺省最早可完成时刻 HH:mm（null = 不限；生成实例时换算为 available_at datetime） |
| `deadline_hours` | integer | 超时小时数（默认 4） |
| `advance_days` | integer | 实例提前创建天数：template.advance_days=N 时，task_gen 当天 00:10 会逐日匹配 today~today+N 生成实例，due_at 按目标日期计算而非生成日期（例：weekly 周一 + advance_days=3 → 实例在上周五生成 due_at=周一 18:00） |
| `remark` | string | 备注（≤300） |
| `enabled` | bool | 启用（默认 true） |
| `task_list_id` | integer? | 关联清单 ID（M7 新增） |
| `mode` | integer | 1=会签（全员签署）/ 2=或签（任一完成）（M7 新增，默认 2） · 枚举：`task_instance_mode` |
| `priority` | string | 优先级（P0-P3，默认 P2） · 枚举：`priority_level` |
| `origin` | string | 枚举：`task_template_origin` |
| `created_by` | integer? | 审计 |
| `created_at` | datetime | 审计 |
| `updated_at` | datetime | 审计 |
| `description` | string | 模板描述 |

## teams

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 如 `st_xxx` |
| `name` | string | 店铺名称 |
| `address` | string | 地址 / 描述 |
| `description` | string | 地址 / 描述 |
| `logo_url` | string | 云存储 logo 路径 |
| `status` | string | 店铺生命周期（状态机） · 枚举：`team_status` |
| `pre_delete_status` | string | 软删前的店铺状态（destroy 时快照，restore 时回原态；A-可空） · 枚举：`team_status` |
| `plan` | string | 租户套餐位（计费与配额入口，配额数值不落在本列） · 枚举：`tenant_plan` |
| `settings.perf_review_enabled` | boolean | 业绩考核总开关（店级）：true＝本店业绩卡画考核刻度线； false＝不画刻度线（下面两键仍照存，关掉即不生效）。本开关只作用于业绩卡刻度口径 |
| `settings.perf_review_min` | decimal(12,2) | 日业绩最低标准（元，店级）：单人当日业绩低于此值即不达标。 0＝不考核最低（业绩卡不画最低刻度线）。本键只作用于业绩卡刻度口径 |
| `settings.perf_review_reward` | decimal(12,2) | 日业绩奖励标准（元，店级）：单人当日业绩大于等于此值即达标。 0＝不考核奖励（业绩卡不画奖励刻度线）。两键都 >0 时禁止倒置（奖励 < 最低即同一人同日既罚又奖）， 写入口 `team.update` 拒收并报「奖励标准不得低于最低标准」。本键只作用于业绩卡刻度口径 |
| `deleted_at` | datetime | 软删时间（可空） |
| `remind_log` | object | 临期提醒去重记录（如 {expiry: ''}，cron 当日去重用，M1 实现补充） |
| `version` | integer | 乐观锁 |
| `created_by` | integer | 审计字段 |
| `created_at` | datetime | 审计字段 |
| `updated_at` | datetime | 审计字段 |
| `sort_order` | integer | 店铺显示排序（后台拖拽设置，全局生效；缺省 999 排尾；team.list 返回前按此升序） |

## tenant_configs

`店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 租户配置覆盖行 ID |
| `team_id` | integer | 租户 ID（teams.id） |
| `config_key` | string | 配置 key（须在 canon.d/config.yaml 注册且 scope=tenant） |
| `value` | object | 租户覆盖值（同 global_config.value 形态，按 canon type 解析） |
| `updated_by` | integer | 最后修改者（members.id；平台代改时可为平台账号 ID） |
| `updated_at` | datetime | 最后修改时间 |

## user_prefs

`非店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 用户业务主键（u_xxx） |
| `openid` | string | 用户 openid（唯一登录标识） |
| `prefs` | object | 偏好对象（白名单字段：theme/baseColor/mode/font/fontHeading/radius/menuColor/menuAccent） |
| `updated_at` | datetime | 最后保存时间（ms 时间戳字符串） |
| `user_id` | integer | 关联 members.id（席位主键；INTEGER 化后替代 openid 隔离） |

## users

`非店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 自增主键 |
| `nickname` | string |  |
| `avatar_url` | string |  |
| `phone` | string | 可选 |
| `status` | string | `active` \| `disabled` · 枚举：`user_status` |
| `role_id` | integer | 恒为 C 端内置档 `role_builtin_end_user`（roles.scope=c）。保留本列＝角色单源在 roles 一表，不把 C 端权限散进代码枚举；本档一律拒绝后台登录 |
| `created_at` | datetime |  |
| `last_login_at` | datetime |  |
| `updated_at` | datetime |  |
| `openid` | string | 微信 openid（C 端登录凭据，全局唯一）；非标准形态（空串 / 假值）即为未绑微信的占位用户，可生成绑定码；判据单一事实源 server/app/services/openid.ts |
| `display_name` | string | 展示名 |

## wx_employee_subscriptions

`非店铺作用域` · `入盘点白名单`

| 字段 | 类型 | 口径 |
|---|---|---|
| `id` | integer | 自增主键 |
| `user_id` | integer | 订阅归属人 members.id（席位主键；**不是 openid**：openid 是可定位自然人的凭据类标识，禁当业务外键到处传，真值要跟人走） |
| `template_key` | string | 用工关系模板的 canon 键（approval_progress / schedule_remind），SSOT = data.wx_employee_templates.yaml |
| `subscribed` | bool | 订阅真值位（唯一读取方 = wechatAuthInfo 的 pending_tpl_ids 与授权条显隐判据） |
| `last_errcode` | integer | 最后一次权威证据的微信 errcode（0=已订已实测；50001/40256=未订；线上差分实验坐实发送侧逐条校验订阅） |
| `last_reason` | string | 终态原因文本（errcode=… errmsg=…），排查用；openid 等凭据类标识禁落入本列 |
| `source` | string | 真值来源（send=服务端真发结果 / subscribe_report=客户端订阅成功回调上报本次发起集合） |
| `created_at` | datetime |  |
| `updated_at` | datetime |  |

## 枚举与状态机（机器生成 · 禁止手改）

> 枚举 / 状态机的唯一事实源收归 `canon.yaml` 的 `data.enums`；字段经 `enum:` 引用，
> 禁止在字段 `desc` 内联枚举清单（G-2 反回归闸门）。改枚举 → 改 `canon.yaml` 的 `data.enums`。

共 **34** 个枚举 / 状态机。

### admin_login_qr_status

登录二维码状态

| 值 | 说明 |
|---|---|
| `pending` |  |
| `confirmed` |  |
| `rejected` |  |
| `expired` |  |

### ai_message_role

AI 消息角色

| 值 | 说明 |
|---|---|
| `user` |  |
| `assistant` |  |

### backup_status

备份执行结果（memory=导入前快照内存暂存；missing/expected_missing=cron 集合缺失/预期缺失）

| 值 | 说明 |
|---|---|
| `success` | 成功 |
| `failed` | 失败 |
| `memory` | 内存暂存 |
| `missing` | 缺失 |
| `expected_missing` | 预期缺失 |

### backup_type

备份类型（对齐实际值域：L2 每日自动 / L2-files 图片备份 / L3 手动导出 / L3-pre 导入前快照；L1、manual 无消费方）

| 值 | 说明 |
|---|---|
| `L2` | 每日自动 |
| `L2-files` | 图片备份 |
| `L3` | 手动导出 |
| `L3-pre` | 导入前快照 |

### channel_type

通知通道类型

| 值 | 说明 |
|---|---|
| `feishu` | 飞书自定义机器人 Webhook |
| `wechat` | 微信订阅消息（预留） |
| `email` | 邮件（预留） |

### dispatch_status

通知外发队列聚合状态

| 值 | 说明 |
|---|---|
| `pending` | 待外发（cron 消费中） |
| `sending` | 已被某一轮认领、正在外发 |
| `sent` | 全部目标通道已发送成功 |
| `failed` | 重试超限外发失败（需人工介入） |
| `skipped` | 无通道可发（仅站内保留） |

状态机：
- `pending` → `sending`
- `sending` → `sent`、`failed`、`skipped`、`pending`
- `sent` → `sent`
- `failed` → `pending`
- `skipped` → `skipped`


### error_log_kind

错误日志类型。desc 即后台筛选下拉与表格「类型」列的中文源（admin-web ErrorLogView 直接取本枚举）。server 腿只写 exception（error-log-record.ts），client 腿只写 js（ClientController.ts），defense/warn 为越权冲突与告警通道取值

| 值 | 说明 |
|---|---|
| `exception` | 未预期异常 |
| `defense` | 越权/冲突 |
| `js` | 前端 JS |
| `warn` | 告警 |

### error_log_source

错误日志来源。读写两侧一律引用本枚举（写侧 error-log-record.ts / ClientController.ts，读侧 admin-config.ts 与 admin-web ErrorLogView 下拉），禁在代码内联手抄词表。本条为唯一权威源；`enum:` 只是取值域引用，不生成 DDL、不动数据

| 值 | 说明 |
|---|---|
| `server` | 后端 |
| `client` | 前端 |

### form_ai_status

form_submissions.ai_status：表单级 AI 核验聚合状态

| 值 | 说明 |
|---|---|
| `pending` | 未核验（表单无 aiCheck 字段，或尚未执行） |
| `passed` | 全部 AI 字段通过 |
| `rejected` | 任一字段 AI 未通过 |
| `skipped` | 任一字段 AI fallback（转人工核验） |

### form_mount_ref_type

form_mounts.ref_type：挂载目标类型（替代原 team_id 单一维度）。层级优先单源见 FormMountService.MOUNT_TIER_ORDER

| 值 | 说明 |
|---|---|
| `global` | 全局默认挂载（ref_id 为 null；层级最低，无店级或模板级覆盖时生效） |
| `store` | 店级覆盖（ref_id → teams.id；优先级高于全局与审批全局） |
| `task_template` | 任务模板级挂载（ref_id → task_templates.id；优先级最高） |
| `approval_flow` | 审批流程级挂载（ref_id → approval_flows.id；审批单专用 slot） |
| `approval_form` | 审批单全局默认表单挂载（ref_id 为 null；审批 slot 全局表单的兼容形态，读写两侧均直接匹配；现行数据面经迁移 153 以 approval_flow+反查播种，见 FormMountService.approvalFlowRefBySlot） |

### form_mount_slot

表单挂载点（由业务模块注册，form_mounts.slot；表单引擎本身不感知业务，只认 slot）

| 值 | 说明 |
|---|---|
| `task_complete` | 任务完成表单（task_templates 级挂载；owner 完成任务时弹窗填写） |

### form_ref_type

form_submissions.ref_type：填写数据归属业务实体类型（多态，不加物理 FK）

| 值 | 说明 |
|---|---|
| `task_instance` | 任务实例（完成任务时提交的表单） |

### form_schema_status

表单模板状态（状态机；仅 published 可被业务加载）

| 值 | 说明 |
|---|---|
| `draft` | 草稿（可编辑，不参与业务） |
| `published` | 已发布（可被挂载器引用；同表单仅一个当前生效版本，历史版本快照不可变） |
| `disabled` | 已停用（历史数据仍按 schema_version 可查，但不再接受新提交） |

状态机：
- `draft` → `published`、`disabled`
- `published` → `disabled`
- `disabled` → `draft`

初始态：`draft`

### invitation_status

邀请口令生命周期

| 值 | 说明 |
|---|---|
| `pending` | 有效待用 |
| `accepted` | 已被接受（对应 members 行转 active） |
| `expired` | 过期 |
| `revoked` | 被撤回 |

### member_status

成员行生命周期（一行＝某微信在某租户的身份）

| 值 | 说明 |
|---|---|
| `active` | 在册 |
| `pending` | 待入伙（邀请已发、账号未绑） |
| `left` | 本人离开 |
| `removed` | 被移除 |

### module_type

多态关联目标类型（comments.module_type；唯一口径去 legacy 列收口）

| 值 | 说明 |
|---|---|
| `task` | 任务 |

### notification_type

系统内通知中心事件类型（对齐 notify.ts EVENT_HEADERS 事件 key）

| 值 | 说明 |
|---|---|
| `task_escalate` | 任务升级 |
| `task_remind` | 任务提醒 |
| `task_pending_verify` | 待核验提醒 |
| `approval_remind` | 审批催办 |
| `approval_pending` | 待审批提醒 |
| `comment_added` | 新评论 |
| `entity_progress` | 进度更新 |

### notify_channel_status

通知通道启停状态

| 值 | 说明 |
|---|---|
| `active` | 启用（发送网关查询此状态） |
| `disabled` | 已禁用（发送网关跳过，不报错） |

状态机：
- `active` → `disabled`
- `disabled` → `active`


### priority_level

优先级（P0-P3，task_instances.priority 与 task_templates.priority 同源）

| 值 | 说明 |
|---|---|
| `P0` |  |
| `P1` |  |
| `P2` |  |
| `P3` |  |

### role_builtin

预置固定角色 ID（自定义角色用 genId('role')）

| 值 | 说明 |
|---|---|
| `role_builtin_owner` | 老板 |
| `role_builtin_manager` | 店长 |
| `role_builtin_staff` | 店员 |

### role_scope

角色准入分层（判准入读本值，不读角色名）

| 值 | 说明 |
|---|---|
| `platform` | 平台层：可登 SaaS 管理后台，不隶属任何租户 |
| `tenant` | 租户层：可登租户后台，数据强制绑定 team_id |
| `c` | C 端：一律拒绝后台登录 |

### task_completion_nature

任务实例完成性质（完成时刻由 TaskService.completeInstance 判定写入；null=未完成）

| 值 | 说明 |
|---|---|
| `normal` | 正常完成 —— 完成时刻 ∈ [available_at, due_at] |
| `overdue` | 超时完成 —— 完成时刻 > due_at |
| `early` | 提前完成 —— 完成时刻 < available_at 且 allow_early 放行 |

### task_instance_mode

会签 / 或签模式

| 值 | 说明 |
|---|---|
| `1` | 会签（全部负责人签署才完成） |
| `2` | 或签（任一负责人完成即完成） |

### task_instance_origin

实例来源

| 值 | 说明 |
|---|---|
| `manual` | 手动创建 |
| `template` | 模板生成 |

### task_instance_status

任务实例状态（状态机）

| 值 | 说明 |
|---|---|
| `pending` | 待完成 |
| `submitted` | 待核验 |
| `verified` | 已完成 |
| `rejected` | 核验不通过 |
| `escalated` | 已升级 |
| `closed` | 已关闭 |

状态机：
- `pending` → `submitted`、`verified`、`closed`
- `submitted` → `verified`、`rejected`、`escalated`、`closed`

初始态：`pending`
终态：`verified`、`rejected`、`escalated`、`closed`

### task_list_scope

任务清单作用域（全局档）

| 值 | 说明 |
|---|---|
| `global` | 全局清单（team_id 空，对所有店可见可挑；建改删仅老板） |
| `store` | 单店 |

### task_template_cycle_type

循环类型

| 值 | 说明 |
|---|---|
| `daily` |  |
| `weekly` | 存 1-7（周一~周日） |
| `monthly` | 存 1-31 |

### task_template_origin

模板来源

| 值 | 说明 |
|---|---|
| `template` |  |

### task_template_scope

模板作用域

| 值 | 说明 |
|---|---|
| `global` | 全局模板（team_id 空，对所有店生效） |
| `store` | 单店 |

### task_template_target

分配目标

| 值 | 说明 |
|---|---|
| `role` | 角色 |
| `store` | 店铺级（当天排班） |
| `fixed` | 指定人（默认） |

### task_template_type

模板类型

| 值 | 说明 |
|---|---|
| `inspection` | 核验型 |
| `simple` | 简单 |

### team_status

店铺生命周期（状态机）

| 值 | 说明 |
|---|---|
| `active` | 营业中 |
| `inactive` | 停用 |
| `deleted` | 软删，30 天可恢复 |

状态机：
- `active` → `inactive`、`deleted`
- `inactive` → `active`、`deleted`

初始态：`active`
终态：`deleted`

### tenant_plan

SaaS 套餐位（计费与配额入口，配额数值不在本枚举）

| 值 | 说明 |
|---|---|
| `free` | 免费档 |
| `pro` | 专业档 |
| `trial` | 试用档 |

### user_status

用户账号生命周期（状态机）

| 值 | 说明 |
|---|---|
| `active` | 正常 |
| `disabled` | 已停用 |

状态机：
- `active` → `disabled`
- `disabled` → `active`

初始态：`active`

<!-- /GEN:BLOCK -->
