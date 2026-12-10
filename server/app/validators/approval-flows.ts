// validators/approval-flows.ts — 审批流管理域入参 schema（P2-2 类型契约）
// 对齐 ApprovalFlowsController 实际消费键（全部 Number(body.xxx) 转换，宽松兼容旧前端）：
//   list:            team_id 可缺省（缺省 = 全局默认，见 listFlows）
//   show/history/reset_to_global:  id 必填
//   update:          id + definition（definition 结构校验在 service 层 FlowEngine）
//   preview:         team_id 可缺省 + id + mock_form（模拟提交数据）
//   rollback:        id + version_id
//   create_custom:   team_id + business_type
// ⚠️ schema 主体仅作**类型契约**（action-contract.d.ts 的 in 精确化）；approvalFlowListSchema
//    已由 ApprovalFlowsController.ts:22 接线校验；其余 schema 运行时校验留 Controller，
//    避免 Vine object() strip 未声明字段破坏透传。
import vine from '@vinejs/vine'

const flowIdSchema = vine.object({
  id: vine.any(),
})
export const approvalFlowIdSchema = flowIdSchema

// list：team_id 可缺省
export const approvalFlowListSchema = vine.object({
  team_id: vine.any().optional(),
})

// show / history / reset_to_global：id
export const approvalFlowShowSchema = flowIdSchema
export const approvalFlowHistorySchema = flowIdSchema
export const approvalFlowResetSchema = flowIdSchema

// update：id + definition（JSON 结构，service 层校验）
export const approvalFlowUpdateSchema = vine.object({
  id: vine.any(),
  definition: vine.any(),
})

// preview：id + team_id 可缺省 + mock_form
export const approvalFlowPreviewSchema = vine.object({
  id: vine.any(),
  team_id: vine.any().optional(),
  mock_form: vine.any().optional(),
})

// rollback：id + version_id
export const approvalFlowRollbackSchema = vine.object({
  id: vine.any(),
  version_id: vine.any(),
})

// create_custom：team_id + business_type
export const approvalFlowCreateSchema = vine.object({
  team_id: vine.any(),
  business_type: vine.string().trim(),
})

export const APPROVAL_FLOWS_ACTIONS = {
  'approval_flow.list': approvalFlowListSchema,
  'approval_flow.show': approvalFlowShowSchema,
  'approval_flow.history': approvalFlowHistorySchema,
  'approval_flow.reset_to_global': approvalFlowResetSchema,
  'approval_flow.update': approvalFlowUpdateSchema,
  'approval_flow.preview': approvalFlowPreviewSchema,
  'approval_flow.rollback': approvalFlowRollbackSchema,
  'approval_flow.create_custom': approvalFlowCreateSchema,
} as const