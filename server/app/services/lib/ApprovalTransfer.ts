// server/app/services/lib/ApprovalTransfer.ts
// 统一审批转交
//
// 当前审批链在 approval_tasks，本模块在其上做**通用**转交，四类单据同源实现。
//
// 边界（与 remind 兜底策略的差异）：转交是**写操作**且需原子重建；
// 不做旧表兜底——approval_tasks 无当前 pending 节点时直接报错。
// 理由：所有单据都在 approval_tasks；跨表原子重建成本高收益低。
// 语义对齐：目标须本店 owner/manager、不能转交给自己、当前节点激活。
import db from '@adonisjs/lucid/services/db'
import ApprovalTasks from '../../models/ApprovalTasks.js'
import { err, now, type Actor } from '../util.js'
import { audit } from '../audit.js'
import { isTeamOwner } from './owner-guard.js'
import { actorMemberRows } from './member-identity.js'
import { assertTransferTargetAcceptable } from './pending-node-guard.js'

/** 受支持业务类型（同 approval_tasks.business_type）；空集＝零注册 kind */
const BUSINESS_TYPES: readonly string[] = []

export interface TransferResult {
  transferred: boolean
  /** 原审批任务 id（已置 transferred） */
  old_approval_id: number
  /** 新审批任务 id（转交对象 pending） */
  new_approval_id: number
  node_name: string
}

/**
 * 通用转交：当前 pending 审批节点转交他人。
 * 权限：当前节点审批人本人，或 team owner（任一店的 owner 兜底管理本店单据）。
 * 目标：本店 active 成员且 role ∈ {owner, manager}（对齐 transferLeave）。
 */
export async function transferApproval(
  businessType: string,
  businessId: number,
  teamId: number,
  targetUserId: number,
  actor: Actor,
): Promise<TransferResult> {
  if (!BUSINESS_TYPES.includes(businessType)) throw err.badRequest(`不支持的业务类型：${businessType}`)
  if (!Number.isInteger(businessId) || businessId <= 0) throw err.badRequest('business_id 非法')
  if (!Number.isInteger(targetUserId) || targetUserId <= 0) throw err.badRequest('target_user_id 非法')

  const task = await ApprovalTasks.query()
    .where('business_type', businessType)
    .where('business_id', businessId)
    .where('team_id', teamId)
    .where('status', 'pending')
    .orderBy('node_seq', 'asc')
    .first()
  if (!task) throw err.badRequest('该申请单无待转交节点（历史未迁移单据请走原域入口）')
  //  无主节点不短路放行——
  //   审批腿（reviewExpense／reviewLeave）一律「null 恒拒」，转交腿只给本店 owner 留一条救援口。
  // 【身份域】`approver_id` 属 members.id 域，`actor.id` 在无席位时属 users.id 域 ⇒ 一律按
  //   openid 锚取本人成员行集合比对，禁把 auth_user.id 直接当 approver_id 用。
  const actorRows = await actorMemberRows(actor)
  const actorMemberIds = new Set(actorRows.map((m) => Number(m.id)))
  if (!actorMemberIds.has(Number(task.approver_id))) {
    // owner 兜底：team owner 可转交本店任何 pending 审批（对任何域的最终管理权）
    const isOwnerActor = await isTeamOwner(teamId, actor)
    if (!isOwnerActor) throw err.forbidden('仅当前审批人本人或店铺老板可转交')
  }
  if (actorMemberIds.has(Number(targetUserId))) throw err.badRequest('不能转交给自己')

  // 目标资格＋两道拒（须本店 active 店长/老板／该节点已持 pending 即拒）判据单源见
  // `lib/pending-node-guard.ts`——本表无 DB 唯一索引兜底，写侧这一层就是唯一即时防线。
  await assertTransferTargetAcceptable({
    teamId, targetUserId,
    ref: { businessType, businessId, nodeSeq: task.node_seq },
  })

  const nowStr = now()
  const oldId = task.id
  const nodeName = task.node_name

  // 原子：原 task → transferred + 新建同 node pending 给 target
  let newId = 0
  await db.transaction(async (trx) => {
    await ApprovalTasks.query({ client: trx }).where('id', task.id).update({
      status: 'transferred',
      transferred_to: targetUserId,
      review_at: nowStr,
      updated_at: nowStr,
    })
    const created = await ApprovalTasks.create({
      team_id: teamId,
      business_type: businessType,
      business_id: businessId,
      node_seq: task.node_seq,
      node_key: task.node_key,
      node_name: task.node_name,
      approver_id: targetUserId,
      status: 'pending',
      comment: null,
      review_at: null,
      transferred_to: null,
      kind: task.kind ?? null,
      reminded_at: null,
      remind_count: 0,
    }, { client: trx })
    newId = created.id
  })

  await audit(
    { user_id: actor.id, team_id: teamId },
    'approval.transfer', businessType, businessId, null,
    { old_approval_id: oldId, new_approval_id: newId, target_user_id: targetUserId, at: nowStr },
  )

  return { transferred: true, old_approval_id: oldId, new_approval_id: newId, node_name: nodeName }
}
