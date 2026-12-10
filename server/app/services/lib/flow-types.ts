// server/app/services/lib/flow-types.ts
export type ApproverType =
  | 'role' | 'user' | 'self_select' | 'supervisor'
  | 'form_field' | 'initiator' | 'env_config'

export interface AutoApproveRule {
  field: string
  op: 'eq' | 'ne' | 'gt' | 'lt' | 'gte' | 'lte' | 'in'
  value?: string | number | number[] | string[] | null
  /** 从业务关联 team 上取值（特殊语法） */
  value_from?: string
}

export interface ConditionExpr {
  field: string
  op: 'eq' | 'ne' | 'gt' | 'lt' | 'gte' | 'lte' | 'in' | 'regex'
  value: string | number | boolean | string[] | number[] | null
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

export interface BranchRule {
  condition: ConditionExpr
  branch_nodes: FlowNode[]
}

export interface FlowDefinition {
  nodes: FlowNode[]
  branches?: BranchRule[]
  defaults?: {
    allow_self_select?: boolean
    allow_withdraw_resubmit?: boolean
  }
  version?: number
}
