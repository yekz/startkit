import vine from '@vinejs/vine'

/** 可请求的聚合分块；缺省 = 全量 */
export const AUDIT_SECTIONS = ['attendance', 'points', 'tasks', 'operations'] as const

// all=true 时按调用者可见店聚合（team_id 免传）；缺省单店须传 team_id
export const auditMonthlySchema = vine.object({
  team_id: vine.number().positive().optional(),
  all: vine.boolean().optional(),
  month: vine.string().regex(/^\d{4}-\d{2}$/).optional(), // 缺省 = 当前东八区月
  sections: vine
    .array(vine.enum(AUDIT_SECTIONS))
    .optional(), // 缺省 = 全量四块
})

export const auditMonthlyMessages = {
  'team_id.number': '无效店铺 ID',
  'team_id.positive': '无效店铺 ID',
  'all.boolean': 'all 须为布尔值',
  'month.regex': '月份格式须为 YYYY-MM',
  'sections.array': '分块参数格式错误',
  'sections.*.enum': '分块须为 attendance / points / tasks / operations',
} as const

// 店铺围栏不走 auth:['store']（全员可见需求），改由 controller 按 auth_user 解析可见店集合。
export const scheduleFlowSchema = vine.object({
  team_id: vine.number().positive().optional(), // 缺省 = 全部可见店聚合
  actor_id: vine.number().positive().optional(),
  prefix_key: vine.string().maxLength(48).optional(),
  date_from: vine.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  date_to: vine.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  cursor: vine
    .object({ at: vine.string().maxLength(32), id: vine.number().positive() })
    .optional(),
  page_size: vine.number().min(1).max(50).optional(), // clamp 上限，防传 10000 打爆
  max_rows_per_batch: vine.number().min(1).max(500).optional(),
})

export const scheduleFlowMessages = {
  'team_id.number': '无效店铺 ID',
  'team_id.positive': '无效店铺 ID',
  'actor_id.number': '无效操作人 ID',
  'actor_id.positive': '无效操作人 ID',
  'date_from.regex': '开始日期格式须为 YYYY-MM-DD',
  'date_to.regex': '结束日期格式须为 YYYY-MM-DD',
  'cursor.at.required': '游标时间缺失',
  'cursor.id.number': '游标 ID 无效',
  'page_size.min': '每页条数须 ≥ 1',
  'page_size.max': '每页条数最多 50',
  'max_rows_per_batch.max': '单批次行数最多 500',
} as const

// ── P2-3 类型契约扩展（，对齐 AuditLogsController list/exportItems）──
//   list:    action/team_id/user_id/target_type/on_behalf_of/page/page_size 全部可选
//   export:  同 list 过滤（action/team_id/user_id/target_type/on_behalf_of），无分页
// 批L-11 乙裁（「本批顺手改服务端·真读 date_from／date_to／result」）：三枚筛选键入册，
//   list 与 export 同集（controller 侧由同一 `applyAuditFilters` 漏斗消费，禁两处镜像）；
//   result 值集＝admin-web `AuditView.vue::resultOptions` 五枚动作动词，同源禁私自扩容。
export const AUDIT_RESULT_FILTERS = ['approved', 'rejected', 'created', 'updated', 'deleted'] as const

const auditFilterMessages = {
  'date_from.regex': '开始日期格式须为 YYYY-MM-DD',
  'date_to.regex': '结束日期格式须为 YYYY-MM-DD',
  'result.enum': '结果须为 approved / rejected / created / updated / deleted',
}

export const auditListSchema = vine.object({
  action: vine.string().trim().optional(),
  team_id: vine.any().optional(),
  user_id: vine.any().optional(),
  target_type: vine.string().trim().optional(),
  on_behalf_of: vine.any().optional(),
  date_from: vine.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), // 缺省 = 不限起始日（东八区日期，含当天）
  date_to: vine.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(), // 缺省 = 不限结束日（含当天）
  result: vine.enum(AUDIT_RESULT_FILTERS).optional(), // 缺省 = 不限结果
  page: vine.number().optional(),
  page_size: vine.number().optional(),
})
export const auditListMessages = auditFilterMessages

export const auditExportSchema = vine.object({
  action: vine.string().trim().optional(),
  team_id: vine.any().optional(),
  user_id: vine.any().optional(),
  target_type: vine.string().trim().optional(),
  on_behalf_of: vine.any().optional(),
  date_from: vine.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  date_to: vine.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  result: vine.enum(AUDIT_RESULT_FILTERS).optional(),
})
export const auditExportMessages = auditFilterMessages

export const AUDIT_ACTIONS = {
  'audit.monthly': auditMonthlySchema,
  'audit.list': auditListSchema,
  'audit.export': auditExportSchema,
} as const
