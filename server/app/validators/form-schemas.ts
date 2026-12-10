// validators/form-schemas.ts — 表单库域入参 schema（P2-2 类型契约）
// 对齐 FormSchemasController 实际消费键（Number(body.xxx) 转换，宽松兼容旧前端）：
//   list:        status 可缺省（过滤）
//   show:        id
//   save:        id 可缺省 + name/description/form_rules（structure 校验在 service FormSchemaValidator）
//   publish/disable/revertDraft/versions/del:  id
// ⚠️ schema 主体仅作**类型契约**（action-contract.d.ts 的 in 精确化）：save 由 form-engine.ts
//    的 saveFormSchemaSchema 绑定并已在 FormSchemasController.ts:51 接线；其余 schema 仅落类型契约，
//    运行时校验留 Controller，避免 Vine object() strip 未声明字段破坏透传。
import vine from '@vinejs/vine'

const formSchemaIdSchema = vine.object({
  id: vine.any(),
})

export const formSchemaListSchema = vine.object({
  status: vine.string().trim().optional(),
})
export const formSchemaMessages = {} as const

export const formSchemaShowSchema = formSchemaIdSchema
export const formSchemaPublishSchema = formSchemaIdSchema
export const formSchemaDisableSchema = formSchemaIdSchema
export const formSchemaRevertSchema = formSchemaIdSchema
export const formSchemaVersionsSchema = formSchemaIdSchema
export const formSchemaDelSchema = formSchemaIdSchema

// save：id 可缺省 + name/description/form_rules —— 绑定留 form-engine.ts（controller 已接线消费 saveFormSchemaSchema）
export const formSchemaSaveSchema = vine.object({
  id: vine.any().optional(),
  name: vine.string().trim().minLength(1).maxLength(60),
  description: vine.string().trim().maxLength(300).optional(),
  form_rules: vine.any(),
})

export const FORM_SCHEMAS_ACTIONS = {
  'form_schema.list': formSchemaListSchema,
  'form_schema.show': formSchemaShowSchema,
  // 注意：form_schema.save 由 FORM_ENGINE_ACTIONS 绑定（form-engine.ts，controller 已接线），此处不重复绑定
  'form_schema.publish': formSchemaPublishSchema,
  'form_schema.disable': formSchemaDisableSchema,
  'form_schema.revertDraft': formSchemaRevertSchema,
  'form_schema.versions': formSchemaVersionsSchema,
  'form_schema.del': formSchemaDelSchema,
} as const