// app/auth/team-access.ts — 鉴权子模块（租户访问白名单 + 租户文档/成员行读取）
// 依赖方向：
//   - 顶层 import：extract（requireUser，叶子层）、Teams/Members Models、
//     services/lib/owner-guard（店主判据单源，本文件不自定义 owner）、
//     services/lib/team-snapshot（`teams` 进程内 TTL 袋；只服务「挑活店 id」那一枚读腿）
//   - 惰性 import（函数体内）：rbac（getEffectivePerms）、member-resolution 的预取读源
//     —— 循环依赖，须惰性加载
//
// 【身份锚】`ctx.auth_user` 按会话来源注入**不同模型实例**（PlatformAdmins／Members／Users），
//   三者 `.id` 不属同一 id 空间，故本文件所有「当前登录者的成员行」一律走
//   `actorActiveMemberRowForTeam` / `actorRevokedInTeam`（openid 优先、无 openid 退回 id 锚），
//   禁把 `auth_user.id` 直接当 `members.id` 传给 `getMember`。`getMemberDoc(memberId, …)`
//   只服务「手里确实是 members.id」的调用。

import { err } from '../services/util.js'
import type { AuthCtx } from './scope.js'

import { ALL_PERMS } from '../utils/canon-rbac.js'
import { toPositiveInt } from '../utils/to-int.js'
import { requireUser } from './extract.js'
import Teams from '../models/Teams.js'
import Members from '../models/Members.js'
import {
  getMember as _getMember,
  actorActiveMemberRowForTeam,
  actorMemberRowsForRequest,
  actorRevokedInTeam,
} from '../services/member-resolution.js'
import { isActiveOwnerMember, ownerTeamIdsFromRows } from '../services/lib/owner-guard.js'
import { tenantRoleKeyOf } from '../services/lib/member-identity.js'
import { teamRowsByIds, activeTeamIdsAmong } from '../services/lib/team-snapshot.js'

/** 读取租户文档（不存在/异常 → null）
 *  P2-13 软删 scope：鉴权层须见任意状态店铺（含已删，restore/del 前置校验依赖），
 *  与 P2-13 前 `Teams.find()` 无过滤语义一致；handler 内自有 status 复查。 */
export async function getTeamDoc(teamId: number): Promise<Teams | null> {
  return await Teams.withTrashed(Teams.query()).where('id', teamId).first()
}

/** 读取某人在某租户的 active 成员行（无 → null）
 *  收口：调 member-resolution 公共服务（status 默认 'active'）。 */
export async function getMemberDoc(memberId: number, teamId: number): Promise<Members | null> {
  return await _getMember(teamId, memberId)
}

/**
 * 按租户判定：在本租户持 active 老板档成员行即 400。
 */
export async function assertNotOwner(
  ctx: AuthCtx,
  teamId: number,
  label: string = '老板不参与该操作'
): Promise<void> {
  const actor = ctx.auth_user
  if (actor?.id == null && !actor?.openid) return
  if (ctx.state?.team && ctx.state.team.id === teamId) {
    if (ctx.state.role === 'owner') throw err.badRequest(label)
  }
  const member = await actorActiveMemberRowForTeam(ctx, actor, teamId)
  if (isActiveOwnerMember(member)) throw err.badRequest(label)
}

/**
 * 要求租户访问权：
 *  1. 租户存在且 active
 *  2. 本人持该租户的 active 成员行（在册是权限生效的唯一前提——角色就长在那一行上）
 * 注入 ctx.state.teamId / ctx.state.role / ctx.state.perms / ctx.state.team / ctx.state.member
 *
 * 数据依赖：rbac.getEffectivePerms（惰性 import 打破循环）
 */
export async function requireTeamAccess(
  ctx: AuthCtx,
  teamId: number
): Promise<{ role: string; team: Teams; member: Members | null; perms: string[] }> {
  const actor = (await requireUser(ctx))

  if (!teamId) throw err.badRequest('缺少店铺 ID')

  const team = await getTeamDoc(teamId)
  if (!team) throw err.notFound('店铺不存在')
  if (team.status !== 'active') {
    throw err.forbidden(team.status === 'deleted' ? '店铺已删除' : '店铺已停用')
  }

  const member = await actorActiveMemberRowForTeam(ctx, actor, teamId)
  let perms: string[]
  let role: string

  if (isActiveOwnerMember(member)) {
    perms = [...ALL_PERMS]
    role = 'owner'
  } else if (member) {
    // 惰性 import rbac 打破 team-access ↔ rbac 循环
    const { getEffectivePerms } = await import('./rbac.js')
    perms = await getEffectivePerms(ctx, teamId, member)
    role = tenantRoleKeyOf(member.role_id) ?? 'staff'
  } else {
    //  权限审计 AUD-P0-2：成员资格已失效（曾加入后被移除/离职）者给出专门文案。
    // 从未加入过的人与已失效者在门禁上同判——角色长在成员行上，没有行就没有权限点。
    if (await actorRevokedInTeam(ctx, actor, teamId)) {
      throw err.forbidden('成员资格已失效，无权访问该店铺')
    }
    throw err.forbidden('无权访问该店铺')
  }

  // 注入 ctx.state（后续 scopedWhere / Controller 使用）
  ctx.state = ctx.state || {}
  ctx.state.teamId = teamId
  ctx.state.role = role
  ctx.state.perms = perms
  ctx.state.team = team
  ctx.state.member = member

  return { role, team, member, perms }
}

/** requireTeamAccess 别名（组织运营类接口用） */
export const requireShopTeam = requireTeamAccess

/**
 * 默认租户解析：
 *   ① 显式传 team_id：必须可见（否则 403）；非默认店须老板/店长切换资格
 *      （否则 403）——禁止「过检 A 店、handler 实际用 B 店」的两套口径。
 *   ② 未传 team_id：会话身份行所属租户可见 → 用它；该租户缺失/不可见 → 仅当唯一可见店时
 *      回退（无歧义）；多店要求显式指定。
 * 「会话身份行所属租户」＝ `members.id` 那一行的 team_id——成员行即租户绑定，没有另设的主店列。
 */
export async function requirePrimaryShopTeam(
  ctx: AuthCtx,
  data: Record<string, unknown> = {}
): Promise<{ role: string; team: Teams; member: Members | null; perms: string[] }> {
  const actor = await requireUser(ctx)

  // 惰性 import visible-teams
  const { getVisibleTeamIds } = await import('./visible-teams.js')
  const visible = await getVisibleTeamIds(ctx)

  // 补充本人任老板的店（判据单源＝成员行老板档 + active ∩ 活店）；
  // 取行改走 openid 锚（`auth_user.id` 在 B 端登录腿是 users.id，不能当 members.id 用）
  const rows = await actorMemberRowsForRequest(ctx, actor)
  const ownedIds = await activeTeamIdsAmong(ownerTeamIdsFromRows(rows))

  const ids = [...new Set([...visible.map((v) => v.team_id).filter(Boolean), ...ownedIds])]
  if (!ids.length) throw err.forbidden('暂无可用店铺')

  // 冻结层接袋：本腿只做「在可读集里挑出活店的 id」，消费面全部是 `.map(s => s.id)`。
  // 数据源走 `team-snapshot` 的 TTL 袋，判定逻辑不变；谓词等价由
  // `server/tests/team_snapshot_ttl.spec.ts` 与守卫 G-SS-12 双向钉住。
  // 顺序口径＝袋按 `id` 升序返回，与 Lucid 无 `ORDER BY` 时的 InnoDB 主键序同形。
  // 同文件另一枚按主键单读腿 `getTeamDoc()` **刻意不接**：它带 `withTrashed` 语义（del/restore 前置校验）。
  const snapshotRows = await teamRowsByIds(ids.map((n) => Number(n)))
  const shopIds = snapshotRows.filter((r) => r.status === 'active').map((r) => Number(r.id))
  if (!shopIds.length) throw err.forbidden('暂无可用店铺')

  // 主店：会话身份行所属租户 → 该行可见就用它；否则首个可见店（仅作显式店比对口径）。
  // `auth_user.id` 恰是 `members.id` 时（租户会话）直接命中；B 端登录腿的 id 属 users 空间、
  // 命中不了，退到该微信身份的首个 active 行——与登录腿 `firstActiveMemberRowByOpenid` 同一落点口径。
  const selfRow =
    rows.find((r) => Number(r.id) === Number(actor?.id ?? 0)) ??
    rows.find((r) => r.status === 'active') ??
    null
  // 0＝无归属租户（占位行／身份行已不存在）；0 恒不在 shopIds 里，等价于「主店缺失」分支。
  const primaryId = selfRow?.team_id != null ? Number(selfRow.team_id) : 0
  const targetId = shopIds.includes(primaryId) ? primaryId : (shopIds[0] as number)

  // 容错：`team_id: "1"`（数字字符串）→ toPositiveInt 收为 1
  const requestedId = toPositiveInt(data.team_id)
  if (requestedId) {
    if (!shopIds.includes(requestedId)) throw err.forbidden('无权访问该店铺')
    if (requestedId !== targetId) {
      // 跨店切换限店主/店长；不满足一律 403，禁静默回退主店（越权窗口）。
      const visMember = visible.find((v) => v.team_id === requestedId)
      const isOwner = ownedIds.includes(requestedId) || (visMember && visMember.role === 'owner')
      if (!(isOwner || (visMember && visMember.role === 'manager'))) {
        throw err.forbidden('无权切换到该店铺')
      }
    }
    return requireShopTeam(ctx, requestedId)
  }

  if (shopIds.includes(primaryId)) return requireShopTeam(ctx, primaryId)
  if (shopIds.length === 1) return requireShopTeam(ctx, shopIds[0] as number)
  throw err.badRequest('存在多家店铺，请指定 team_id')
}

/**
 * U-P1-12：controller 业务 teamId 的单一权威入口。
 * 以 body.team_id 现场过 requireTeamAccess（归属/状态/撤权全量断言）后返回，
 * 杜绝「各 controller 自备 getTeam 只校验形态不校验归属」的旁路面。
 */
export async function resolveAuthorizedTeamId(
  ctx: AuthCtx,
  teamId: number | null | undefined
): Promise<number> {
  if (!teamId) throw err.badRequest('缺少店铺 ID')
  await requireTeamAccess(ctx, teamId)
  return teamId
}

/** 要求店铺 owner 角色（基于成员记录；仅适用于 active 店铺） */
export async function requireOwner(ctx: AuthCtx, teamId: number): Promise<string> {
  const { role } = await requireTeamAccess(ctx, teamId)
  if (role !== 'owner') throw err.forbidden('仅老板可执行该操作')
  return role
}

/** 要求店铺 owner（成员表 active owner 行；可操作任意状态店铺——含停用/软删店的 restore/del） */
export async function requireOwnedTeam(ctx: AuthCtx, teamId: number): Promise<Teams> {
  const actor = await requireUser(ctx)
  if (!teamId) throw err.badRequest('缺少店铺 ID')

  const team = await getTeamDoc(teamId)
  if (!team) throw err.notFound('店铺不存在')
  const member = await actorActiveMemberRowForTeam(ctx, actor, teamId)
  if (!isActiveOwnerMember(member)) throw err.forbidden('仅老板可执行该操作')

  ctx.state = ctx.state || {}
  ctx.state.team = team
  ctx.state.teamId = teamId
  return team
}
