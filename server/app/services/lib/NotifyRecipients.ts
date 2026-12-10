// app/services/lib/NotifyRecipients.ts — 单据事件的「收件人集合」解析
// 方案 docs/方案/-单据关注列表与进度通知方案.md。
// 职责边界：只回答「这条事件该发给谁 + 属于哪家店 + 单据摘要」，不做门禁、不发通知、不写库。
//   门禁在各域自己的可见性判定里（FollowService 复用）；落库一律 createNotification。
// 收件人口径 = 角色人（§二，被动义务关系，无条件收） − actor 本人。
//   〔 平台化·follow 域删除〕原「∪ 关注人（revoked_at IS NULL，自愿订阅）」腿随
//   entity_follows 删除移除；收件人解析现只由 resolveNotifyRecipients 承担。
//   排除 actor 不可省：否则「我参与的单我自己留言，自己收一条」（抄送侧同型去重见 notification.ts:265）。
// ⚠️ **本件不属于 follow 域**（只是 `FollowEntityType`／`FOLLOW_ENTITY_TYPES` 名字里带 Follow）
//   ＝后续删域批**不得按名删**：本件只读各域主表解析「角色人 − actor」，与 `entity_follows` 表
//   零依赖（关注人腿已随域下线，见上）。想删请先读 `resolveNotifyRecipients` 的实现归属。
import TaskInstances from '../../models/TaskInstances.js'
import { statusPhrase } from './follow-status-phrase.js'

/** 支持通知扇出的域（canon module_type 全集；aftersale 档  随售后域删除移除；
 *  defect 档  随瑕疵域删除移除；stock 档  随库存域删除移除；
 *  leave／expense／swap 三档  随排班组删除移除） */
export type FollowEntityType = 'task'

export const FOLLOW_ENTITY_TYPES: readonly FollowEntityType[] = ['task']

export function isFollowEntityType(raw: unknown): raw is FollowEntityType {
  return typeof raw === 'string' && (FOLLOW_ENTITY_TYPES as readonly string[]).includes(raw)
}

/** 单据锚点：通知落库必需的 teamId + 摘要标题 + 角色人集合 + 状态中文短语 */
export interface EntityAnchor {
  teamId: number
  /** 卡片/站内文案用的单据摘要（任务取名称，其余取关键字段或单号） */
  subject: string
  roleIds: number[]
  /** 主单当前状态的枚举中文（微信「单据关注动态提醒」phrase1 槽与飞书卡片同键用；查不到为空串） */
  statusPhrase: string
}

/**
 * 归一化为「正整数去重集合」：模型里的 *_id 列可能是 null / 字符串 / 0（历史脏值）。
 * 入参**允许混传标量与数组**（自动摊平一层）——否则 `uid([10,11])` 会走 `Number([10,11])=NaN`
 * 把整批 id 静默丢光，且单元素数组 `Number([10])=10` 恰好可用，多行才暴露，属最阴的那类 bug。
 */
function uid(...vals: Array<unknown>): number[] {
  const out = new Set<number>()
  for (const v of (vals as unknown[]).flat()) {
    const n = Number(v)
    if (Number.isFinite(n) && n > 0) out.add(n)
  }
  return [...out]
}

/** TEXT 存 JSON 串数组（task_instances.assignee_ids / completed_by 的存储范式） */
function parseIdJson(raw: unknown): number[] {
  if (typeof raw !== 'string' || !raw.trim()) return []
  let arr: unknown
  try {
    arr = JSON.parse(raw)
  } catch {
    return []
  }
  return Array.isArray(arr) ? uid(...arr) : []
}

/**
 * 读主单锚点（角色人 + teamId + 摘要）。单据不存在 / 已软删 → null（调用方按「不发」处理）。
 * 各域列名差异全部收在本函数内，外部只认 EntityAnchor。
 */
export async function resolveEntityAnchor(entityType: FollowEntityType, entityId: number): Promise<EntityAnchor | null> {
  switch (entityType) {
    case 'task': {
      const row = await TaskInstances.find(entityId)
      if (!row || row.deleted_at) return null
      return {
        teamId: Number(row.team_id),
        subject: (row.name || `任务 #${row.id}`).slice(0, 30),
        statusPhrase: statusPhrase('task', row.status),
        // 只取「义务关系」两列：关注人不是角色人，关注人腿已随 follow 域删除移除。
        roleIds: uid(
          row.creator_id,
          row.assignee_id,
          ...parseIdJson(row.assignee_ids),
        ),
      }
    }
  }
}

export interface NotifyRecipients {
  teamId: number
  subject: string
  userIds: number[]
  /** 主单当前状态的枚举中文（与 EntityAnchor 同源，事件侧不再二次查表） */
  statusPhrase: string
}

/**
 * 事件收件人集合：角色人 − actorId，去重保序（角色人在前，便于文案兜底）。
 * 主单不存在 / 已软删 → null，调用方整条不发。
 * 〔 平台化·follow 域删除〕原「∪ 关注人」腿随 entity_follows 删除移除。
 */
export async function resolveNotifyRecipients(
  entityType: FollowEntityType,
  entityId: number,
  actorId: number,
): Promise<NotifyRecipients | null> {
  const anchor = await resolveEntityAnchor(entityType, entityId)
  if (!anchor) return null
  const exclude = Number(actorId)
  const userIds = uid(...anchor.roleIds).filter((id) => id !== exclude)
  return { teamId: anchor.teamId, subject: anchor.subject, userIds, statusPhrase: anchor.statusPhrase }
}
