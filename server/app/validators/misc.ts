// validators/misc.ts — 杂项域入参 schema（P2-3 类型契约）
// 覆盖一枚零散域：
//   client.error.report: batch 数组或单对象（normalize 兜底）
// ⚠️ client.error.report 的 schema 仅作**类型契约**（action-contract.d.ts 的 in 精确化），
//    不接线 controller——Vine object() strip 未声明字段会破坏透传（探针  实证），运行时校验留 Controller。
import vine from '@vinejs/vine'

export const clientErrorReportSchema = vine.object({
  batch: vine.array(vine.any()).optional(),
})
export const clientErrorReportMessages = {} as const

export const MISC_ACTIONS = {
  'client.error.report': clientErrorReportSchema,
} as const