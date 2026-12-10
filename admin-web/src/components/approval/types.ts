// admin-web/src/components/approval/types.ts
// 审批流程编辑器共享类型（与 server FlowEngine / packages/common 对齐）
// 单一事实源说明：FlowDefinition 运行期 schema 见 server FlowEngine.ts；
// 此处仅前端编辑视图的 TS 形状，字段集与后端 validation 白名单保持一致。

/** 审批人类型（后端 resolveApprover 分支；含需要 value 的子集） */
export type ApproverType =
  | 'role' | 'user' | 'self_select' | 'supervisor' | 'form_field' | 'initiator' | 'env_config'

/** 需要 approver_value 的类型（与后端 VALUE_TYPES 同口径） */
export const APPROVER_TYPES_WITH_VALUE: ApproverType[] = ['role', 'user', 'form_field', 'env_config']

/** 条件操作符（后端 evaluateCondition 支持的 8 种；无 contains） */
export const CONDITION_OPS = ['eq', 'ne', 'gt', 'lt', 'gte', 'lte', 'in', 'regex'] as const
export type ConditionOp = (typeof CONDITION_OPS)[number]

export interface AutoApproveRule {
  field: string
  op: ConditionOp
  value?: unknown
  value_from?: string
}

export interface FlowNode {
  key: string
  name: string
  approver_type: ApproverType
  approver_value: string | number | null
  fallback_chain?: string[] | null
  auto_approve_when?: AutoApproveRule | null
  skip_when_no_approver?: boolean
}

/** 条件表达式（单条：field + op + value；引擎逐条 evaluate） */
export interface ConditionExpr {
  field: string
  op: ConditionOp
  value: unknown
}

export interface BranchRule {
  condition: ConditionExpr
  branch_nodes: FlowNode[]
}

export interface FlowDefaults {
  allow_self_select?: boolean
  allow_withdraw_resubmit?: boolean
}

export interface FlowDef {
  nodes: FlowNode[]
  branches?: BranchRule[]
  defaults?: FlowDefaults
  /** P2-3 抄送节点（与主链同构，无审批流转语义；后端 FlowEngine.resolveCcTasks 消费） */
  cc_nodes?: FlowNode[]
  version?: number
}
