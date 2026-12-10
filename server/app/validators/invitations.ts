// validators/invitations.ts — 邀请域入参 schema（邀请链路恢复，方案 2026-11-09）
//
// 四枚 action 的入参面：
//   invitation.create  team_id + role + nickname_hint?
//   invitation.list    team_id + status?（缺省 pending）
//   invitation.revoke  team_id + invitation_id
//   invitation.accept  code（6 位数字，端上恒为字符串）
//
// team_id 由 dispatch 层权限步要求为正整数（`checkActionAuth` 的 perm 分支），
// 此处仍落一条 range 校验，好在 400 文案上点名字段。
// role 只收 manager / staff：owner 不可被邀请（店铺锚点唯一），
// platform 档不属租户成员面，两枚都不在枚举内。
import vine from '@vinejs/vine'
import { INVITATION_STATUS } from '../canon-enums.generated.js'

/** 可被邀请的角色键（与 services/lib/member-identity.ts::roleIdOfTenantRole 的键面一致，去掉 owner） */
export const INVITABLE_ROLES = ['manager', 'staff'] as const

/** 可查询的邀请状态（canon.d/data.enums.yaml::invitation_status 的 as const 元组，编译期保字面量联合） */
export const INVITATION_STATUSES = INVITATION_STATUS

export const createInvitationSchema = vine.object({
  team_id: vine.number().withoutDecimals().range([1, 2147483647]),
  role: vine.enum(INVITABLE_ROLES),
  nickname_hint: vine.string().trim().maxLength(32).optional(),
})

export const createInvitationMessages = {
  'team_id.required': '缺少店铺 ID',
  'team_id.number': '店铺 ID 格式不正确',
  'team_id.range': '店铺 ID 格式不正确',
  'role.required': '请选择邀请角色',
  'role.enum': '邀请角色只能是店长或店员',
  'nickname_hint.maxLength': '备注名最多 32 字',
  'nickname_hint.string': '备注名格式不正确',
} as const

export const listInvitationsSchema = vine.object({
  team_id: vine.number().withoutDecimals().range([1, 2147483647]),
  status: vine.enum(INVITATION_STATUSES).optional(),
})

export const listInvitationsMessages = {
  'team_id.required': '缺少店铺 ID',
  'team_id.number': '店铺 ID 格式不正确',
  'team_id.range': '店铺 ID 格式不正确',
  'status.enum': '邀请状态取值不正确',
} as const

export const revokeInvitationSchema = vine.object({
  team_id: vine.number().withoutDecimals().range([1, 2147483647]),
  invitation_id: vine.number().withoutDecimals().range([1, 2147483647]),
})

export const revokeInvitationMessages = {
  'team_id.required': '缺少店铺 ID',
  'team_id.number': '店铺 ID 格式不正确',
  'team_id.range': '店铺 ID 格式不正确',
  'invitation_id.required': '缺少邀请 ID',
  'invitation_id.number': '邀请 ID 格式不正确',
  'invitation_id.range': '邀请 ID 格式不正确',
} as const

export const acceptInvitationSchema = vine.object({
  code: vine.string().trim().regex(/^\d{6}$/),
})

export const acceptInvitationMessages = {
  'code.required': '请输入邀请码',
  'code.string': '邀请码格式不正确',
  'code.regex': '邀请码格式不正确',
} as const

// 类型契约生成器（tools/gen_action_contract.py）按本表把 action 绑到 schema。
// 四个 action 必须在 registry.ts ACTION_META 登记，生成器有一致性预检。
export const INVITATION_ACTIONS = {
  'invitation.create': createInvitationSchema,
  'invitation.list': listInvitationsSchema,
  'invitation.revoke': revokeInvitationSchema,
  'invitation.accept': acceptInvitationSchema,
} as const
