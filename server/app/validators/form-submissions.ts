// validators/form-submissions.ts — 表单提交域入参 schema（P2-2 类型契约）
// 对齐 FormSubmissionsController 实际消费键（Number(body.xxx) 转换，宽松兼容旧前端）：
//   list:        team_id/ref_type/schema_id/schema_ids/slot/submitted_from/submitted_to/page/page_size 全可选
//                （表单库「数据」tab 扩位；同轮小程序端加多选筛选，数组位胜出单值位）
//   listForRef:  team_id + ref_type + ref_ids 数组 + slot 可缺省
//   submit:      team_id + slot + ref_type + ref_id + content 对象
// ⚠️ schema 仅作**类型契约**（action-contract.d.ts 的 in 精确化），不接线 controller——
//    Vine object() strip 未声明字段会破坏透传（探针  实证），运行时校验留 Controller。
import vine from '@vinejs/vine'

// list：七枚过滤位 + page/page_size（日期位运行时在 controller 过 YYYY-MM-DD 正则，非法即忽略；
//       schema_ids 数组位与单值 schema_id 同传时数组胜出，空数组＝不限表单）
export const formSubmissionListSchema = vine.object({
  team_id: vine.any().optional(),
  ref_type: vine.string().trim().optional(),
  schema_id: vine.any().optional(),
  schema_ids: vine.array(vine.any()).optional(),
  slot: vine.string().trim().optional(),
  submitted_from: vine.string().trim().optional(),
  submitted_to: vine.string().trim().optional(),
  page: vine.number().optional(),
  page_size: vine.number().optional(),
})
export const formSubmissionListMessages = {} as const

// listForRef：team_id + ref_type + ref_ids 数组 + slot
export const formSubmissionListForRefSchema = vine.object({
  team_id: vine.any(),
  ref_type: vine.string().trim(),
  ref_ids: vine.array(vine.any()),
  slot: vine.string().trim().optional(),
})
export const formSubmissionListForRefMessages = {} as const

// resolveForRef：team_id + slot + ref_type 可选 + ref_id 可选
export const formSubmissionResolveForRefSchema = vine.object({
  team_id: vine.any(),
  slot: vine.string().trim(),
  ref_type: vine.string().trim().optional(),
  ref_id: vine.any().optional(),
  //   端上真送＝`miniprogram/components/form-mount-panel/index.ts:251` 的
  //   本 action 不过 validateSchema（纯类型契约面），按 service 语义取可选 string。
  shift_end_time: vine.string().trim().optional(),
})
export const formSubmissionResolveForRefMessages = {} as const

// submit：team_id + slot + ref_type + ref_id + content 对象
export const formSubmissionSubmitSchema = vine.object({
  team_id: vine.any(),
  slot: vine.string().trim(),
  ref_type: vine.string().trim(),
  ref_id: vine.any(),
  content: vine.object({}),
})
export const formSubmissionSubmitMessages = {} as const

export const FORM_SUBMISSIONS_ACTIONS = {
  'form_submission.list': formSubmissionListSchema,
  'form_submission.listForRef': formSubmissionListForRefSchema,
  'form_submission.resolveForRef': formSubmissionResolveForRefSchema,
  'form_submission.submit': formSubmissionSubmitSchema,
} as const