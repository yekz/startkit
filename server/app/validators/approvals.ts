// validators/approvals.ts — 审批中心域入参 schema（P2-2 类型契约）
// 对齐 ApprovalCenterController 实际消费键：
//   registry:    无入参
//   detail:      kind(白名单)/team_id 必填 + id 或 business_id（二选一，Number 兼容）
//   approve/reject: dispatchOp 统一 require business_type/business_id/team_id（+ approval_id）
//   rollback/cancel/withdraw/resubmit/commentAdd/commentList: business_type/business_id/team_id
//   remind:      business_type/business_id/team_id（BUSINESS_TYPES 白名单留 controller）
//   transfer:    business_type/business_id/team_id/target_user_id 四必填
// ⚠️ schema 仅作**类型契约**（action-contract.d.ts 的 in 精确化），不接线 controller——
//    Vine object() strip 未声明字段会破坏透传（探针  实证），运行时校验留 Controller。
import vine from '@vinejs/vine'

// center：全可选筛选（旧前端可选传 teamId camelCase，controller 也认 body.teamId）
export const approvalCenterSchema = vine.object({
  kind: vine.string().trim().optional(),
  status: vine.string().trim().optional(),
  scope: vine.string().trim().optional(),
  team_id: vine.any().optional(),
  teamId: vine.any().optional(),
  // 分页 opt-in（分页下推收口）：传 page 才分页返回 total（聚合后切片）
  page: vine.number().optional(),
  page_size: vine.number().optional(),
})
export const approvalCenterMessages = {} as const

// registry：注册表无入参
export const approvalRegistrySchema = vine.object({})
export const approvalRegistryMessages = {} as const

// detail：kind 白名单 + team_id + (id|business_id) 二选一
//   controller: kind = body.kind || body.business_type || params.kind；id = params.id || body.id || body.business_id
export const approvalDetailSchema = vine.object({
  team_id: vine.any(),
  kind: vine.string().trim().optional(),
  business_type: vine.string().trim().optional(),
  id: vine.any().optional(),
  business_id: vine.any().optional(),
})
export const approvalDetailMessages = {} as const

// approve/reject：business_type 注册表白名单 + business_id + team_id + approval_id
export const approvalReviewSchema = vine.object({
  business_type: vine.string().trim(),
  business_id: vine.any(),
  team_id: vine.any(),
  approval_id: vine.any(),
  comment: vine.string().trim().optional(),
})
export const approvalReviewMessages = {} as const

// rollback/cancel/withdraw/resubmit：business_type + business_id + team_id
export const approvalOpSchema = vine.object({
  business_type: vine.string().trim(),
  business_id: vine.any(),
  team_id: vine.any(),
})
export const approvalOpMessages = {} as const

// commentAdd：business_type/business_id/team_id + content/images（转调各域 commentAdd）
export const approvalCommentSchema = vine.object({
  business_type: vine.string().trim(),
  business_id: vine.any(),
  team_id: vine.any(),
  content: vine.string().trim().optional(),
  images: vine.array(vine.any()).optional(),
})
export const approvalCommentMessages = {} as const

// remind：business_type/business_id/team_id
export const approvalRemindSchema = vine.object({
  business_type: vine.string().trim(),
  business_id: vine.any(),
  team_id: vine.any(),
})
export const approvalRemindMessages = {} as const

// transfer：business_type/business_id/team_id/target_user_id 四必填
export const approvalTransferSchema = vine.object({
  business_type: vine.string().trim(),
  business_id: vine.any(),
  team_id: vine.any(),
  target_user_id: vine.any(),
})
export const approvalTransferMessages = {} as const

export const APPROVALS_ACTIONS = {
  'approval.center': approvalCenterSchema,
  'approval.registry': approvalRegistrySchema,
  'approval.detail': approvalDetailSchema,
  'approval.approve': approvalReviewSchema,
  'approval.reject': approvalReviewSchema,
  'approval.rollback': approvalOpSchema,
  'approval.cancel': approvalOpSchema,
  'approval.withdraw': approvalOpSchema,
  'approval.resubmit': approvalOpSchema,
  'approval.commentAdd': approvalCommentSchema,
  'approval.commentList': approvalOpSchema,
  'approval.remind': approvalRemindSchema,
  'approval.transfer': approvalTransferSchema,
} as const