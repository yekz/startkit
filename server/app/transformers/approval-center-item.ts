// transformers/approval-center.ts — ApprovalCenterController 归一化 item → API 视图
//
// DB 查询 + 归一化（输出 NormItem plain object），本 Transformer 只做：
//   1. 字段裁剪白名单（与 NormItem 同构但输出 DTO 显式声明）
//   2. 派生字段 title 对齐 controller 拼接结果（直接从 src.title 取，不改）
//
// 纯函数：不发 DB 查询，不读 HttpContext。
import { BaseTransformer } from './base.js'

/** 链节点 DTO（ChainNodeDTO 来自 ApprovalCenterController enrichChainStatus） */
export interface ChainNodeOut {
  node_seq: number
  node_name: string
  approver_id: number | null
  approver_name: string | null
  status: string
  comment: string | null
  review_at: string | null
}

/** 审批中心统一 item DTO（与 NormItem 同构，出 API 契约） */
export interface ApprovalCenterItemDTO {
  kind: 'leave' | 'expense' | 'swap'
  id: number
  /** 发起人 user_id（leave/expense 有；swap 由 from_user_id 发起，member_id=null） */
  member_id: number | null
  member_name: string | null
  team_id: number | null
  team_name: string | null
  status: string | null
  approver_id: number | null
  /** 审批任务 id（todo 场景有值，可直接传 leave.approve/expense.approve 等接口） */
  approval_id?: number | null
  title: string
  created_at?: string | null
  /** 累计催办次数（P0-3 ；0=未催办） */
  remind_count: number
  /**
   * `utils/expense-view.ts::expenseFields` 产，两处取数同根、禁各自再算一份。
   */
  total_amount?: number
  // ── 业务字段（卡片渲染：label-value 行；各 collectXxx 函数组装）──
  fields?: { label: string; value: string }[] | null
  // ── Phase C+ 链状态 + 表单内容（enrichChainStatus / enrichFormContent 回填）──
  /** 完整审批链节点（按 node_seq 升序；initiated/todo/all 三个 scope 统一 enrich） */
  chain_nodes?: ChainNodeOut[]
  /** 总节点数（最大 node_seq） */
  chain_total?: number
  /** 当前待审批节点序号（无 pending 时=null，表示链已走完） */
  current_node_seq?: number | null
  /** 动态表单内容（从 form_submissions 表按 slot+ref_type+ref_id 回查；slot 未挂载时=null） */
  form_content?: Record<string, unknown> | null
  [k: string]: unknown
}

/** 归一化输入类型——由各 collectXxx 函数产出的统一结构 */
type NormInput = Record<string, unknown>

class _ApprovalCenterItemTransformer extends BaseTransformer<NormInput, ApprovalCenterItemDTO> {
  item(src: NormInput): ApprovalCenterItemDTO {
    const chainNodes = (src.chain_nodes as ChainNodeOut[] | undefined) ?? undefined
    return {
      kind: (src.kind as ApprovalCenterItemDTO['kind']) ?? 'leave',
      id: (src.id as number) ?? 0,
      member_id: (src.member_id as number | null) ?? null,
      member_name: (src.member_name as string | null) ?? null,
      team_id: (src.team_id as number | null) ?? null,
      team_name: (src.team_name as string | null) ?? null,
      status: (src.status as string | null) ?? null,
      approver_id: (src.approver_id as number | null) ?? null,
      approval_id: (src.approval_id as number | null) ?? null,
      title: (src.title as string) ?? '',
      created_at: (src.created_at as string | null) ?? null,
      remind_count: Number(src.remind_count ?? 0),
      ...(src.total_amount != null ? { total_amount: Number(src.total_amount) } : {}),
      // 业务字段（label-value 行，各 collectXxx 函数组装）
      fields: (src.fields as ApprovalCenterItemDTO['fields'] | undefined) ?? undefined,
      // 链状态（可选：无 approval_tasks 时不返回）
      chain_nodes: chainNodes,
      chain_total: src.chain_total != null ? Number(src.chain_total) : undefined,
      current_node_seq: src.current_node_seq != null ? Number(src.current_node_seq) : null,
      // 表单内容（可选：FormSubmission 未挂载时=null）
      form_content: (src.form_content as Record<string, unknown> | null | undefined) ?? null,
    }
  }
}

export const ApprovalCenterItemTransformer = new _ApprovalCenterItemTransformer()
export type ApprovalCenterItemTransformerType = typeof ApprovalCenterItemTransformer
