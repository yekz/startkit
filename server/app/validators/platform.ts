// validators/platform.ts — 平台域入参 schema（阶段 2 第 2 片）
//
// 6 枚平台 action 一一绑定具名 schema，使契约生成器产出精确 `in`（不落裸基底）：
//   platform.tenant.list / account.list / config.list / audit.list
//   / member.list / impersonate.start
// 四枚跨租户列表腿真无入参；memberList 收 team_id；impersonateStart 收 team_id / member_id。
import vine from '@vinejs/vine'

/** 平台只读列表腿：无必填入参（schema 只作三端类型面绑定，handler 不 validateSchema 亦可）。 */
export const platformListSchema = vine.object({})
export const platformListMessages = {} as const

/** 平台成员列表：按租户取 active 成员，team_id 必填。 */
export const platformMemberListSchema = vine.object({
  team_id: vine.number().withoutDecimals().range([1, 2147483647]),
})
export const platformMemberListMessages = {} as const

/** 平台只读进入（Q5）：目标租户与目标成员均须正整数主键。 */
export const impersonateStartSchema = vine.object({
  team_id: vine.number().withoutDecimals().range([1, 2147483647]),
  member_id: vine.number().withoutDecimals().range([1, 2147483647]),
})
export const impersonateStartMessages = {} as const

export const PLATFORM_ACTIONS = {
  'platform.tenant.list': platformListSchema,
  'platform.account.list': platformListSchema,
  'platform.config.list': platformListSchema,
  'platform.audit.list': platformListSchema,
  'platform.member.list': platformMemberListSchema,
  'platform.impersonate.start': impersonateStartSchema,
} as const
