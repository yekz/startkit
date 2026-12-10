// transformers/wire.ts — wire 契约 DTO
// 仅供类型消费（dtos.d.ts ← gen_action_types.ts 正则提取 `export interface XxxDTO`），
// 不导出任何运行时 Transformer。描述的是**真实 HTTP 响应**（裸返模型全列 + 手拼派生字段），
// 双端（admin-web / miniprogram）按这些类型取字段；与各域「白名单理想视图」DTO 的区别：
//   理想视图 DTO（如 ItemDTO）= transformer 粒度的最小投影，不代表真实 wire；
//   wire DTO（如 TeamMemberRowDTO）= controller/service 实际返回的完整形态，契约唯一真相。
//
// 命名约定：真实返回裸模型全列 → `XxxRowDTO`；带聚合/派生 → `XxxSummaryDTO` / `XxxDetailDTO`。
// 字段一律照抄实际返回（含 version/deleted_at 等乐观锁或软删列，序列化层禁剔）。



// ── member 域（assembleMembers 手拼投影）──
// member.add → { member_id, member: TeamMembers model instance（全列）}
export interface TeamMemberRowDTO {
  id: number
  team_id: number
  user_id: number | null
  role: string
  status: string
  invite_code: string | null
  nickname_hint: string | null
  invited_by: number | null
  invited_at: string | null
  joined_at: string | null
  removed_at: string | null
  left_at: string | null
}

// member.list → assembleMembers 补齐 user 信息
export interface TeamMemberListRowDTO {
  id: number
  team_id: number
  user_id: number | null
  role: string
  status: string
  nickname: string
  display_name: string
  avatar_url: string
  avatar_temp_url: string
  phone: string | null
  has_wechat: boolean
  openid: string
  // member.list 的出网投影实现位 = `transformers/team-member.ts`（字段增删两处须同表）
  invite_code?: string
  invited_at: string | null
  joined_at: string | null
  removed_at: string | null
  /** 离职时间（include_left=true 时随 left 行出网） */
  left_at: string | null
  primary_team_id: number | null
  /** 是否参与业绩考核（人级一档，＝users.perf_review_enabled）：
   *  后台与小程序员工档案的开关读的就是它，缺键＝已关的人刷新后显示成已开（会撒谎的开关），故恒回。 */
  perf_review_enabled: boolean
}

export interface TeamMemberGroupDTO {
  team_id: number
  team_name: string
  members: TeamMemberListRowDTO[]
}

// ── 列表卡内混合时间线（三域共用）──
// kind 词表与关注扇出事件同名（start/events.ts 的 EntityProgressPayload.kind + comment:added）：
// 「列表卡上看到的」=「会被通知到的」，两套视图不分叉。条数上限由服务端按
// system.list_activity_count 裁剪后下发，客户端不感知 N；后台配 0 = 该字段整个不出网。
export interface ActivityFeedItemDTO {
  kind: 'followup' | 'status' | 'verify' | 'comment'
  /** 单行文案（服务端已按 60 字截断，前端直出） */
  text: string
  author_name: string
  /** 作者用户 id（列表时间线作者走带头像的 s-user；缺位＝null，端上退纯名/纯文） */
  author_id: number | null
  /** 东八区裸串 YYYY-MM-DD HH:mm:ss，与 created_at 同形态 */
  at: string
}


// ── audit 域（audit.list 行面 9 键；on_behalf_of 是模拟态 FK，两端零读点，见 transformers/audit-log.ts）──
export interface AuditLogRowDTO {
  id: number
  team_id: number | null
  user_id: number | null
  action: string
  target_type: string | null
  target_id: number | null
  before: string | null
  after: string | null
  created_at: string
}

// ── task 域（decorateInstance 返回，TaskInstanceDTO 全列 + overdue/completed 派生）──
export interface TaskInstanceWireDTO {
  id: number
  team_id: number
  template_id: number
  business_type: string | null
  business_id: number | null
  name: string
  rule_text: string | null
  threshold: number | null
  description: string | null
  assignee_id: number | null
  assignee_ids: number[]
  available_at: string | null
  allow_early: boolean | null
  early_completed: boolean
  early_reason: string | null
  completion_nature: string | null
  due_at: string | null
  status: string
  /** 关闭终态字段：非空 closed_at 即已关闭；closed_by 为快照值（不建物理 FK） */
  closed_at: string | null
  closed_by: number | null
  reject_count: number
  notified: boolean
  completed_at: string | null
  completed_by: number[]
  task_list_id: number | null
  parent_id: number | null
  mode: number
  priority: string
  origin: string
  target: string | null
  role_id: number | null
  checkpoint_photos: string[] | null
  photo_file_id: number | null
  image_url: string | null
  /** JSON 数组列：核验留痕（TaskService.pushVerifyHistory 整列读-改-写），出网恒数组 */
  verify_history: unknown[] | null
  escalated_at: string | null
  note: string | null
  creator_id: number | null
  deleted_at: string | null
  created_at: string
  updated_at: string
  /** decorateInstance 派生 */
  overdue: boolean
  completed: boolean
  /** enrichInstanceNames 派生（task.list / task.detail 出网；口径 display_name→nickname→String(id)） */
  _creator_name?: string
  _assignee_names?: string[]
  _completed_by_names?: string[]
  _closer_name?: string
  /** 列表卡内混合时间线（lib/ActivityFeed.attachTaskFeed 派生，旧→新）；仅 task.list 携带，detail 的 instance 不带 */
  activity_feed?: ActivityFeedItemDTO[]
}

// ── approval_flow 域（ApprovalFlows / ApprovalFlowVersions 显式白名单 serialize + parsedDefinition）──
// 本面不出网 `created_by`／`updated_by`／`created_at`／`updated_at`＝纯审计列（存 user id 而非展示名，展示需 join）。
// 双端零读方：唯一消费面 admin-web `pages/ApprovalFlowView.vue:334` 的本地 interface 只声明
// 8 键（不含这四列）；miniprogram 对该域零调用。写侧（create/update/rollback 的 INSERT／UPDATE 语句）照常落这些列。
export interface ApprovalFlowRowDTO {
  id: number
  team_id: number | null
  business_type: string
  name: string
  version: number
  is_active: boolean
  definition: string
  /** show/update/rollback 返回：withParsedDefinition 注入的解析后 definition */
  parsedDefinition?: unknown
}

/**
 * approval_flow.history 版本快照行（5 键）。
 * 剔除面（4 列）：`team_id`／`business_type`／`name`＝快照时对主表的冗余复制（回滚读的是
 * definition／version 本体，主表上下文由 flow_id 回查），`created_by`＝裸 FK 无展示同胞。
 * 该面无任何客户端消费点（两端 grep 仅 action-contract 类型引用），服务端
 * tests/approval_flows.spec.ts 只断言 id／version／definition。
 */
export interface ApprovalFlowVersionRowDTO {
  id: number
  flow_id: number
  version: number
  definition: string
  created_at: string | null
}

// ── form_schema / form_mount / form_submission / notify_channel 域（显式白名单 serialize）──
// 本族三枚投影不出网 `created_by`／`updated_by`／`deleted_at`＝内部审计列（存 user id 而非展示名，展示需 join；
// 软删列走全局 scope 后恒为 null），两端零读方。`created_at`／`updated_at` 保留（列表排序与展示在用）。
export interface FormSchemaRowDTO {
  id: number
  name: string
  description: string | null
  form_rules: string
  status: string
  current_version: number
  created_at: string | null
  updated_at: string | null
  /**
   * 有未发布草稿改动（「列表页明显提醒」）：草稿与最新发布快照 form_rules 判等，
   * 谓词单源 = FormSchemaService.collectUnpublishedSchemaIds（与 publish 防空转同口径）。
   * 仅 form_schema.list 通路批量注入真值；save/publish/disable/revertDraft 回显不传＝false
   * （前端各写操作后一律 invalidate 重拉列表，回显面零消费）。
   */
  has_unpublished_changes: boolean
}

export interface FormSchemaVersionRowDTO {
  id: number
  schema_id: number
  version: number
  name: string
  form_rules: string
  created_at: string | null
}

export interface FormMountRowDTO {
  id: number
  slot: string
  ref_type: string
  ref_id: number | null
  ordinal: number
  schema_id: number
  version: number
  enabled: boolean
  /** 挂载表单展示名（平铺单键）：list / resolveForRef 侧由 preload('formSchema') 带出取
   *  name；save 路径无 preload、关系缺失时为 null。formSchema 关系对象本身不出网。 */
  schema_name: string | null
  created_at: string | null
  updated_at: string | null
}

export interface FormSubmissionRowDTO {
  id: number
  team_id: number
  slot: string
  ref_type: string
  ref_id: number
  schema_id: number
  schema_version: number
  content: string
  ai_result: string | null
  ai_status: string | null
  submitted_by: number | null
  submitted_at: string | null
  created_at: string | null
  updated_at: string | null
  /**
   * 四枚展示平铺键（表单库「数据」tab，店主全局视图专用）：
   * 仅 `form_submission.list` 通路经 TransformCtx 批量注名（schemaNames/teamNames/userNames/refTitles）；
   * `listForRef`／`resolveForRef`（员工店域与小程序）不传 ctx＝恒 null，零消费零破坏。
   */
  schema_name: string | null
  team_name: string | null
  submitter_name: string | null
  ref_title: string | null
}

/**
 * notify_channel.{list,save,toggle} 行面（9 键，其中 user_display_name 为平铺派生键）。
 * 时间列 created_at／updated_at 不出网：NotifyChannelsView.vue 行内只绑
 * id／channel_type／is_primary／status／user_id／user_display_name／scope／webhook_url／last_sent_at，
 * save 响应被丢弃后 invalidate 重拉（:202-209），toggle 只读 status（:220）。
 */
export interface NotifyChannelRowDTO {
  id: number
  user_id: number
  channel_type: string
  webhook_url: string
  is_primary: boolean
  scope: string | null
  status: string
  /** 收件人展示名（平铺单键）：list 侧 preload('user') 后按 display_name→nickname→phone
   *  取首个非空；三者皆空或关系缺失为 null（兜底文案归渲染端）。user 关系对象不出网。 */
  user_display_name: string | null
  last_sent_at: string | null
}

// ── approval 域结果 DTO（wire 核实 ）──
// 来源：services/lib/ApprovalRemind.ts RemindResult / ApprovalTransfer.ts TransferResult、
//       approval-registry.generated.ts ApprovalKindConfig —— 均为服务层返回结构，非 *DTO 后缀，
//       extractDtos 正则只抓「export interface」，此处以 DTO 后缀别名收口供契约消费（结构照抄）。

/** approval.remind → ApprovalRemind.remindApproval() 返回（服务层 RemindResult） */
export interface ApprovalRemindResultDTO {
  reminded: boolean
  notified: number
  remind_count: number
  throttled: boolean
}

/** approval.transfer → ApprovalTransfer.transferApproval() 返回（服务层 TransferResult） */
export interface ApprovalTransferResultDTO {
  transferred: boolean
  /** 原审批任务 id（已置 transferred） */
  old_approval_id: number
  /** 新审批任务 id（转交对象 pending） */
  new_approval_id: number
  node_name: string
}

/** approval.registry → REGISTRY_PUBLIC 元素（approval-registry.generated.ts ApprovalKindConfig） */
export interface ApprovalCapabilityDTO {
  approve: boolean
  reject: boolean
  comment: boolean
  remind: boolean
  cancel: boolean
  withdraw: boolean
  resubmit: boolean
  transfer: boolean
  rollback: boolean
}

export interface ApprovalKindConfigDTO {
  kind: string
  label: string
  visible_in_center: boolean
  capabilities: ApprovalCapabilityDTO
}

// ── 通知中心（notification.list）──
// services/notification.ts NotifyListItem（select 六列 + created_at）
export interface NotifyListItemDTO {
  id: number
  notify_type: string
  title: string
  content: string
  page: string
  read_at: string | null
  created_at: string
}

// notify_point.save → NotificationPointConfigs 行面（6 键）：cc_user_ids 是 TEXT 列存 JSON 序列化串，
// 模型未声明 jsonArrayColumns → wire 上是字符串，消费端自行 parse。
// 时间列 created_at／updated_at 不出网：NotificationCenterView.vue 对 save 响应零消费
// （:425-431 await 后只 invalidate notify_point 前缀重拉），list 面另由
// NotifyPointController.ts::list 手拼（notify_type／label／enabled／external／cc_user_ids／
// wechat_rate_limit_seconds），本就不含时间列。
export interface NotificationPointConfigRowDTO {
  id: number
  notify_type: string
  enabled: boolean
  external: boolean
  cc_user_ids: string
  wechat_rate_limit_seconds: number
}

// ── 统一审批详情（approval.detail）──
// ApprovalCenterController.detail 手拼响应；header/任务行三 kind 同构，extra 按 kind 异构。
export interface ApprovalDetailHeaderDTO {
  title: string
  status: string
  applicantId: number | null
  applicantName: string
  createdAt: string | null
  fields: { label: string; value: string }[]
}

export interface ApprovalDetailTaskDTO {
  id: number
  node_seq: number
  node_name: string
  approver_id: number | null
  status: string
  comment: string | null
  review_at: string | null
  created_at: string | null
  updated_at: string | null
  approver_name: string
  kind: string | null
}

// timeline 条目：leave/expense 存量 JSON（pushTimeline 写入形态）+ resolveTimeline 追加
// user_name；swap 由 buildTimelineFromTasks 生成（无 node_id）。
export interface ApprovalTimelineEntryDTO {
  type: string
  user_id: number | null
  user_name: string
  at: string | null
  comment: string | null
  node_id?: string | number | null
}

/** leave 域 extra.balance：LeaveService.computeBalanceRows 行（全假别齐全，personal 无上限） */
export interface LeaveBalanceRowDTO {
  user_id: number
  leave_type: string
  type_name: string
  grant_amount: number | null
  used_amount: number
  remain: number | null
}

export interface ApprovalDetailLeaveExtraDTO {
  days: number
  startDate: string | null
  endDate: string | null
  reason: string | null
  balance: LeaveBalanceRowDTO[]
}

// expense 域 extra.lines/attachments：模型 TEXT 列 JSON.parse 结果（无运行时 schema 校验，诚实 unknown）
export interface ApprovalDetailExpenseExtraDTO {
  typeName: string
  reason: string | null
  lines: unknown
  totalAmount: number
  attachments: unknown
}

export interface ApprovalDetailSwapExtraDTO {
  swapDate: string | null
  fromUserName: string
  toUserName: string
  fromShiftName: string
  toShiftName: string
  note: string
}

export interface ApprovalDetailActionsDTO {
  canApprove: boolean
  canReject: boolean
  canRollback: boolean
  canCancel: boolean
  canRemind: boolean
  canWithdraw: boolean
  canResubmit: boolean
}

// ── 表单挂载（form_submission.resolveForRef）──
// FormSubmissionService.resolveMounts 元素：挂载行 + 版本快照 parseRules 结果。
// formRules 是保存时 validateRules 规范化的规则 JSON 数组（字段型/选项型/checklist 等异构），
// 无静态 TS schema → 诚实 Record<string, unknown>[]。
export interface FormMountResolvedDTO {
  mount: FormMountRowDTO
  formRules: Record<string, unknown>[]
}
