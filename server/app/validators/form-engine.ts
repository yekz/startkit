// validators/form-engine.ts — 表单引擎域入参 schema（Phase 1）
// form_schema.save 的 form_rules 是 JSON 数组（form-create rule 子集），
// 结构语义校验归 FormSchemaValidator（service 层，需逐字段中文报错）；
// 此处 Vine 只做「存在 + 类型」粗筛，与 approval_flow.update 同口径（definition 交 service 校验）。
import vine from '@vinejs/vine'

export const saveFormSchemaSchema = vine.object({
  name: vine.string().trim().minLength(1).maxLength(60),
  description: vine.string().trim().maxLength(300).optional(),
  // form_rules 允许传数组或 JSON 字符串；语义校验在 service 层
  form_rules: vine.any(),
  // 批 L-29 越键收敛：读点＝`FormSchemasController.ts:52`
  //   `const id = body.id ? Number(body.id) : null`——有值走更新、无值走新建。
  //   端上真送＝`admin-web/src/pages/FormSchemaView.vue` 表单编辑保存。
  //   运行期语义＝「任意值、由 controller 归一」，取 any；本 schema 在运但取值仍走原始 body。
  id: vine.any().optional(),
})

export const saveFormSchemaMessages = {
  'name.required': '表单名必填',
  'name.minLength': '表单名必填',
  'name.maxLength': '表单名过长（最多 60 字）',
  'description.maxLength': '表单说明过长（最多 300 字）',
} as const

export const FORM_ENGINE_ACTIONS = {
  'form_schema.save': saveFormSchemaSchema,
} as const
