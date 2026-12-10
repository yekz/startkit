// server/app/services/lib/pending-node-guard.ts — `approval_tasks`「同一节点·同一审批人的 pending 行至多一枚」写侧判据单源
//
// 本表**没有**条件唯一索引兜底：建索引腿的出局判据写在
//   `migrations/270_add_conditional_unique_indexes.ts` 头注＋canon `data.collections.yaml`
//   的 `approval_tasks` 索引旁注释（dev 库 A/B 实测＝装上后并发审批的败方由 409 退化为
//   `ER_LOCK_DEADLOCK`，写腿先 `FOR UPDATE` 锁审批链、再 `INSERT` 同键，插入检查与行锁成环）。
//   ⇒ DB 不会拒这枚重复行，本模块的四条写腿就是该面唯一的即时防线；漏拦的重复待办只由夜间
//   巡检探针事后报出（`duplicate-key-audit.ts`，判据键 `approval_tasks_pending_node`）。
//
// 四腿处置不同，逐条明示（改任一条须连带本文件头注）：
//   腿① `assertTransferTargetAcceptable`／通用域手动转交（`ApprovalTransfer.transferApproval`）
//   腿② 同一函数／leave 域手动转交（`LeaveService.transferLeave`）
//     ①② 口径＝手动转交是一次显式意图，报错比静默 no-op 更诚实：目标资格不合格拒、目标已持
//            同节点 pending 也拒。资格判定（本店 active owner/manager）同在本函数内，禁在调用方
//            各写一份。
//   腿③ `assertWithdrawNotInFlight`／撤销确认在途时禁重复发起。`status` 不随第一次撤销改变
//     （只置 `withdraw_status='pending'`），故只判 status 会放行第二次发起，给同一批原审批人各
//     再落一枚 `node_seq=999` 的 pending 行＝同人同节点两枚待办、重复审批入口。
//   腿④ `transferPendingNodesToOwner`／离职级联（`TeamMembersController.leave` 级联 4）。级联是
//     必须走完的批量清理，处置与①②相反：owner 已持同键时跳过新建、原行照常置 transferred，
//     禁因单条同键中断其余（该节点的待办已由 owner 自己那枚承担，链不会断）。
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import ApprovalTasks from '../../models/ApprovalTasks.js'
import { err } from '../util.js'
import { isOwnerOrManager } from '../member-resolution.js'
import { listTeamOwnerIds } from './owner-guard.js'

/** 待办节点键：`business_type:business_id:node_seq`（与夜间巡检判据口径同源） */
export interface PendingNodeRef {
  businessType: string
  businessId: number
  nodeSeq: number
}

export function pendingNodeKey(ref: PendingNodeRef): string {
  return `${ref.businessType}:${ref.businessId}:${ref.nodeSeq}`
}

/**
 * 腿①②：手动转交的目标检查。两道拒＝① 目标须为本店 active 店长/老板；② 目标不得已持该节点 pending。
 * 文案与执法点单源在此，调用方只传上下文。
 */
export async function assertTransferTargetAcceptable(opts: {
  teamId: number
  targetUserId: number
  ref: PendingNodeRef
}): Promise<void> {
  const isOk = await isOwnerOrManager(opts.teamId, opts.targetUserId)
  if (!isOk) throw err.badRequest('转交对象须为本店店长/老板')

  const holds = await ApprovalTasks.query()
    .where('business_type', opts.ref.businessType)
    .where('business_id', opts.ref.businessId)
    .where('node_seq', opts.ref.nodeSeq)
    .where('approver_id', opts.targetUserId)
    .where('status', 'pending')
    .first()
  if (holds) throw err.conflict('转交对象在该节点已有待办，无需重复转交')
}

/** 腿③：撤销确认在途（`withdraw_status='pending'`）时禁重复发起。 */
export function assertWithdrawNotInFlight(withdrawStatus: string | null | undefined): void {
  if (withdrawStatus === 'pending') throw err.conflict('撤销确认已在进行中，请等待审批人处理')
}

/** 腿④判据取数：某审批人在本店的 pending 全集键（一次取齐，禁在循环里逐条查）。 */
export async function pendingNodeKeysOf(opts: {
  trx?: unknown
  teamId: number
  approverId: number
}): Promise<Set<string>> {
  const rows = await ApprovalTasks.query({ client: opts.trx as TransactionClientContract })
    .where('team_id', opts.teamId)
    .where('approver_id', opts.approverId)
    .where('status', 'pending')
  return new Set(
    rows.map((t) => pendingNodeKey({
      businessType: t.business_type,
      businessId: Number(t.business_id),
      nodeSeq: Number(t.node_seq),
    })),
  )
}

/**
 * 腿④：挂离职者名下的待审节点整批转交本店 active owner。
 * 目标＝本店 active owner 首行（owner 不可离职，天然兜底）；无 owner 的异常态逐条记入 skipped 不阻断。
 * 共用调用方事务（`trx`），语义＝原节点置 transferred ＋ 目标同节点新建 pending（同手动转交那条原子腿）。
 */
export async function transferPendingNodesToOwner(opts: {
  trx: unknown
  teamId: number
  fromUserId: number
  nowStr: string
}): Promise<{ approvalsTransferred: number; approvalSkipped: number }> {
  const { trx, teamId, fromUserId, nowStr } = opts
  const client = trx as TransactionClientContract
  const pendingApprovals = await ApprovalTasks.query({ client })
    .where('team_id', teamId)
    .where('approver_id', fromUserId)
    .where('status', 'pending')
  const transferOwnerId = (await listTeamOwnerIds(teamId, { trx }))[0] ?? null
  const ownerPendingKeys = transferOwnerId
    ? await pendingNodeKeysOf({ trx, teamId, approverId: transferOwnerId })
    : new Set<string>()

  let approvalsTransferred = 0
  let approvalSkipped = 0
  for (const t of pendingApprovals) {
    if (!transferOwnerId) { approvalSkipped++; continue }
    await ApprovalTasks.query({ client }).where('id', t.id).update({
      status: 'transferred', transferred_to: transferOwnerId,
      review_at: nowStr, updated_at: nowStr,
    })
    if (ownerPendingKeys.has(pendingNodeKey({
      businessType: t.business_type,
      businessId: Number(t.business_id),
      nodeSeq: Number(t.node_seq),
    }))) {
      approvalsTransferred++
      continue
    }
    await ApprovalTasks.create({
      team_id: t.team_id,
      business_type: t.business_type,
      business_id: t.business_id,
      node_seq: t.node_seq,
      node_key: t.node_key,
      node_name: t.node_name,
      approver_id: transferOwnerId,
      status: 'pending',
      comment: null,
      review_at: null,
      transferred_to: null,
      kind: t.kind ?? null,
      reminded_at: null,
      remind_count: 0,
    }, { client })
    approvalsTransferred++
  }

  return { approvalsTransferred, approvalSkipped }
}
