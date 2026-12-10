// validators/users.ts — 用户域入参 schema（P2-3 类型契约）
// 对齐 UserController/UserPrefsController 实际消费键：
//   bind:      bind_code string trim 必填（'缺少绑定码'）
//   prefs.get: 无入参（从 auth_user 解析）
//   prefs.set: prefs 对象（白名单过滤在 controller，ALLOWED_KEYS 9 键）
// ⚠️ schema 主体仅作**类型契约**（action-contract.d.ts 的 in 精确化）；userPrefsSetSchema
//    已由 UserPrefsController.ts:42 接线校验；其余 schema 运行时校验留 Controller，
//    避免 Vine object() strip 未声明字段破坏透传。
import vine from '@vinejs/vine'

export const userBindSchema = vine.object({
  bind_code: vine.string().trim().minLength(1),
})
export const userBindMessages = {
  'bind_code.required': '缺少绑定码',
  'bind_code.string': '缺少绑定码',
  'bind_code.minLength': '缺少绑定码',
} as const

export const userPrefsGetSchema = vine.object({})
export const userPrefsGetMessages = {} as const

export const userPrefsSetSchema = vine.object({
  prefs: vine.object({}).optional(),
})
export const userPrefsSetMessages = {} as const

export const USERS_ACTIONS = {
  'user.prefs.get': userPrefsGetSchema,
  'user.prefs.set': userPrefsSetSchema,
} as const