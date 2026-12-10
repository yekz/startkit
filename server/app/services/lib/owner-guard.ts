// app/services/lib/owner-guard.ts — 「老板（owner）」判定单源
//
// 【唯一权威】`members` 行：`role_id` 指向内置老板档 且 `status='active'`。
// 档位 id 单源＝auth/builtin-role-ids.ts（canon `builtin_roles` 的 slug ↔ 整型主键换算），
// 本件不写字面量 1。判据站点清点与棘轮由 `tests/test_owner_single_source.py` 执法。
//
// 「谁是老板」只有这一条路径：租户表没有承载老板的单人列，一家店可以有多个老板
// （同一租户内多行 active 老板档成员行都算）。任何按「店上记着的那个人」判老板的写法
// 都会造出第二套答案——成员行认她是老板、列门禁拒她，两边都不报错。
import type { TransactionClientContract } from '@adonisjs/lucid/types/database'
import { err } from '../util.js'
import Members from '../../models/Members.js'
import { OWNER_ROLE_ID, actorMemberRows, personMemberRows } from './member-identity.js'
import type { IdentityActor } from './member-identity.js'
import { activeTeamIdsAmong, activeTeamRows } from './team-snapshot.js'

/**
 * 「谁是这位操作人」的入参形态——**直接复用身份域归一的单源类型**。
 *
 * 归一实现只有一份（`member-identity.actorMemberRows`）：给了 openid 走 openid 锚，
 * 只有裸 id 时按 `members.id` 语义取。本文件不重写那套分支。
 */
export type OwnerActor = IdentityActor

/**
 * 同步谓词：手上已有成员行时的老板判据（老板档＋active）。
 * 鉴权热路径（team-access／rbac）在取成员行时已落一次查询，禁再异步复查一次；
 * 但**判据本身只此一份**——异步版 `isTeamOwner` 走的也是这两个条件。
 */
export function isActiveOwnerMember(
  member: { role_id?: number | null; status?: string | null } | null | undefined,
): boolean {
  return !!member && member.role_id === OWNER_ROLE_ID && member.status === 'active'
}

/** 任一 active 租户的老板（后台「老板专属」入口的准入判据）。缺 actor / 无 openid 且无 id 即未登录。 */
export async function isAnyTeamOwner(actor: OwnerActor): Promise<boolean> {
  const owned = ownerTeamIdsFromRows(await actorMemberRows(actor))
  // 口径与 `activeOwnerTeamIds` 一致：成员表权威 ∩ 租户为 active（停用店不算「有老板权限」）
  return owned.length > 0 && (await activeTeamIdsAmong(owned)).length > 0
}

/** 老板护栏：非任一租户老板即 403，返回调用者的**席位主键**（供 handler 继续用作操作人）。 */
export async function assertAnyTeamOwner(
  actor: OwnerActor,
  label = '仅老板可用',
): Promise<number> {
  const memberId = Number(typeof actor === 'object' && actor !== null ? actor.id ?? 0 : actor ?? 0)
  if (!memberId) throw err.unauthorized()
  if (!(await isAnyTeamOwner(actor))) throw err.forbidden(label)
  return memberId
}

/**
 * 成员表口径：该人持 active 老板档成员行的租户 id（**不** JOIN teams 状态，含停用租户）。
 * 按人取行＝同一 openid 的全部成员行（见 member-identity），故跨租户的老板身份一次读全。
 */
export async function ownerTeamIdsFromMembership(memberId: number, trx?: unknown): Promise<number[]> {
  // 调用侧的 trx 来自 `auth/scope.ts` 的 `ctx.trx`／`ctx._trx`（那里就是 unknown），本层收窄成
  // TransactionClientContract 会连坐受控层件 visible-teams.ts，故边界收 unknown、进 Lucid 时断言。
  const rows = await personMemberRows(memberId, trx)
  return ownerTeamIdsFromRows(rows)
}

/**
 * 内存版老板租户集合：从**已取回**的成员行里取持 active 老板档行的租户。
 * 判据不另写一份——逐行交给 `isActiveOwnerMember`（本文件唯一的同步谓词）。
 * 用途＝单请求成员行预取已握在全量行时的按租户派生（auth/visible-teams 的鉴权扇出）。
 */
export function ownerTeamIdsFromRows(rows: readonly Members[]): number[] {
  return rows
    .filter((r) => isActiveOwnerMember(r))
    .map((r) => Number(r.team_id))
    .filter((x) => Number.isFinite(x))
}

/**
 * 该人作为老板的 active 租户（成员表权威 ∩ 租户为 active）。
 * `ownedIds`＝调用方已按同判据取回老板租户集合时（单请求预取路径）直接传入，省掉那枚成员行读取；
 * 缺省时本件自取。
 */
export async function activeOwnerTeamIds(memberId: number, ownedIds?: number[]): Promise<number[]> {
  const ids = ownedIds ?? await ownerTeamIdsFromMembership(memberId)
  if (!ids.length) return []
  return await activeTeamIdsAmong(ids)
}

/**
 * 该人是否为某租户的老板（按租户判权：成员行老板档 + active）。
 *
 * 【身份域】`actor` 与 `isAnyTeamOwner` 同形（`OwnerActor`），两条腿的语义分别钉死：
 *   · `{ id, openid }`（会话 actor）→ 按 **openid** 锚取行，这是安全写法；
 *   · 裸数字（老写法）→ 按 `members.id` 锚取行，语义即「这是席位主键」。
 * 因此**禁**把 `ctx.auth_user.id` 裸传进来：那是 users.id / platform_admins.id 空间，
  * 与 members.id 撞号即把非老板判成老板，造成越权。要传会话身份就传整个对象。
 */
export async function isTeamOwner(
  teamId: number,
  actor: OwnerActor,
  opts: { trx?: unknown } = {},
): Promise<boolean> {
  const rows = await actorMemberRows(actor, opts.trx)
  return rows.some((r) => Number(r.team_id) === Number(teamId) && isActiveOwnerMember(r))
}

/**
 * 某租户全部老板的成员行 id（多老板成立——一家店可以有多个老板）。
 * 审批／转交等「取本店老板」的场景直接用本函数，禁止再写「单店只有一个老板」的假设。
 */
export async function listTeamOwnerIds(
  teamId: number,
  opts: { excludeUserId?: number | null; trx?: unknown } = {},
): Promise<number[]> {
  const client = opts.trx ? { client: opts.trx as TransactionClientContract } : undefined
  const rows = await Members.query(client)
    .select('id')
    .where('team_id', teamId)
    .where('role_id', OWNER_ROLE_ID)
    .where('status', 'active')
    .exec()
  const ids = rows.map((r) => Number(r.id)).filter((x) => Number.isFinite(x))
  const excluded = opts.excludeUserId
  return excluded == null ? ids : ids.filter((x) => x !== excluded)
}

/**
 * 老板身份变更门禁（甲）：把档位改成／改成非老板只有**本店现任老板**能做。
 * 三条护栏缺一不可：
 *   ② 不许自降——否则现任老板一键就把自己踢出最高闸；
 *   ③ 降完店里至少留一名老板——老板是全系统唯一的任命来源，清空即无人能再任命。
 * 落在承载位而非 handler：判定与「谁是老板」同源，消费方只调用不重写。
 */
export async function assertOwnerRoleChange(
  actorId: number,
  teamId: number,
  targetMemberId: number | null,
  direction: 'appoint' | 'revoke',
): Promise<void> {
  if (!(await isTeamOwner(teamId, actorId))) {
    throw err.forbidden('仅本店现任老板可变更老板身份')
  }
  if (direction !== 'revoke') return
  if (targetMemberId != null && targetMemberId === actorId) throw err.badRequest('不能撤销自己的老板身份')
  if ((await listTeamOwnerIds(teamId)).length <= 1) throw err.badRequest('店里至少要保留一名老板')
}

/**
 * 全系统现任老板的成员行 id 去重集（任一 active 租户持老板档成员行）。
 * 用途＝建店时给所有现任老板一并播种本店老板档成员行，让「新开一家租户」不需要再补第二个老板的数据。
 */
export async function allOwnerUserIds(): Promise<number[]> {
  const ids = (await activeTeamRows()).map((s) => Number(s.id)).filter((x) => Number.isFinite(x))
  if (!ids.length) return []
  const rows = await Members.query()
    .select('id')
    .whereIn('team_id', ids)
    .where('role_id', OWNER_ROLE_ID)
    .where('status', 'active')
    .exec()
  return [...new Set(rows.map((r) => Number(r.id)).filter((x) => Number.isFinite(x)))]
}
