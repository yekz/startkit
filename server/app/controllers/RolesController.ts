// RolesController.ts — Phase 3c
// 平台级角色库 CRUD（auth: anyperm role.manage）
import type { HttpContext } from '@adonisjs/core/http'
import { Roles, qRoles, qMembers, qPlatformAdmins } from '../services/lib/model-access.js'
import { err, now } from '../services/util.js'
import { audit } from '../services/audit.js'
import { auditSnapshot } from '../services/lib/audit-snapshot.js'
import { CAP } from '../services/lib/limits.js'
import { requireAnyPerm } from '../auth/rbac.js'
import { validateSchema } from '../validators/validate.js'
import { createRoleSchema, createRoleMessages, updateRoleSchema, updateRoleMessages, assertPermValues } from '../validators/roles.js'
import { RoleTransformer } from '../transformers/index.js'
import { actionBody } from '../api/action-body.js'
import { platformSessionPerms } from '../auth/login-router.js'

type RoleScope = 'platform' | 'tenant'

/** 当前请求的角色库作用域：平台会话看 platform，租户会话（含代管）看 tenant。 */
function roleScopeOf(ctx: HttpContext): RoleScope {
  const slot = ctx as unknown as { admin_session?: { source?: string } | null }
  return slot.admin_session?.source === 'platform' ? 'platform' : 'tenant'
}

/** 租户模式下统计授权人数用的租户：优先席位行，其次会话绑定。 */
function currentTeamId(ctx: HttpContext): number | null {
  const slot = ctx as unknown as {
    auth_user?: { team_id?: number | null } | null
    admin_session?: { teamId?: number | null } | null
  }
  const raw = Number(slot.auth_user?.team_id ?? slot.admin_session?.teamId ?? 0)
  return Number.isFinite(raw) && raw > 0 ? raw : null
}

/** 角色管理权限：租户 role.manage；平台账号持 platform.config.manage 亦可（平台域无 role.manage）。 */
async function requireRoleManage(ctx: HttpContext, auth_user: { id: number }): Promise<void> {
  const platformGranted = await platformSessionPerms(ctx)
  if (platformGranted) {
    if (!platformGranted.includes('platform.config.manage')) throw err.forbidden('无权限执行该操作（platform.config.manage）')
    return
  }
  await requireAnyPerm({ auth_user, state: {} }, ['role.manage', 'platform.config.manage'])
}

/** 权限点必须与角色作用域一致：tenant 只收租户权限，platform 只收 platform.*。 */
function assertPermScope(perms: string[], scope: RoleScope): void {
  for (const perm of perms) {
    const isPlatformPerm = perm.startsWith('platform.')
    if (scope === 'platform' && !isPlatformPerm) {
      throw err.badRequest('平台角色只能授予 platform.* 权限')
    }
    if (scope === 'tenant' && isPlatformPerm) {
      throw err.badRequest('租户角色不能授予平台权限')
    }
  }
}

// ── list ────────────────────────────────────────────────
export async function list(ctx: HttpContext & { auth_user: { id: number } }) {
  const { response, auth_user } = ctx
  await requireRoleManage(ctx, auth_user)
  const scope = roleScopeOf(ctx)
  // 作用域隔离：租户模式只列 tenant 模板，平台模式只列 platform 角色；C 端档永不出现在后台。
  const roles = await qRoles().where('scope', scope).orderBy('id', 'asc').limit(CAP.ROLE_LIST)
  // grant_count＝持有该角色的账号行数：租户档数本租户成员行，平台档数平台账号行。
  const countMap: Record<number, number> = {}
  if (scope === 'platform') {
    const adminRows = await qPlatformAdmins().select('role_id').limit(CAP.BULK_SCAN)
    for (const a of adminRows) {
      const rid = Number(a.role_id)
      if (!Number.isFinite(rid)) continue
      countMap[rid] = (countMap[rid] || 0) + 1
    }
  } else {
    const teamId = currentTeamId(ctx)
    const memberQuery = qMembers().select('role_id').where('status', 'active').limit(CAP.BULK_SCAN)
    if (teamId != null) memberQuery.where('team_id', teamId)
    const memberRows = await memberQuery
    for (const m of memberRows) {
      const rid = Number(m.role_id)
      if (!Number.isFinite(rid)) continue
      countMap[rid] = (countMap[rid] || 0) + 1
    }
  }
  const rolesWithCount = RoleTransformer.collection(roles.map(r => {
    // grant_count 注入 model 临时属性
    ;(r as Roles & { grant_count?: number }).grant_count = countMap[r.id] || 0
    return r
  }))
  return response.status(200).json({ code: 0, msg: 'ok', data: { roles: rolesWithCount } })
}

// ── create ──────────────────────────────────────────────
export async function create(ctx: HttpContext & { auth_user: { id: number; openid: string } }) {
  const { request, response, auth_user } = ctx
  await requireRoleManage(ctx, auth_user)
  const scope = roleScopeOf(ctx)
  const body = actionBody(request)
  // P2-22：入参形态校验走 Vine（错误码 400 与旧手写一致）
  const data = await validateSchema(createRoleSchema, body, createRoleMessages)
  const name = data.name as string

  const dup = await qRoles().where('scope', scope).where('name', name).first()
  if (dup) throw err.badRequest('角色名已存在')

  // 权限点值域闸＝validators/roles.ts::assertPermValues（canon 清单外的值一律中文 400）；
  //   非数组按既有口径回落 '[]'，保留该宽容面。
  const permissions = Array.isArray(data.permissions) ? assertPermValues(data.permissions) : '[]'
  assertPermScope(JSON.parse(permissions) as string[], scope)
  const role = await Roles.create({
    name,
    scope,
    permissions,
    // 内置角色只由迁移播种，建角色腿恒非内置；描述列由数据侧维护
    builtin: false,
    desc: null,
    // M5 INTEGER 化：身份字段写 users.id（同表 audit 早已用 auth_user.id，口径统一）。
    created_by: auth_user.id,
    created_at: now(),
    updated_at: now(),
    version: 1, // 乐观锁初始版本
  })

  await audit({ user_id: auth_user.id }, 'role.create', 'roles', role.id, null, auditSnapshot(role))
  return response.status(200).json({ code: 0, msg: 'ok', data: { role_id: role.id, role: RoleTransformer.item(role) } })
}

// ── update ──────────────────────────────────────────────
export async function update(ctx: HttpContext & { auth_user: { id: number } }) {
  const { params, request, response, auth_user } = ctx
  await requireRoleManage(ctx, auth_user)
  const roleId = Number(params.id)
  if (!Number.isInteger(roleId) || roleId < 1) throw err.badRequest('无效角色 ID')
  const body = actionBody(request)

  const role = await Roles.find(roleId)
  if (!role || (role.scope ?? '') !== roleScopeOf(ctx)) throw err.notFound('角色不存在')
  if (role.builtin) throw err.badRequest('内置角色不可修改')

  // L-01：乐观锁——更新必须携带 version；先读后写双重校验
  // P2-22：version 结构校验走 Vine（错误码 400 与旧手写一致）
  const data = await validateSchema(updateRoleSchema, body, updateRoleMessages)
  const incomingVersion = Number(data.version)
  const currentVersion = Number(role.version) || 1
  if (currentVersion !== incomingVersion) {
    // 409 Conflict — 版本不符
    const ApiError = err.conflict('该角色已被他人修改，请刷新后重试')
    throw ApiError
  }

  const before = auditSnapshot(role)
  if (typeof data.name === 'string' && data.name.trim()) role.name = data.name.trim()
  if (Array.isArray(data.permissions)) {
    const next = assertPermValues(data.permissions)
    assertPermScope(JSON.parse(next) as string[], roleScopeOf(ctx))
    role.permissions = next
  }
  role.version = currentVersion + 1
  role.updated_at = now()
  await role.save()

  await audit({ user_id: auth_user.id }, 'role.update', 'roles', roleId, before, auditSnapshot(role))
  return response.status(200).json({ code: 0, msg: 'ok', data: { role_id: roleId } })
}

// ── del ──────────────────────────────────────────────────
export async function del(ctx: HttpContext & { auth_user: { id: number } }) {
  const { params, response, auth_user } = ctx
  await requireRoleManage(ctx, auth_user)
  const roleId = Number(params.id)
  if (!Number.isInteger(roleId) || roleId < 1) throw err.badRequest('无效角色 ID')

  const role = await Roles.find(roleId)
  if (!role || (role.scope ?? '') !== roleScopeOf(ctx)) throw err.notFound('角色不存在')
  if (role.builtin) throw err.badRequest('内置角色不可删除')

  const before = auditSnapshot(role)
  await role.delete()
  await audit({ user_id: auth_user.id }, 'role.delete', 'roles', roleId, before, null)
  return response.status(200).json({ code: 0, msg: 'ok', data: { role_id: roleId } })
}
