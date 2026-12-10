// UserRoleController.ts — 人-角色授权管理（角色长在成员行上）
// 3 个 handler: userRole.byUser / userRole.grant / userRole.revoke
// 权限：role.manage（平台级，默认老板）
//
// 【口径】一个（人, 租户）只有一行成员身份行，一行只带一个角色 ⇒ 「授予某角色」＝
//   把该人在该租户的身份行的 `role_id` 改成那一档；撤销＝改回 null。
//   本面不新建身份行——入伙走邀请／加入那条腿，授权只改角色。
//   出参的 `grants` 一条＝一个租户的授权（与旧的「一行授权带 team_ids 数组」等价，
//   只是作用域从数组收成一行，因为成员行本身就有租户归属）。
import type { HttpContext } from '@adonisjs/core/http'
import { Roles, qRoles } from '../services/lib/model-access.js'
import { err, now } from '../services/util.js'
import { audit } from '../services/audit.js'
import { auditSnapshot } from '../services/lib/audit-snapshot.js'
import { RoleTransformer } from '../transformers/index.js'
import { actionBody } from '../api/action-body.js'
import { isAnyTeamOwner } from '../services/lib/owner-guard.js'
import { personMemberRows, sessionActorMemberRows } from '../services/lib/member-identity.js'

const SENSITIVE_PERMS = ['admin.login', 'backup.manage', 'region.manage', 'role.manage', 'member.manage']

/** 授权视图的逐键投影（grants 一条＝一个租户内的一行身份行） */
async function projectGrants(memberId: number) {
  const rows = await personMemberRows(memberId)
  const roleIds = [...new Set(rows.map((m) => Number(m.role_id)).filter((n) => Number.isFinite(n) && n > 0))]
  const roles = roleIds.length ? await qRoles().whereIn('id', roleIds).exec() : []
  const roleMap = Object.fromEntries(roles.map((r) => [r.id, r]))
  return rows.map((m) => {
    const role = m.role_id != null ? roleMap[Number(m.role_id)] : undefined
    return {
      id: Number(m.id),
      user_id: Number(m.id),
      role_id: m.role_id != null ? Number(m.role_id) : null,
      team_ids: m.team_id != null ? [Number(m.team_id)] : [],
      granted_by: m.invited_by != null ? Number(m.invited_by) : null,
      created_at: m.created_at,
      updated_at: m.updated_at,
      role: role ? RoleTransformer.item(role) : null,
    }
  })
}

// ── byUser ──
export async function byUser(ctx: HttpContext) {
  const body = actionBody(ctx.request)
  const userId = Number(body.user_id)
  if (!userId) throw err.badRequest('缺少用户 ID')

  ctx.response.status(200).json({ code: 0, msg: 'ok', data: { grants: await projectGrants(userId) } })
}

// ── grant ──
export async function grant(ctx: HttpContext & { auth_user: { id: number; openid: string } }) {
  const body = actionBody(ctx.request)
  const userId = Number(body.user_id)
  const roleId = Number(body.role_id)
  if (!userId) throw err.badRequest('缺少用户 ID')
  if (!roleId) throw err.badRequest('缺少角色 ID')

  const targetRows = await personMemberRows(userId)
  if (!targetRows.length) throw err.notFound('用户不存在')

  const role = await Roles.find(roleId)
  if (!role) throw err.notFound('角色不存在')
  if ((role.builtin as boolean | string) === 'owner') throw err.badRequest('老板角色不可通过授权授予')

  // SEC-5：含敏感权限点的角色须老板身份
  const rolePerms = Array.isArray(role.permissions)
    ? role.permissions
    : (typeof role.permissions === 'string' ? JSON.parse(role.permissions || '[]') : [])
  if (rolePerms.some((p: string) => SENSITIVE_PERMS.includes(p))) {
    if (!(await isAnyTeamOwner(ctx.auth_user))) {
      throw err.forbidden('含敏感权限点的角色（登录/备份/区域/角色/成员管理）仅老板可授予')
    }
  }

  // 授权店铺范围：缺省＝该人全部在册租户；显式传则过滤为操作者本人的租户
  // 【身份域】`auth_user.id` 在无席位时属 users.id 空间，禁当 members.id 用；按 openid 锚取本人成员行。
  const actorRows = await sessionActorMemberRows(ctx.auth_user)
  const actorTeamIds = new Set(
    actorRows.filter((m) => m.status === 'active').map((m) => Number(m.team_id))
  )
  let targetTeamIds: number[] = targetRows
    .filter((m) => m.status === 'active')
    .map((m) => Number(m.team_id))
  if (Array.isArray(body.team_ids)) {
    targetTeamIds = (body.team_ids as number[])
      .map((id) => Number(id))
      .filter((id) => actorTeamIds.has(id))
  }

  const nowStr = now()
  let changed = 0
  for (const row of targetRows) {
    if (row.status !== 'active') continue
    if (!targetTeamIds.includes(Number(row.team_id))) continue
    if (Number(row.role_id) === roleId) continue
    const before = auditSnapshot(row)
    row.role_id = roleId
    row.updated_at = nowStr
    await row.save()
    await audit({ user_id: ctx.auth_user.id }, 'userRole.grant', 'members', Number(row.id), before, auditSnapshot(row))
    changed += 1
  }
  if (!changed) throw err.notFound('无可授权的在册成员')

  ctx.response.status(200).json({ code: 0, msg: 'ok', data: { grant_id: roleId, updated: true } })
}

// ── revoke ──
export async function revoke(ctx: HttpContext & { auth_user: { id: number; openid: string } }) {
  const body = actionBody(ctx.request)
  const userId = Number(body.user_id)
  const roleId = Number(body.role_id)
  if (!userId || !roleId) throw err.badRequest('缺少 user_id 或 role_id')

  const rows = await personMemberRows(userId)
  const hits = rows.filter((m) => Number(m.role_id) === roleId)
  if (!hits.length) throw err.notFound('该授权不存在')

  const nowStr = now()
  let revokedId = 0
  for (const row of hits) {
    const before = auditSnapshot(row)
    row.role_id = null
    row.updated_at = nowStr
    await row.save()
    await audit({ user_id: ctx.auth_user.id }, 'userRole.revoke', 'members', Number(row.id), before, auditSnapshot(row))
    revokedId = Number(row.id)
  }
  ctx.response.status(200).json({ code: 0, msg: 'ok', data: { revoked: revokedId } })
}
