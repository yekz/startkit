// app/auth/login-router.ts — 登录三入口分流 + 会话签发/切换/解析
//
// 扫码后的分流判定：
//   openid
//    ├─ 命中 platform_admins ──→ 平台会话（admin_sessions.source=platform）
//    ├─ 命中 members 1 条 ─────→ 租户会话（source=tenant，team_id 即该条）
//    ├─ 命中 members N>1 条 ───→ 选择租户页 ──→ 租户会话（team_id 由所选决定）
//    └─ 命中 users ───────────→ C 端会话（不发 admin_sessions）
//
// 三条硬口径：
//   ① 平台身份优先：同一 openid 既属平台又属租户时先命中 platform_admins（界面提示「当前为平台视角」）；
//   ② 会话始终绑定单租户：`admin_sessions.user_id` 指向**选中的那条 members 行**，
//      该行的 team_id 即会话的租户绑定（不新增列，方案 §七「字段已存在，只需补齐取值与判定」）；
//   ③ 切换租户＝重选 + 重签 token（替换会话即失效），不存在一次登录跨租户的 token。
//
// C 端会话是「独立 token」：用 HMAC 自描述签名，不落 admin_sessions。
import crypto from 'node:crypto'
import { isExpired } from '../services/InvitationService.js'
import AdminSessions from '../models/AdminSessions.js'
import ImpersonationSessions from '../models/ImpersonationSessions.js'
import AdminLoginQrs from '../models/AdminLoginQrs.js'
import Members from '../models/Members.js'
import PlatformAdmins from '../models/PlatformAdmins.js'
import Users from '../models/Users.js'
import Roles from '../models/Roles.js'
import Teams from '../models/Teams.js'
import { east8ToMs, err, now } from '../services/util.js'
import { DEV_FALLBACK_C_SESSION_SECRET } from '../services/lib/startup-guard.js'

// ── 会话来源（admin_sessions.source 的取值收口在本文件，禁在别处散写字面量） ──
export const SESSION_SOURCE = {
  platform: 'platform',
  tenant: 'tenant',
  impersonation: 'impersonation',
  /** 兼容既有登录腿（小程序 auth.login / inviteLogin）签发的会话 */
  legacy: 'normal',
} as const
export type AdminSessionSource = (typeof SESSION_SOURCE)[keyof typeof SESSION_SOURCE]

const SESSION_TTL_DAYS = 7

/** admin_sessions.source 的平台/租户/只读三档（本片新增的判定面）。 */
export function isSaasSessionSource(source: string): boolean {
  return source === SESSION_SOURCE.platform
    || source === SESSION_SOURCE.tenant
    || source === SESSION_SOURCE.impersonation
}

// ── 分流决策 ──────────────────────────────────────────────────

export type LoginRoute =
  | { kind: 'platform'; admin: PlatformAdmins }
  | { kind: 'tenant_single'; member: Members }
  | { kind: 'tenant_select'; candidates: Members[] }
  | { kind: 'c_end'; user: Users }
  | { kind: 'none' }

export interface RouteInput {
  platformAdmin?: PlatformAdmins | null
  /** 该 openid 名下的成员行（调用方已过滤 status=active，按 id 升序） */
  memberRows: readonly Members[]
  cEndUser?: Users | null
}

/**
 * 纯决策函数（无 DB）：按 §七 判定顺序给出分流结果。
 * 平台优先 → members 单条 → members 多条（选择器）→ users（C 端）→ 无身份。
 */
export function decideLoginRoute(input: RouteInput): LoginRoute {
  if (input.platformAdmin) return { kind: 'platform', admin: input.platformAdmin }
  const rows = input.memberRows
  const first = rows[0]
  if (rows.length === 1 && first) return { kind: 'tenant_single', member: first }
  if (rows.length > 1) return { kind: 'tenant_select', candidates: [...rows] }
  if (input.cEndUser) return { kind: 'c_end', user: input.cEndUser }
  return { kind: 'none' }
}

/** 按 openid 查三张账号表，交给纯决策函数。平台身份优先由 decideLoginRoute 保证。 */
export async function routeLoginByOpenid(
  openid: string | null | undefined,
): Promise<LoginRoute> {
  if (!openid) return { kind: 'none' }
  const platformAdmin = await PlatformAdmins.query()
    .where('openid', openid).where('status', 'active').first()
  const memberRows = await Members.query()
    .where('openid', openid).where('status', 'active').orderBy('id', 'asc').exec()
  const cEndUser = await Users.query()
    .where('openid', openid).where('status', 'active').first()
  return decideLoginRoute({ platformAdmin, memberRows, cEndUser })
}

/** 多租户选择器：取该 openid 在指定租户下的 active 成员行；不存在/已停用返回 null。 */
export async function selectTenantMember(
  openid: string | null | undefined,
  teamId: number,
): Promise<Members | null> {
  if (!openid || !Number.isFinite(teamId) || teamId <= 0) return null
  return await Members.query()
    .where('openid', openid)
    .where('team_id', teamId)
    .where('status', 'active')
    .first()
}

/**
 * 登录码确认人 `admin_login_qrs.user_id` → openid（领取票据分流用）。
 *
 * 该列取值域＝**persona（users.id）**：`auth.confirmLoginQr` 写入时已还原到 users.id
 * （有席位的确认人 auth_user 是 members.id，不能直接落库）。这里保留 members 回退，
 * 仅为兼容身份域归一（2026-11-07）上线前写下的存量登录码行——那些行落的是席位号。
 */
export async function qrConfirmerOpenid(userId: number | null | undefined): Promise<string | null> {
  const id = Number(userId ?? 0)
  if (!Number.isFinite(id) || id <= 0) return null
  const user = await Users.find(id)
  if (user?.openid) return String(user.openid)
  const seat = await Members.find(id)
  return seat?.openid ? String(seat.openid) : null
}

// ── 会话签发 ──────────────────────────────────────────────────

export interface IssuedSession {
  token: string
  /** admin_sessions 行主键（登录审计 target_id 用） */
  session_id: number
  source: AdminSessionSource
  user_id: number
  team_id: number | null
  readonly: boolean
  scope: 'platform' | 'tenant' | 'c' | null
  expires_at: string
}

function addDaysIso(days: number): string {
  return new Date(Date.now() + days * 24 * 3600 * 1000).toISOString()
}

export function tokenHashOf(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex')
}

/** 签发 admin_sessions 会话（平台/租户/impersonation 三档）。user_id 指向对应身份行主键。 */
export async function issueAdminSession(params: {
  userId: number
  source: AdminSessionSource
  teamId?: number | null
}): Promise<IssuedSession> {
  const token = crypto.randomBytes(24).toString('hex')
  const expires_at = addDaysIso(SESSION_TTL_DAYS)
  const created = await AdminSessions.create({
    token_hash: tokenHashOf(token),
    user_id: params.userId,
    created_at: now(),
    expires_at,
    source: params.source,
  })
  return {
    token,
    session_id: created.id,
    source: params.source,
    user_id: params.userId,
    team_id: params.teamId ?? null,
    readonly: params.source === SESSION_SOURCE.impersonation,
    scope: params.source === SESSION_SOURCE.platform ? 'platform' : 'tenant',
    expires_at,
  }
}

/** 按分流结果签发后台会话；需选择租户 / C 端 / 无身份返回 null（由调用方给出选择器或拒绝）。 */
export async function issueSessionForRoute(route: LoginRoute): Promise<IssuedSession | null> {
  switch (route.kind) {
    case 'platform':
      return await issueAdminSession({ userId: route.admin.id, source: SESSION_SOURCE.platform })
    case 'tenant_single':
      return await issueAdminSession({
        userId: route.member.id,
        source: SESSION_SOURCE.tenant,
        teamId: route.member.team_id != null ? Number(route.member.team_id) : null,
      })
    case 'tenant_select':
    case 'c_end':
    case 'none':
      return null
  }
}

/**
 * 切换租户：旧会话立即失效 + 按所选成员行重签（§七「切租户重签 token 且旧会话失效」）。
 * 仅租户会话可切；目标租户必须是同一 openid 名下的 active 成员行，否则返回 null。
 */
export async function switchTenant(
  token: string,
  teamId: number,
): Promise<IssuedSession | null> {
  const current = await resolveAdminSession(token)
  if (!current || current.source !== SESSION_SOURCE.tenant) return null
  const member = await Members.find(current.userId)
  if (!member || !member.openid) return null
  const target = await selectTenantMember(member.openid, teamId)
  if (!target) return null
  await AdminSessions.query().where('token_hash', tokenHashOf(token)).delete()
  return await issueAdminSession({
    userId: target.id,
    source: SESSION_SOURCE.tenant,
    teamId: target.team_id != null ? Number(target.team_id) : null,
  })
}

// ── 登录腿的查表落点（controllers 禁建查询，DP-05-A / CP-06-A 结构债棘轮） ──

/**
 * 多租户候选投影（checkLoginQr 的 select_tenant 分支）：
 * members 行 → `{team_id, team_name, member_id, role_id}`，店名一次批量取回避免 N+1。
 */
export async function listTenantCandidates(candidates: readonly Members[]) {
  const teamIds = candidates
    .map((m) => (m.team_id != null ? Number(m.team_id) : 0))
    .filter((n) => n > 0)
  const teamRows = teamIds.length ? await Teams.query().whereIn('id', teamIds).exec() : []
  const nameById = new Map(teamRows.map((t) => [Number(t.id), t.name]))
  return candidates.map((m) => {
    const tid = m.team_id != null ? Number(m.team_id) : 0
    return {
      team_id: tid,
      team_name: nameById.get(tid) ?? '',
      member_id: m.id,
      role_id: m.role_id,
    }
  })
}

/**
 * 会话出参的 profile 投影：平台档取 platform_admins、租户档取 members 行。
 * C 端 / 无身份返回 null（调用方按需拒绝或退回最小投影）。
 */
export async function resolveSessionProfile(
  route: LoginRoute,
  sessionUserId: number,
): Promise<Record<string, unknown> | null> {
  if (route.kind === 'platform') {
    const admin = await PlatformAdmins.find(sessionUserId)
    if (!admin) return null
    return {
      openid: admin.id, nickname: admin.nickname,
      display_name: admin.display_name || '', avatar_url: admin.avatar_url, phone: '',
    }
  }
  if (route.kind === 'tenant_single') {
    const member = await Members.find(sessionUserId)
    if (!member) return null
    return {
      openid: member.id, nickname: member.nickname,
      display_name: member.display_name || '', avatar_url: member.avatar_url,
      phone: member.phone || '',
    }
  }
  return null
}

/** resolveSelectKey 的判定结果：失败档区分「失效 / 过期 / 该租户无身份」三种上屏文案。 */
export type SelectKeyResult =
  | { ok: true; rec: AdminLoginQrs; member: Members }
  | { ok: false; reason: 'invalid' | 'expired' | 'no_member' }

/**
 * 选择租户（admin.selectTenant）：校验一次性扫码凭证并解析目标租户成员身份。
 * 只读校验 —— 凭证消费（consumed_at）由调用方在同一事务语义内落库并留痕。
 */
export async function resolveSelectKey(key: string, teamId: number): Promise<SelectKeyResult> {
  const rec = await AdminLoginQrs.query().where('code', key).first()
  if (!rec || rec.status !== 'confirmed' || rec.consumed_at || !rec.user_id) {
    return { ok: false, reason: 'invalid' }
  }
  const expMs = east8ToMs(rec.expires_at)
  if (expMs !== null && expMs < Date.now()) return { ok: false, reason: 'expired' }
  const member = await selectTenantMember(await qrConfirmerOpenid(rec.user_id), teamId)
  if (!member) return { ok: false, reason: 'no_member' }
  return { ok: true, rec, member }
}

// ── C 端独立 token（不落 admin_sessions） ──────────────────────
//
// 形态：`c_<base64url(payload)>.<hmac-sha256>`。自描述签名 ⇒ 无需会话表即可校验，
// 与 admin_sessions 的 token（48 hex）前缀不同，middleware 据此分派。
// 密钥缺省值仅用于 dev/test（单源 = services/lib/startup-guard.ts）；
// 生产缺配置时 bin/server.ts 会在启动期直接拒启。

const C_TOKEN_PREFIX = 'c_'
const C_TOKEN_TTL_MS = SESSION_TTL_DAYS * 24 * 3600 * 1000

function cTokenSecret(): string {
  return process.env.C_SESSION_SECRET || DEV_FALLBACK_C_SESSION_SECRET
}

function signCToken(payload: string): string {
  return crypto.createHmac('sha256', cTokenSecret()).update(payload).digest('hex')
}

export interface CEndSession {
  token: string
  user_id: number
  scope: 'c'
}

/** 命中 users → C 端会话：签发独立 token，**不写 admin_sessions**。 */
export function issueCEndSession(user: Users): CEndSession {
  const payload = JSON.stringify({ uid: user.id, exp: Date.now() + C_TOKEN_TTL_MS })
  const body = Buffer.from(payload).toString('base64url')
  return {
    token: `${C_TOKEN_PREFIX}${body}.${signCToken(body)}`,
    user_id: user.id,
    scope: 'c',
  }
}

/** 校验 C 端独立 token；非法/过期/签名不符返回 null。 */
export function resolveCEndToken(token: string): { userId: number } | null {
  if (!token.startsWith(C_TOKEN_PREFIX)) return null
  const raw = token.slice(C_TOKEN_PREFIX.length)
  const dot = raw.lastIndexOf('.')
  if (dot < 0) return null
  const body = raw.slice(0, dot)
  const mac = raw.slice(dot + 1)
  const expected = signCToken(body)
  // 常量时间比较，长度不等直接拒绝
  if (mac.length !== expected.length) return null
  if (!crypto.timingSafeEqual(Buffer.from(mac), Buffer.from(expected))) return null
  try {
    const parsed: unknown = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    if (!parsed || typeof parsed !== 'object') return null
    const uid = (parsed as { uid?: unknown }).uid
    const exp = (parsed as { exp?: unknown }).exp
    if (typeof uid !== 'number' || typeof exp !== 'number' || exp <= Date.now()) return null
    return { userId: uid }
  } catch {
    return null
  }
}

/**
 * C 端登录统一服务：确保 users 行存在并签发独立 token（**不写 admin_sessions**）。
 * 护栏：该 openid 若命中 platform_admins / members（平台或租户身份）→ 返回 null，
 * 拒绝发 C 端 token（登录分流平台优先，避免同一 openid 借 C 端 token 绕过后台身份）。
 * dev 临时 code 由调用方（AuthController.cLogin）归一化为固定 DEV_LOGIN_OPENID 后传入。
 */
export async function loginCEndUser(
  openid: string,
  profile: { nickname?: string; avatar_url?: string },
): Promise<{ token: string; user: Users } | null> {
  if (!openid) return null
  const route = await routeLoginByOpenid(openid)
  if (route.kind === 'platform' || route.kind === 'tenant_single' || route.kind === 'tenant_select') {
    return null
  }

  const nowStr = now()
  // 读-改-写同一事务：同一 openid 并发首登只建一行，资料回填与 last_login_at 不撕裂。
  const user = await Users.transaction(async (trx) => {
    const found = await Users.query({ client: trx }).where('openid', openid).first()
    if (found) {
      if (found.status !== 'active') return null
      found.last_login_at = nowStr
      if (profile.nickname) found.nickname = profile.nickname
      if (profile.avatar_url) found.avatar_url = profile.avatar_url
      await found.useTransaction(trx).save()
      return found
    }
    return Users.create({
      openid,
      nickname: profile.nickname || '微信用户',
      avatar_url: profile.avatar_url || '',
      phone: '',
      status: 'active',
      display_name: profile.nickname || '微信用户',
      created_at: nowStr,
      updated_at: nowStr,
      last_login_at: nowStr,
    }, { client: trx })
  })
  if (!user) return null
  const session = issueCEndSession(user)
  return { token: session.token, user }
}

// ── 会话解析（middleware / 鉴权链统一入口） ────────────────────

export interface ResolvedSession {
  source: string
  identityKind: 'platform_admin' | 'member' | 'c_user' | 'legacy_user'
  userId: number
  teamId: number | null
  readonly: boolean
  scope: 'platform' | 'tenant' | 'c' | null
  adminSessionId: number | null
}

/**
 * 按 token 解析当前会话。三档 SaaS 会话按 source 查对应身份表；
 * legacy（normal/invite）会话保持旧行为查 users（不破坏既有登录腿与其测试）。
 */
export async function resolveAdminSession(token: string): Promise<ResolvedSession | null> {
  if (!token) return null
  const session = await AdminSessions.query().where('token_hash', tokenHashOf(token)).first()
  if (!session || isExpired(session) || !session.user_id) return null
  const source = session.source || SESSION_SOURCE.legacy

  if (source === SESSION_SOURCE.platform) {
    const admin = await PlatformAdmins.find(session.user_id)
    if (!admin || admin.status !== 'active') return null
    const role = admin.role_id != null ? await Roles.find(admin.role_id) : null
    return {
      source, identityKind: 'platform_admin', userId: admin.id, teamId: null,
      readonly: false, scope: role?.scope === 'platform' ? 'platform' : null,
      adminSessionId: session.id,
    }
  }

  if (source === SESSION_SOURCE.tenant || source === SESSION_SOURCE.impersonation) {
    const member = await Members.find(session.user_id)
    if (!member || member.status !== 'active') return null
    if (source === SESSION_SOURCE.impersonation) {
      // 只读进入须有未撤销、未过期的留痕行：退出模拟后 token 立即失效（Q5）
      const imp = await ImpersonationSessions.query()
        .where('token', token)
        .where((q) => q.whereNull('revoked').orWhere('revoked', false))
        .first()
      if (!imp || !imp.expires_at || new Date(imp.expires_at).getTime() <= Date.now()) return null
      if (imp.team_id == null || Number(imp.team_id) !== Number(member.team_id)) return null
    }
    return {
      source, identityKind: 'member', userId: member.id,
      teamId: member.team_id != null ? Number(member.team_id) : null,
      readonly: source === SESSION_SOURCE.impersonation,
      scope: 'tenant', adminSessionId: session.id,
    }
  }

  const user = await Users.find(session.user_id)
  if (!user || user.status !== 'active') return null
  return {
    source, identityKind: 'legacy_user', userId: user.id, teamId: null,
    readonly: false, scope: null, adminSessionId: session.id,
  }
}

/** 平台账号的权限点集合（校验 roles.scope=platform 后才返回，供平台域 action 鉴权）。 */
export async function platformPermsOfAdmin(adminId: number): Promise<string[]> {
  const admin = await PlatformAdmins.find(adminId)
  if (!admin || admin.status !== 'active' || admin.role_id == null) return []
  const role = await Roles.find(admin.role_id)
  if (!role || role.scope !== 'platform') return []
  let perms: string[]
  try { perms = JSON.parse(role.permissions || '[]') } catch { perms = [] }
  return Array.isArray(perms) ? perms : []
}

/**
 * 平台域 action 的鉴权步（registry.ts 的 auth 类型 'platform'）：
 * 只认平台会话（source=platform 且角色 scope=platform），并校验对应平台权限点。
 * 租户会话 / C 端会话 / legacy 会话一律拒绝，避免平台权限被成员行身份绕过。
 */
/** 平台会话已授予的权限点；非平台会话返回 null（调用方据此回落租户 anyperm 判定）。 */
export async function platformSessionPerms(ctx: unknown): Promise<string[] | null> {
  const session = (ctx as { admin_session?: unknown } | null)?.admin_session as ResolvedSession | null | undefined
  const isPlatformSession = !!session && session.source === SESSION_SOURCE.platform
    && session.scope === 'platform'
  return isPlatformSession && session ? await platformPermsOfAdmin(session.userId) : null
}

export async function requirePlatformPerm(
  ctx: { admin_session?: unknown },
  perm: string,
): Promise<void> {
  const session = ctx.admin_session as ResolvedSession | null | undefined
  const isPlatformSession = !!session && session.source === SESSION_SOURCE.platform
    && session.scope === 'platform'
  const perms = session && isPlatformSession ? await platformPermsOfAdmin(session.userId) : []
  // 两档失败合并为单一拒绝点（文案仍区分「非平台会话 / 无权限」）：
  // 校验强度不变，手写拒绝点少一个（CP-02-C 棘轮口径＝权限审计盲区规模）。
  const denyReason = isPlatformSession
    ? `无权限执行该操作（${perm}）`
    : '仅平台会话可执行平台操作'
  if (!isPlatformSession || !perms.includes(perm)) throw err.forbidden(denyReason)
}
