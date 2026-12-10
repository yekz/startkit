// member-resolution.ts — 成员解析公共服务（成员行读取 + 档位判定 + 审批取人）
// 活跃层，无冻结/受控限制，支持 trx 透传。
// 依赖：Members / Teams 两个 Lucid 模型 ＋ services/lib 的三枚叶子
//   （member-identity 取行与档位换算、owner-guard 老板判据、grant-rows 角色权限点、team-snapshot 租户行）。
// owner 判据不在本文件定义——一律转发 services/lib/owner-guard.ts（成员行老板档＋active 单源）。
// 不依赖 auth/ 层。
//
// 【身份口径】本文件的 `memberId` 是 `members.id`——「某微信在某租户里的身份行」主键。
//   业务表的人员列（user_id／created_by／approver_id／…）同样指向它，故本层的出入口 id 与
//   业务列可直接互相赋值，中间没有再换算的一张表。`openid` 只在「按人跨租户取全部身份行」时用。
//   **例外＝当前登录者**：`ctx.auth_user` 按会话来源注入的是不同模型实例（PlatformAdmins／Members／
//   Users），三者 `.id` 不属同一空间，故取「当前登录者的成员行」一律走 `actorMemberRowsForRequest`
//   （openid 优先、无 openid 退回 id），禁在 auth/ 层直接把 `auth_user.id` 当 `members.id` 用。

import Members from '../models/Members.js'
import Teams from '../models/Teams.js'
import { isTeamOwner, listTeamOwnerIds } from './lib/owner-guard.js'
import { permContainsPredicate } from './lib/grant-rows.js'
import {
  MANAGER_ROLE_ID,
  activeMemberRowAmong,
  memberRowAmong,
  personMemberRows,
  personMemberRowsByOpenid,
  roleIdOfTenantRole,
  tenantRoleKeyOf,
  type TenantRoleKey,
} from './lib/member-identity.js'
import db from '@adonisjs/lucid/services/db'

// ── 通用类型 ────────────────────────────────

type Tx = any  // Lucid Transaction 或 connection client；用 any 避免类型依赖循环

/** 统一的 opts 类型：所有查询函数都支持 trx 透传 */
export interface BaseOpts {
  trx?: Tx
}

// ── 1. 基础层：Members 单表查询 ──────────────

export interface GetMemberOpts extends BaseOpts {
  /** 成员状态过滤；默认 'active'；传 null 跳过 status 过滤（允许 pending 等） */
  status?: string | null
}

/**
 * 某人在某租户的身份行。
 * 默认只返回 active 行；传 status=null 可查 pending/left/removed 等全部状态（邀请检测）。
 * 「某人」以 memberId 背后的 openid 为锚，故同一微信在别的名下租户不会命中本租户的行。
 */
export async function getMember(
  teamId: number,
  memberId: number,
  opts: GetMemberOpts = {},
): Promise<Members | null> {
  const { status = 'active', trx } = opts
  return memberRowAmong(await personMemberRows(memberId, trx), teamId, status)
}

/**
 * 成员资格是否已失效。
 *
 * 语义：该人在该租户有身份行，但当前无 active 行（已被移除或本人离开）。
 *   - 无任何行 → false（从未加入）
 *   - 有 active 行 → false
 *   - 仅有 left/removed 行 → true（鉴权须拒绝：在册是角色生效的前提）
 *
  * 为什么单独成函数：同一（人, 租户）可留多行身份记录，不能只看 first()；
 *   调用方为 team-access.requireTeamAccess 与 rbac.hasPermission（非 owner 路径）。
 *   鉴权热路径上的按租户判定改走单请求预取（见下方 1a 段），谓词仍是本段这一份。
 */
export async function hasRevokedMembership(teamId: number, memberId: number, trx?: Tx): Promise<boolean> {
  return (await revokedMembershipSet([teamId], memberId, trx)).has(Number(teamId))
}

/**
 * 集合级版（PD-03-A）：一次取回该人全部身份行，返回其中
  * 「有身份行但当前无 active 行」的租户 id 集合。判据与上方 `hasRevokedMembership` 同款
 * （本函数只做取行那半，谓词在下方 `revokedTeamIdsFromRows`；单租户版是本函数的单元素包装），
 * 杜绝两处谓词各自漂移。
 * 用途：可见租户解析按 active 租户逐租户判定，原形状＝S 家 × 1 查询；现收成一次取行。
 */
export async function revokedMembershipSet(teamIds: number[], memberId: number, trx?: Tx): Promise<Set<number>> {
  const wanted = new Set(teamIds.map((s) => Number(s)).filter((s) => Number.isFinite(s)))
  if (!wanted.size) return new Set()
  const revoked = revokedTeamIdsFromRows(await personMemberRows(memberId, trx))
  return new Set([...revoked].filter((sid) => wanted.has(sid)))
}

// ── 1a. 单请求成员行预取 ───────────────────────────────────────
//
// 为什么：一次请求的鉴权解析对**同一批身份行**反复发查询——按租户取 active 行、撤权判定、
//   可见租户解析、老板扇出四处各自发一枚，而四形的父集就是「按 openid 取该人全部行」。
//   预取一次、内存派生，四处共用同一批行。
//
// 等价锚点（库上若无这枚唯一索引，本段口径不成立）：`members` 带
//   `uk_members_openid_team(openid, team_id)`（迁移 100 建表段）。每个（人, 租户）至多一行 ⇒
//   「按租户取 active 行」与 SQL 的 `.first()` 不可能给出两个答案；若将来放开多行历史，
//   本段两个派生函数须同时改成「按 id 倒序取最新一行」。
//
// 三条安全边界：
//   ① 值挂在**该请求的 ctx.state 袋**上并带 memberId 校验，换人即重读，不跨账号复用；
//   ② 传了 trx（事务内）不走袋——事务里未提交的成员写入必须被读到，与
//      `getVisibleTeamIds` 的 trx 透传口径同一条；
//   ③ 内存谓词与 SQL 谓词共用同一份实现（撤权判定只有 `revokedTeamIdsFromRows` 一处，
//      上方 SQL 版也调它；取行只 `personMemberRows` 一处）。

/** 预取行挂在 ctx.state 上的键名（声明见 auth/scope.ts 的 `AuthCtxState`）。 */
const MEMBERSHIP_ROWS_KEY = '_cachedMembershipRows'

/** 袋里的值形状：与取值时的锚点同存，换人即作废（禁只存行不存人）。 */
interface MembershipRowsMemo {
  /** 显式 id 锚（`members.id`）；openid 锚时记 actor.id 或 0 */
  memberId: number
  /** openid 锚；显式 id 锚时为 null。两个锚位都参与命中判定。 */
  openid: string | null
  rows: Members[]
}

/** 只用到 `state` 一枚槽，形参写成窄结构；`AuthCtx` 可直接传入。 */
export interface MembershipRequestBag {
  state?: unknown
}

/** 该人全部身份行（含 left/removed 等历史状态），单请求内只读一次。 */
export async function membershipRowsForRequest(
  bag: MembershipRequestBag,
  memberId: number,
  trx?: Tx,
): Promise<Members[]> {
  return await memoRows(bag, memberId, null, trx)
}

/**
 * **当前登录者**的全部身份行——统一按「有 openid 就用 openid，否则退回 id」取锚。
 *
 * 为什么不能直接拿 `ctx.auth_user.id`：`auth_user` 按会话来源注入的是**不同模型实例**
 *   · 平台会话 → PlatformAdmins 行（不属任何租户，取成员行恒空集）；
 *   · 租户会话 → Members 行（`.id` 即 `members.id`）；
 *   · 小程序 B 端登录腿（`AuthController.login`，`source='normal'`）与会话 → Users 行（`.id` 是 `users.id`）。
 * 后两者的 `.id` 属不同 id 空间，直接当 `members.id` 用会**取不到行**（表现为满屏
 * 403「无权访问该店铺」），更坏的情况是撞上别人的成员行。而两模型都有 `openid` 且语义相同，
 * 故以 openid 为唯一跨域锚点；成员行 openid 为空（占位身份）时退回 id 锚，语义见 `personMemberRows`。
 */
export async function actorMemberRowsForRequest(
  bag: MembershipRequestBag,
  actor: { id?: number | null; openid?: string | null } | null | undefined,
  trx?: Tx,
): Promise<Members[]> {
  const openid = actor?.openid != null && actor.openid !== '' ? String(actor.openid) : null
  if (openid) return await memoRows(bag, Number(actor?.id ?? 0) || 0, openid, trx)
  return await memoRows(bag, Number(actor?.id ?? 0) || 0, null, trx)
}

/**
 * **当前登录者**在某租户的 active 身份行（无 → null）。
 * 与 `getMember(teamId, memberId)` 逐字同判据，只把「按人取行」那半换成 openid 锚——
 * 鉴权热路径（requireTeamAccess / assertNotOwner / requireOwnedTeam）一律走本件，
 * 禁再把 `auth_user.id` 当 `members.id` 传进 `getMember`。
 */
export async function actorActiveMemberRowForTeam(
  bag: MembershipRequestBag,
  actor: { id?: number | null; openid?: string | null } | null | undefined,
  teamId: number,
  trx?: Tx,
): Promise<Members | null> {
  return activeMemberRowAmong(await actorMemberRowsForRequest(bag, actor, trx), teamId)
}

/**
  * **当前登录者**在本租户是否「有身份行但已失效」（判据与 `hasRevokedMembership` 同款，
 * 只是取行改走 openid 锚的单请求预取）。真 ⇒ 鉴权须拒绝并给出专门的失效文案。
 */
export async function actorRevokedInTeam(
  bag: MembershipRequestBag,
  actor: { id?: number | null; openid?: string | null } | null | undefined,
  teamId: number,
  trx?: Tx,
): Promise<boolean> {
  const rows = await actorMemberRowsForRequest(bag, actor, trx)
  return revokedTeamIdsFromRows(rows).has(Number(teamId))
}

/** 单请求预取的唯一实现：两个锚位都参与命中判定，trx 腿一律不读也不写袋。 */
async function memoRows(
  bag: MembershipRequestBag,
  memberId: number,
  openid: string | null,
  trx?: Tx,
): Promise<Members[]> {
  const state = bag.state as Record<string, MembershipRowsMemo> | undefined
  const cached = trx == null ? state?.[MEMBERSHIP_ROWS_KEY] : undefined
  if (cached && cached.memberId === memberId && cached.openid === openid) return cached.rows

  const rows = openid != null
    ? await personMemberRowsByOpenid(openid, trx)
    : await personMemberRows(memberId, trx)
  if (trx == null && state) state[MEMBERSHIP_ROWS_KEY] = { memberId, openid, rows }
  return rows
}

/** 内存版「该租户的 active 身份行」，与 `getMember(teamId, memberId)` 同判据（唯一索引 ⇒ 至多一行）。 */
export function activeMemberRowFromRows(rows: readonly Members[], teamId: number): Members | null {
  return activeMemberRowAmong(rows, teamId)
}

/**
 * 撤权租户集合的**唯一谓词实现**：有身份行但无 active 行的租户。
 * SQL 版 `revokedMembershipSet` 与单请求预取路径（rbac／visible-teams）都只调本件。
 */
export function revokedTeamIdsFromRows(rows: readonly Members[]): Set<number> {
  const anyRow = new Set<number>()
  const activeRow = new Set<number>()
  for (const r of rows) {
    const sid = Number(r.team_id)
    anyRow.add(sid)
    if (r.status === 'active') activeRow.add(sid)
  }
  return new Set([...anyRow].filter((sid) => !activeRow.has(sid)))
}

export interface ListMembersOpts extends BaseOpts {
  status?: string | null
  role?: TenantRoleKey | TenantRoleKey[]
  limit?: number
  excludeUserId?: number | null
}

/**
 * 某租户全部在册成员（按条件过滤）。
 * 默认 active + limit 500；role 是租户档位名，换算成 `members.role_id` 取值域后过滤；
 * 排除某个 memberId 常用于「不能自己审批自己」。
 */
export async function listMembers(
  teamId: number,
  opts: ListMembersOpts = {},
): Promise<Members[]> {
  const {
    status = 'active',
    role,
    limit = 500,
    excludeUserId = null,
    trx,
  } = opts
  const client = trx ? { client: trx as never } : undefined
  const q = Members.query(client).where('team_id', teamId)
  if (status != null) q.where('status', status)
  if (role) {
    const keys = Array.isArray(role) ? role : [role]
    q.whereIn('role_id', keys.map(roleIdOfTenantRole))
  }
  if (excludeUserId != null) q.whereNot('id', excludeUserId)
  if (limit) q.limit(limit)
  return q.exec()
}

// ── 1b. 租户成员列表（按租户分组视图，统一接口）──────
// 方案：docs/方案/-团队用户列表统一接口.md

export interface TeamUserItem {
  member_id: number
  team_id: number
  /** 人员列取值＝members.id（业务表 user_id／created_by 的同一域） */
  user_id: number
  /** 租户档位名；自定义角色行落 'staff'（档位只三档，权限点另按 role_id 解析） */
  role: string
  /** 展示名解析单源：display_name || nickname || ''（调用方按需补 fallback 后缀） */
  name: string
  display_name: string
  avatar_url: string
  /** 成员行即租户绑定，主租户恒等于本行 team_id */
  primary_team_id: number | null
}

export interface TeamUsersGroup {
  team_id: number
  team_name: string
  users: TeamUserItem[]
}

export interface ListTeamUsersOpts extends BaseOpts {
  /** 是否包含老板（成员行老板档且 active）；默认 false */
  includeOwner?: boolean
}

/**
 * 多租户「租户+在册成员」分组列表（统一接口）。
 * - 只返回 status='active' 的真实身份行（pending/left/removed 不出现）
 * - 组序随入参 teamIds（去重保序）；组内按 member id 升序；空组也返回
 * - 查询形态：members（whereIn）+ teams 两条查询，无 N+1
 */
export async function listTeamUsers(
  teamIds: number[],
  opts: ListTeamUsersOpts = {},
): Promise<TeamUsersGroup[]> {
  const { includeOwner = false, trx } = opts
  const ids = [...new Set(teamIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))]
  if (!ids.length) return []

  const client = trx ? { client: trx as never } : undefined
  const [members, teams] = await Promise.all([
    Members.query(client).whereIn('team_id', ids).where('status', 'active').orderBy('id', 'asc').exec(),
    Teams.query(client).whereIn('id', ids),
  ])
  const teamMap = new Map(teams.map((s) => [Number(s.id), s]))
  const byTeam = new Map<number, TeamUserItem[]>()
  for (const sid of ids) byTeam.set(sid, [])

  for (const m of members) {
    const sid = Number(m.team_id)
    const team = teamMap.get(sid)
    if (!team) continue // 租户已不存在（脏数据）→ 跳过
    const roleKey = tenantRoleKeyOf(m.role_id)
    if (roleKey === 'owner' && !includeOwner) continue
    const bucket = byTeam.get(sid)
    if (!bucket) continue
    bucket.push({
      member_id: Number(m.id),
      team_id: sid,
      user_id: Number(m.id),
      role: roleKey ?? 'staff',
      name: m.display_name || m.nickname || '',
      display_name: m.display_name || '',
      avatar_url: m.avatar_url || '',
      primary_team_id: sid,
    })
  }
  for (const bucket of byTeam.values()) bucket.sort((a, b) => a.user_id - b.user_id)

  return ids.map((sid) => ({
    team_id: sid,
    team_name: teamMap.get(sid)?.name || '',
    users: byTeam.get(sid) || [],
  }))
}

// ── 2. 档位层：成员行单源（owner 判定委托 owner-guard） ──

/**
 * 某人在某租户的档位名：
 * ① 成员行是老板档且 active → 'owner'（判据单源见 owner-guard）
 * ② 店长档 → 'manager'
 * ③ 店员档 → 'staff'
 * ④ 无行、或角色行是自定义角色（没有档位语义）→ null
 *
 * 权限点一律按 `members.role_id` 反查 roles.permissions，档位名只用于展示与分档判断。
 */
export async function getMemberRole(
  teamId: number,
  memberId: number,
  opts: BaseOpts = {},
): Promise<TenantRoleKey | null> {
  const { trx } = opts
  const member = await getMember(teamId, memberId, { trx })
  if (!member) return null
  return tenantRoleKeyOf(member.role_id)
}

/**
 * 某人是否为某租户老板（判据单源＝成员行老板档＋active）。
 */
export async function isOwner(
  teamId: number,
  memberId: number,
  opts: BaseOpts = {},
): Promise<boolean> {
  return isTeamOwner(teamId, memberId, opts)
}

/**
 * 某人是否为某租户店长（active 成员行持内置店长档）。
 */
export async function isManager(
  teamId: number,
  memberId: number,
  opts: BaseOpts = {},
): Promise<boolean> {
  const member = await getMember(teamId, memberId, opts)
  return !!member && Number(member.role_id) === MANAGER_ROLE_ID
}

/**
 * 审批/转交场景通用门禁：是否老板或店长（老板判据单源见 owner-guard）。
 */
export async function isOwnerOrManager(
  teamId: number,
  memberId: number,
  opts: BaseOpts = {},
): Promise<boolean> {
  return (await isOwner(teamId, memberId, opts)) || (await isManager(teamId, memberId, opts))
}

// ── 3. 列表层：返回 member_id[]，审批场景最常用 ────────

export interface ListIdsOpts extends BaseOpts {
  excludeUserId?: number | null
}

/**
 * 某租户全部 active 店长的成员行 id。
 */
export async function listManagers(
  teamId: number,
  opts: ListIdsOpts = {},
): Promise<number[]> {
  const rows = await listMembers(teamId, {
    role: 'manager',
    status: 'active',
    excludeUserId: opts.excludeUserId,
    limit: 500,
    trx: opts.trx,
  })
  return rows.map((r) => Number(r.id)).filter((x) => Number.isFinite(x))
}

/**
 * 某租户全部老板的成员行 id（判据单源＝成员行老板档＋active）。
 * 一家店可以有多个老板，审批／转交场景按整组取人。
 */
export async function listOwners(
  teamId: number,
  opts: ListIdsOpts = {},
): Promise<number[]> {
  return listTeamOwnerIds(teamId, { excludeUserId: opts.excludeUserId, trx: opts.trx })
}

export interface ListOwnersAndManagersOpts extends ListIdsOpts {}

/**
 * 老板 ∪ 店长合并去重（老板优先放前面，审批/转交场景一次性取全）。
 */
export async function listOwnersAndManagers(
  teamId: number,
  opts: ListOwnersAndManagersOpts = {},
): Promise<number[]> {
  const [managers, owners] = await Promise.all([
    listManagers(teamId, opts),
    listOwners(teamId, opts),
  ])
  return [...new Set([...owners, ...managers])]
}

// ── 4. 审批策略层 ────────────────────────────────

/** roleName → 权限点映射（supervisor 角色需要查 Roles.permissions）。
 *  审批人解析默认改挂保留的任务处置点 `task.manage`。 */
const SUPERVISE_PERM_MAP: Record<string, string> = {
  leave_supervise: 'task.manage',
  swap_supervise: 'task.manage',
}

export type ApproverRoleName =
  | 'manager'
  | 'owner'
  | 'manager_or_owner'
  | keyof typeof SUPERVISE_PERM_MAP

export interface ResolveRoleOpts extends ListIdsOpts {
  fallbackTo?: ApproverRoleName[]
  perm?: string  // supervisor 分支显式指定权限点（覆盖 roleName 映射）
}

/**
 * 按 roleName 解析审批人，支持回退链。
 * roleName='manager' → listManagers；'owner' → listOwners；'manager_or_owner' → 合并；
 * supervisor 类 → resolveSupervisorApprovers。fallbackTo 依次尝试直到非空。
 */
export async function resolveRoleApprovers(
  teamId: number,
  roleName: string,
  opts: ResolveRoleOpts = {},
): Promise<number[]> {
  const {
    fallbackTo = [],
    excludeUserId = null,
    trx,
  } = opts

  const direct = await resolveSingleRole(teamId, roleName, {
    excludeUserId, trx,
  })
  if (direct.length) return direct

  for (const fb of fallbackTo) {
    const result = await resolveSingleRole(teamId, fb, {
      excludeUserId, trx,
    })
    if (result.length) return result
  }
  return []
}

async function resolveSingleRole(
  teamId: number,
  roleName: string,
  opts: { excludeUserId?: number | null, trx?: Tx },
): Promise<number[]> {
  if (roleName === 'manager') return listManagers(teamId, opts)
  if (roleName === 'owner') return listOwners(teamId, opts)
  if (roleName === 'manager_or_owner') return listOwnersAndManagers(teamId, opts)
  if (SUPERVISE_PERM_MAP[roleName]) {
    return resolveSupervisorApprovers(teamId, { perm: SUPERVISE_PERM_MAP[roleName], ...opts })
  }
  return []
}

export interface ResolveSupervisorOpts extends BaseOpts {
  /** 权限点（默认 task.manage） */
  perm?: string
  /** supervisor 空则回退的角色链（默认 manager → owner） */
  fallbackTo?: ApproverRoleName[]
  excludeUserId?: number | null
}

/**
 * supervisor 取人三步（角色权限点直接长在成员行上，没有第二张授权表）：
 * ① roles.permissions 含目标权限点 → 取出 role_ids
 * ② members 取本租户内 active 且 role_id ∈ role_ids 的行
 * ③ 空则走 fallbackTo 链（默认 manager → owner）
 *
 * 生产/测试均为 MySQL，用 JSON_CONTAINS 原生函数查询 roles.permissions。
 */
export async function resolveSupervisorApprovers(
  teamId: number,
  opts: ResolveSupervisorOpts = {},
): Promise<number[]> {
  const {
    perm = 'task.manage',
    fallbackTo = ['manager', 'owner'],
    excludeUserId = null,
    trx,
  } = opts

  // ① 查含目标权限点的 role id（MySQL JSON_CONTAINS；走 trx 以支持 FlowEngine 事务内调用）
  // 谓词单源＝services/lib/grant-rows.ts::permContainsPredicate——`permissions` 是 TEXT 列，
  // 裸 JSON_CONTAINS 遇非法 JSON 抛 3141 会把**全库每一笔**权限查询打成 500，故必须先过 JSON_VALID。
  const conn = trx ?? db
  const [roleRows] = await conn.rawQuery(
    `SELECT id FROM roles WHERE ${permContainsPredicate('JSON_QUOTE(?)')}`,
    [perm],
  )
  const roleIds = (roleRows as { id: number | string }[]).map((r) => Number(r.id))

  if (roleIds.length) {
    // ② 本租户内持这些角色档的 active 成员行
    const client = trx ? { client: trx as never } : undefined
    const rows = await Members.query(client)
      .select('id')
      .where('team_id', teamId)
      .where('status', 'active')
      .whereIn('role_id', roleIds)
      .exec()
    const granted = new Set<number>(rows.map((r) => Number(r.id)).filter((x) => Number.isFinite(x)))
    if (excludeUserId != null) granted.delete(excludeUserId)
    if (granted.size) return [...granted]
  }

  // ③ fallback 链兜底
  for (const fb of fallbackTo) {
    if (fb === 'manager') {
      const managers = await listManagers(teamId, { excludeUserId, trx })
      if (managers.length) return managers
    } else if (fb === 'owner') {
      const owners = await listOwners(teamId, { excludeUserId, trx })
      if (owners.length) return owners
    } else {
      // manager_or_owner 等组合角色
      const combo = await resolveSingleRole(teamId, fb, { excludeUserId, trx })
      if (combo.length) return combo
    }
  }
  return []
}
