// admin-auth.ts — 登录鉴权域（从 AdminController.ts 拆分）
//
// 阶段 2 第 2 片（方案 §七「扫码后的分流判定」）：checkLoginQr 不再无条件按扫码人发 normal 会话，
// 而是按 openid 走 routeLoginByOpenid 三入口分流：
//   platform_admins → source=platform；members 1 条 → source=tenant；members N>1 → 选择租户页；
//   users(C 端) / 无身份 → forbidden（C 端会话不发 admin_sessions）。
//   平台身份优先由 routeLoginByOpenid 的判定顺序保证；会话始终绑定单租户（user_id=选中 members 行）。
// admin.selectTenant（选择租户签发会话）、admin.switchTenant（切租户重签且旧会话失效）。
import type { HttpContext } from '@adonisjs/core/http'
import crypto from 'node:crypto'

import { AdminLoginQrs, AdminSessions, Users, qRoles, qAdminLoginQrs, qAdminLoginQrsTrx, qAdminSessions } from '../services/lib/model-access.js'
import { personMemberRows, personMemberRowsByOpenid, usersRowOfActor } from '../services/lib/member-identity.js'

import { err, now, Actor, east8ToMs } from '../services/util.js'
import { configGet } from '../services/ConfigService.js'
import { audit } from '../services/audit.js'
import { listDevQuickUsers } from '../services/DevQuickUsersService.js'
import { canAccessAdminConsole, collectTeams, assertAdminConsoleAccess } from '../auth/admin-console.js'
import { getVisibleTeamIds } from '../auth/visible-teams.js'
import { ALL_PERMS } from '../utils/canon-rbac.js'
import { validateSchema } from '../validators/validate.js'
import { adminLogoutMessages, adminLogoutSchema, devQuickLoginMessages, devQuickLoginSchema } from '../validators/admin.js'
import { actionBody } from '../api/action-body.js'
import { ownerTeamIdsFromRows } from '../services/lib/owner-guard.js'
import { activeTeamIdsAmong } from '../services/lib/team-snapshot.js'
import { toPositiveInt } from '../utils/to-int.js'
import {
  routeLoginByOpenid, issueSessionForRoute,
  switchTenant as switchTenantSession,
  listTenantCandidates, resolveSessionProfile, resolveSelectKey,
  qrConfirmerOpenid,
} from '../auth/login-router.js'
import type { LoginRoute } from '../auth/login-router.js'

// ── 常量 ────────────────────────────────────────────────
const SESSION_TTL_DAYS = 7
const QR_CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

// ── 辅助函数 ────────────────────────────────────────────
// 可见店列表：伪 ctx 只带身份锚。`openid` 能拿到就带上——`auth_user.id` 在各登录腿
// 分别可能是 users.id ／ members.id ／ platform_admins.id，只有 openid 是跨域稳定锚
// （取锚口径见 auth/visible-teams.ts 与 services/member-resolution.ts）。
async function listAdminTeams(userId: number, openid?: string | null): Promise<unknown[]> {
  const memberEntries = await getVisibleTeamIds({ auth_user: { id: userId, openid: openid ?? undefined }, state: {} })
  return collectTeams(memberEntries)
}
function genQrCode(): string {
  const bytes = crypto.randomBytes(8)
  let s = ''
  for (let i = 0; i < 8; i++) s += QR_CODE_CHARS[(bytes[i] ?? 0) % QR_CODE_CHARS.length]
  return s
}
function addMinutesIso(minutes: number): string {
  const d = new Date(Date.now() + minutes * 60 * 1000 + 8 * 60 * 60 * 1000)
  return d.toISOString().replace('Z', '+08:00')
}
function addDaysIso(days: number): string {
  const d = new Date(Date.now() + days * 24 * 60 * 60 * 1000 + 8 * 60 * 60 * 1000)
  return d.toISOString().replace('Z', '+08:00')
}


/**
 * 当前登录者的权限点并集。
 *
 * 【身份锚】`openid` 能拿到就按它取全部身份行——调用点手里的 id 可能是 `users.id`
 *   （dev 登录腿）也可能是 `members.id`（身份域归一后的 ctx.auth_user），只有 openid 两者通用。
 *   老板判据仍走 owner-guard 的同一谓词（成员行老板档 ∩ 租户 active），不另写一份。
 */
async function resolveUserPermissions(userId: number, openid?: string | null): Promise<string[]> {
  const rows = openid ? await personMemberRowsByOpenid(openid) : await personMemberRows(userId)
  if ((await activeTeamIdsAmong(ownerTeamIdsFromRows(rows))).length) return [...ALL_PERMS]
  // 角色长在成员行上：该人全部在册身份行的 role_id 就是权限来源
  const roleIds = [...new Set(
    rows
      .filter((m) => m.status === 'active')
      .map((m) => Number(m.role_id))
      .filter((n) => Number.isFinite(n) && n > 0)
  )]
  if (!roleIds.length) return []
  const roles = await qRoles().whereIn('id', roleIds).exec()
  const perms = new Set<string>()
  for (const r of roles) {
    let p: string[]
    try { p = JSON.parse(r.permissions || '[]') } catch { p = [] }
    for (const x of p) perms.add(x)
  }
  return [...perms]
}

/** 旧 devQuickLogin 专用：按扫码确认人（users.id）发 normal 会话，行为保持不变。 */
async function issueSession(userId: number, deviceId: string): Promise<{ token: string; user: Record<string, unknown>; teams: unknown[]; permissions: string[] }> {
  const token = crypto.randomBytes(24).toString('hex')
  const nowStr = now()

  const session = await AdminSessions.create({
    token_hash: crypto.createHash('sha256').update(token).digest('hex'),
    user_id: userId,
    created_at: nowStr,
    expires_at: addDaysIso(SESSION_TTL_DAYS),
  })

  await audit(
    { user_id: userId },
    'admin.login',
    'admin_sessions',
    session.id,
    null,
    { expires_at: session.expires_at, device_id: deviceId, source: 'qr' },
  )

  const user = await Users.find(userId)
  const userOut = user
    ? {
        openid: user.id,
        nickname: user.nickname,
        display_name: user.display_name || '',
        avatar_url: user.avatar_url,
        phone: user.phone || '',
      }
    : { openid: userId }

  const teams = await listAdminTeams(userId, user?.openid)
  const permissions = await resolveUserPermissions(userId, user?.openid)

  return { token, user: userOut, teams, permissions }
}

/**
 * 分流会话：按 route 签发对应 source 的会话，出参
 * （token/user/teams/permissions）＋ source/team_id/readonly/scope（前端据此切双域视图）。
 * 需选择租户 / C 端 / 无身份返回 null（由调用方给选择器或拒绝）。
 */
async function issueRoutedSession(
  route: LoginRoute,
  deviceId: string,
): Promise<Record<string, unknown> | null> {
  const session = await issueSessionForRoute(route)
  if (!session) return null

  // profile 投影（平台档取 platform_admins / 租户档取 members 行）收在会话层，
  // controller 不直连模型（CP-06-A 结构债棘轮）；取不到时退回旧腿的最小投影。
  const userOut = (await resolveSessionProfile(route, session.user_id)) ?? { openid: session.user_id }

  await audit(
    { user_id: session.user_id },
    'admin.login',
    'admin_sessions',
    session.session_id,
    null,
    { expires_at: session.expires_at, device_id: deviceId, source: session.source, team_id: session.team_id },
  )

  return {
    token: session.token,
    source: session.source,
    team_id: session.team_id,
    readonly: session.readonly,
    scope: session.scope,
    expires_at: session.expires_at,
    user: userOut,
    teams: await listAdminTeams(session.user_id),
    permissions: await resolveUserPermissions(session.user_id),
  }
}

/** 后台品牌名：单一源＝canon.d/config.yaml 的 system.project_name，DB 有覆盖时以 DB 为准。 */
async function adminProjectName(): Promise<string> {
  const v = String((await configGet('system.project_name')) ?? '').trim()
  return v || '示例项目'
}

// ── 1. loginQr（公开，生成扫码登录码）────────────────────
export async function loginQr({ request, response }: HttpContext) {
  const body = actionBody(request)
  const deviceId = String(body.device_id || '').trim()
  if (!deviceId) throw err.badRequest('缺少设备标识 device_id')
  const code = genQrCode()
  const expiresAt = addMinutesIso(5)
  const nowStr = now()

  // 同设备重发票据：旧 pending 行失效与新票据落库同一事务，杜绝并发下两行并存的竞态。
  await AdminLoginQrs.transaction(async (trx) => {
    await qAdminLoginQrsTrx(trx)
      .where('device_id', deviceId)
      .where('status', 'pending')
      .delete()
    await AdminLoginQrs.create({
      code,
      device_id: deviceId,
      status: 'pending',
      user_id: null,
      created_at: nowStr,
      expires_at: expiresAt,
      consumed_at: null,
    }, { client: trx })
  })

  const env = process.env.NODE_ENV
  const data: Record<string, unknown> = {
    code,
    qr_text: `SYT-LOGIN:${code}`,
    expires_at: expiresAt,
    project_name: await adminProjectName(),
  }
  // 本地开发快捷登录名单：只列真实存在且在职的账号，由后端下发，前端不再硬编码。
  if (env === 'development' || env === 'test') data.dev_users = await listDevQuickUsers()

  response.status(200).json({ code: 0, msg: 'ok', data })
}

// ── 2. checkLoginQr（公开，轮询扫码登录状态；阶段 2 三入口分流）──
export async function checkLoginQr({ request, response }: HttpContext) {
  const body = actionBody(request)
  const code = String(body.code || '').trim().toUpperCase()
  const deviceId = String(body.device_id || '').trim()
  if (!code || !deviceId) throw err.badRequest('缺少参数')

  const rec = await qAdminLoginQrs().where('code', code).first()
  if (!rec) {
    return response.status(200).json({ code: 0, msg: 'ok', data: { status: 'invalid' } })
  }

  const nowMs = Date.now()

  const expMs = east8ToMs(rec.expires_at)
  if (rec.status === 'pending' && expMs !== null && expMs < nowMs) {
    rec.status = 'expired'
    await rec.save()
    return response.status(200).json({ code: 0, msg: 'ok', data: { status: 'expired' } })
  }
  if (rec.status === 'rejected') {
    return response.status(200).json({ code: 0, msg: 'ok', data: { status: 'rejected' } })
  }
  if (rec.status === 'confirmed' && rec.consumed_at) {
    return response.status(200).json({ code: 0, msg: 'ok', data: { status: 'invalid' } })
  }
  if (rec.status !== 'confirmed') {
    return response.status(200).json({ code: 0, msg: 'ok', data: { status: rec.status || 'pending' } })
  }

  if (rec.device_id !== deviceId) {
    return response.status(200).json({ code: 0, msg: 'ok', data: { status: 'other_device' } })
  }
  if (!rec.user_id) {
    return response.status(200).json({ code: 0, msg: 'ok', data: { status: 'forbidden' } })
  }

  // ── 阶段 2 分流：扫码确认人的 openid 决定进哪个后台 ──
  // 确认人 user_id 的取值域见 login-router.ts::qrConfirmerOpenid（persona 优先，兼容存量席位号）
  const route = await routeLoginByOpenid(await qrConfirmerOpenid(rec.user_id))

  if (route.kind === 'tenant_select') {
    // 多租户：不消费 QR（留作 select_key），返回选择页数据；会话由 admin.selectTenant 签发
    const candidates = await listTenantCandidates(route.candidates)
    return response.status(200).json({
      code: 0, msg: 'ok',
      data: { status: 'select_tenant', candidates, select_key: code },
    })
  }

  if (route.kind !== 'platform' && route.kind !== 'tenant_single') {
    // C 端用户 / 无身份：一律拒绝后台登录，且**不发 admin_sessions**
    return response.status(200).json({ code: 0, msg: 'ok', data: { status: 'forbidden' } })
  }

  // 租户后台准入：members 会话 + admin.login（§四），判据按角色 scope 收口
  if (route.kind === 'tenant_single' && !(await canAccessAdminConsole(route.member.id))) {
    return response.status(200).json({ code: 0, msg: 'ok', data: { status: 'forbidden' } })
  }

  const result = await issueRoutedSession(route, deviceId)
  if (!result) {
    return response.status(200).json({ code: 0, msg: 'ok', data: { status: 'forbidden' } })
  }
  rec.consumed_at = now()
  await rec.save()

  response.status(200).json({ code: 0, msg: 'ok', data: { status: 'ok', ...result } })
}

// ── 2.6 selectTenant（公开，多租户选择器提交）─────────────
/** 凭 checkLoginQr 返回的 select_key + 所选 team_id 签发绑定该租户的会话。 */
export async function selectTenant({ request, response }: HttpContext) {
  const body = actionBody(request)
  const key = String(body.select_key || '').trim().toUpperCase()
  const teamId = toPositiveInt(body.team_id)
  if (!key || teamId == null) throw err.badRequest('缺少参数')

  // 凭证校验 + 成员解析收在会话层（resolveSelectKey），controller 不建查询。
  const resolved = await resolveSelectKey(key, teamId)
  if (!resolved.ok) {
    if (resolved.reason === 'expired') throw err.badRequest('选择凭证已过期')
    if (resolved.reason === 'no_member') throw err.badRequest('该租户下无可用成员身份')
    throw err.badRequest('选择凭证已失效')
  }
  const { rec, member } = resolved
  await assertAdminConsoleAccess(member.id)

  const result = await issueRoutedSession(
    { kind: 'tenant_single', member },
    String(rec.device_id || 'select'),
  )
  if (!result) throw err.server('会话签发失败')

  rec.consumed_at = now()
  await rec.save()
  // 选择租户＝消费一次性扫码凭证，独立留痕（会话签发本身由 issueRoutedSession 另行审计）。
  await audit(
    { user_id: member.id },
    'admin.selectTenant',
    'admin_login_qrs',
    rec.id,
    { status: 'confirmed', consumed_at: null },
    { status: 'confirmed', consumed_at: rec.consumed_at, team_id: teamId },
  )
  return response.status(200).json({ code: 0, msg: 'ok', data: result })
}

// ── 2.7 switchTenant（凭 token 切租户，重签且旧会话失效）──
export async function switchTenant({ request, response }: HttpContext) {
  const body = actionBody(request)
  const token = String(body.token || '')
  const teamId = toPositiveInt(body.team_id)
  if (!token || teamId == null) throw err.badRequest('缺少参数')

  const session = await switchTenantSession(token, teamId)
  if (!session) throw err.forbidden('无法切换租户（会话无效或目标租户无身份）')

  return response.status(200).json({
    code: 0, msg: 'ok',
    data: {
      token: session.token,
      source: session.source,
      team_id: session.team_id,
      readonly: session.readonly,
      scope: session.scope,
      expires_at: session.expires_at,
    },
  })
}

// ── 2.5 devQuickLogin（dev-only，本地快捷登录）────────────
export async function devQuickLogin({ request, response }: HttpContext) {
  // 白名单放行（AUD-P5-3）：仅 development / test 显式允许；
  // production 或 NODE_ENV 缺失/漏配时一律 404（默认拒绝）。
  const env = process.env.NODE_ENV
  if (env !== 'development' && env !== 'test') {
    response.status(200).json({ code: 404, msg: 'action 不存在', data: null })
    return
  }

  const body = actionBody(request)
  const data = await validateSchema(devQuickLoginSchema, body, devQuickLoginMessages)
  const deviceId = String(data.device_id || 'dev-quick').trim() || 'dev-quick'

  // 新腿：按 openid 走与扫码同一套三入口分流（前端从 loginQr 的 dev_users 拿到的就是 openid）。
  const openid = String(data.openid || '').trim()
  if (openid) {
    const route = await routeLoginByOpenid(openid)
    if (route.kind === 'tenant_select') throw err.badRequest('该账号归属多个租户，请用扫码登录选择租户')
    if (route.kind !== 'platform' && route.kind !== 'tenant_single') throw err.forbidden('该微信账号无后台登录权限')
    if (route.kind === 'tenant_single' && !(await canAccessAdminConsole(route.member.id))) {
      throw err.forbidden('该账号无后台准入权限')
    }
    const routed = await issueRoutedSession(route, deviceId)
    if (!routed) throw err.forbidden('会话签发失败')
    response.status(200).json({ code: 0, msg: 'ok', data: routed })
    return
  }

  // 旧腿：users.id（存量测试与脚本仍用它，行为不变）。
  const userId = data.user_id as number | undefined
  if (userId == null) throw err.badRequest('缺少 user_id 或 openid')

  const user = await Users.find(userId)
  if (!user || user.status !== 'active') throw err.notFound('dev 用户不存在或已停用')

  // 准入判定收 actor：userId 是 users.id，与 members.id 取值域重叠，须连 openid 一起给
  await assertAdminConsoleAccess({ id: userId, openid: user.openid })

  const result = await issueSession(userId, deviceId)
  response.status(200).json({ code: 0, msg: 'ok', data: result })
}

// ── 3. me（需 auth）────────────────────────────────────
export async function me({ response, auth_user }: HttpContext & { auth_user: Actor }) {
  // 【身份域归一】auth_extract_middleware 对该微信有租户席位的会话注入的是 **Members 行**
  //   （`.id` = members.id），平台账号会话注入 PlatformAdmins 行。两者都不是 users 行，
  //   故先按 openid 回查 users（legacy 腿同源）；查不到时直接用 actor 自身投影，
  //   否则平台/租户席位会话会显示「未登录」。
  const user = await usersRowOfActor(auth_user)
  const actor = auth_user as Actor & {
    nickname?: string | null
    display_name?: string | null
    avatar_url?: string | null
    phone?: string | null
  }
  const profile = user
    ? {
        openid: user.id,
        nickname: user.nickname,
        display_name: user.display_name || '',
        avatar_url: user.avatar_url,
        phone: user.phone || '',
      }
    : actor && (actor.display_name || actor.nickname)
      ? {
          openid: actor.id,
          nickname: actor.nickname || '',
          display_name: actor.display_name || '',
          avatar_url: actor.avatar_url ?? null,
          phone: actor.phone || '',
        }
      : null

  const teams = await listAdminTeams(auth_user.id, auth_user.openid)

  response.status(200).json({
    code: 0,
    msg: 'ok',
    data: {
      user: profile,
      teams,
      permissions: await resolveUserPermissions(auth_user.id, auth_user.openid),
      project_name: await adminProjectName(),
    },
  })
}

// ── 4. logout（需 auth）─────────────────────────────────
export async function logout({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // 契约接线：本 action 的 schema 在此有运行期消费方（对象载荷下全放行，非对象载荷 400）
  await validateSchema(adminLogoutSchema, body, adminLogoutMessages)
  const token = String(body.token || '')

  if (token) {
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
    const session = await qAdminSessions()
      .where('token_hash', tokenHash)
      .first()
    if (session) {
      if (session.user_id !== auth_user.id) throw err.forbidden('仅可登出当前会话')
      const before = {
        token_id: session.id,
        token_prefix: `${String(session.token_hash ?? '').slice(0, 8)}…`,
        expires_at: session.expires_at,
      }
      await session.delete()
      await audit(
        { user_id: auth_user.id },
        'admin.logout',
        'admin_sessions',
        session.id,
        before,
        null,
      )
    }
  }

  response.status(200).json({ code: 0, msg: 'ok', data: { ok: true } })
}
