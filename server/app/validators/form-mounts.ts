// validators/form-mounts.ts — 表单挂载域入参 schema（P2-2 类型契约）
// 对齐 FormMountsController 实际消费键：
//   list:     team_id 可缺省（缺省查全量）
//   save:     id/ref_id/ordinal 可缺省 + slot/ref_type/schema_id/version/enabled
//   delete:   id 必填
// ⚠️ schema 主体仅作**类型契约**（action-contract.d.ts 的 in 精确化）；formMountListSchema
//    已由 FormMountsController.ts:47 接线校验；其余 schema 运行时校验留 Controller，
//    避免 Vine object() strip 未声明字段破坏透传。
import vine from '@vinejs/vine'

// resolve：team_id + slots 非空数组
export const formMountResolveSchema = vine.object({
  team_id: vine.any(),
  slots: vine.array(vine.string()).minLength(1),
  shift_end_time: vine.string().trim().optional(),
})
export const formMountResolveMessages = {} as const

// list：team_id 可缺省
export const formMountListSchema = vine.object({
  team_id: vine.any().optional(),
})
export const formMountListMessages = {} as const

// save：id/ref_id/ordinal 可缺省 + slot/ref_type/schema_id/version/enabled
export const formMountSaveSchema = vine.object({
  id: vine.any().optional(),
  ref_type: vine.string().trim().optional(),
  ref_id: vine.any().optional(),
  slot: vine.string().trim(),
  ordinal: vine.number().optional(),
  schema_id: vine.any(),
  version: vine.any(),
  enabled: vine.any().optional(),
})
export const formMountSaveMessages = {} as const

// delete：id
export const formMountDelSchema = vine.object({
  id: vine.any(),
})
export const formMountDelMessages = {} as const

export const FORM_MOUNTS_ACTIONS = {
  'form_mount.resolve': formMountResolveSchema,
  'form_mount.list': formMountListSchema,
  'form_mount.save': formMountSaveSchema,
  'form_mount.delete': formMountDelSchema,
} as const