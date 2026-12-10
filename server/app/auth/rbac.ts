// app/auth/rbac.ts — 鉴权子模块（角色权限引擎）
// 依赖方向（打破循环）：
//   - 顶层 import：extract（requireUser，叶子层）、members/roles 单源读件
//     （services/member-resolution ／ services/lib/owner-guard ／ services/lib/grant-rows）、
//   - 惰性 import（函数体内）：team-access（getTeamDoc）、
//     visible-teams（resolveTeamContext/resolveVisibleTeamIds）——循环引用
//
// 身份口径：`ctx.auth_user` 按会话来源是 PlatformAdmins／Members／Users 三种实例之一，
//   三者的 `.id` 不属同一空间 ⇒ **取成员行一律以 openid 为锚**（见 member-resolution 的
//   `actorMemberRowsForRequest`）。成员行的 `id` 才是 `members.id`（某微信在某租户里的身份行主键），
//   业务表的人员列同一取值域。权限点挂在成员行的 `role_id` 上，一张成员行只带一个角色；
//   「某人某租户有什么权限」＝取那一行的 role_id，再按角色读 roles.permissions。

import { err } from '../services/util.js'
import type { AuthCtx } from './scope.js'

import { ALL_PERMS, MEMBER_FALLBACK_PERMS } from '../utils/canon-rbac.js'
import { requireUser } from './extract.js'
import {
  activeMemberRowFromRows,
  actorMemberRowsForRequest,
  revokedTeamIdsFromRows,
} from '../services/member-resolution.js'
import { isActiveOwnerMember } from '../services/lib/owner-guard.js'
import { rolePermsUnionForRequest } from '../services/lib/grant-rows.js'
import { tenantRoleKeyOf } from '../services/lib/member-identity.js'
import type Members from '../models/Members.js'

// ─── ctx 级 memoize key ────────────────────────────────────────

/**
 * 本文件在 ctx.state 上写的一枚单请求 memo 键（键清单＝下面全部读写点，别无他键）。
 * 同一枚袋上还另有三枚由别处写入的 memo 键，本文件只经函数取用、不直接读写：
 *   · `_cachedMembershipRows` ← services/member-resolution.ts 的 `actorMemberRowsForRequest`
 *     （本文件经 `membershipRows` 取用）；
 *   · `_cachedRolePermsByRole` ← services/lib/grant-rows.ts（本文件经 `rolePermsUnion` 取用）。
 *     visible-teams 的可见租户白名单读的是同一批角色点，两处各自 memo 便各付一枚查询；
 *     收成单源后两处共用同一枚缓存，同一请求同角色只剩首次那一枚。
 * 值形状为 `teamId → 结果`；键是否已存在由读写点的 `memo[key] || {}` 真值判定守卫，
 * 故此处声明为非可选——本 interface 只是那枚 memo 袋的**读取视图**，不改变袋的实际内容。
 */
interface RbacMemo {
  _cachedPermsByTeam: Record<string, string[]>
}

/** ctx.state 的完整形状（AuthScope 定型槽 ∪ memo 袋），memo 读写点按用途取子视图。 */
type CtxStateBag = NonNullable<AuthCtx['state']>

function getMemo(ctx: AuthCtx): CtxStateBag {
  ctx.state = ctx.state || {}
  return ctx.state
}

// ─── 按人／按角色的单请求读 ─────────────────────────────────────

/** actor 的全部成员行（单请求一次；值挂在 ctx.state 袋上，写入方与三条安全边界见 member-resolution）。
 *  锚点口径：`auth_user` 是 PlatformAdmins／Members／Users 三种实例之一，`.id` 不同空间，
 *  故交由 `actorMemberRowsForRequest` 按 openid 优先取锚（见该件头注）。 */
async function membershipRows(ctx: AuthCtx): Promise<Members[]> {
  const actor = ctx.auth_user
  if (actor?.id == null && !actor?.openid) return []
  return actorMemberRowsForRequest(ctx, actor)
}

/**
 * 一组 role id 的权限点并集：只补查本请求尚未缓存的 id，同一角色一次请求只读一次。
 * 表里不存在的 id 落 `[]`（查不到的角色不贡献权限并集）。
 * 并序＝按 role id 升序；消费面只有 `.includes()`，不依赖数组序。
 */
async function rolePermsUnion(ctx: AuthCtx, roleIds: number[]): Promise<string[]> {
  return rolePermsUnionForRequest(ctx, roleIds)
}

/** 成员行上的角色 id（未挂角色即空集，调用方按「无授权」处理）。 */
function memberRoleId(member: Members | null): number | null {
  return member && member.role_id != null ? Number(member.role_id) : null
}

// ─── loadPerms ─────────────────────────────────────────────────

export async function loadPerms(ctx: AuthCtx, teamId: number): Promise<string[]> {
  // PD-03-B：单请求 memo。原形状＝每次调用都重跑撤权判定 + 成员行 + Roles 三件查询，
  // 而一次请求内 `hasPermission` / `getEffectivePerms` / `requirePerm` 会对同一家店重复解析；
  // 权限点在单请求内不变 ⇒ 缓存安全。
  const memo = getMemo(ctx) as unknown as RbacMemo // 双段转达：袋值面 unknown，本键写入 string[]
  const memoKey = `_cachedPermsByTeam`
  memo[memoKey] = memo[memoKey] || {}
  const cachedPerms = memo[memoKey][teamId]
  if (cachedPerms) return cachedPerms
  //  三处出口统一走本 writer（memo 只在这三处落值，空数组也是有效结果、[] 恒真值故命中判定成立）
  const rememberPerms = (perms: string[]) => { memo[memoKey][teamId] = perms; return perms }

  //  权限审计 AUD-P0-2 方向①：在册（active 成员行）是角色权限生效的前提。
  // 曾加入该店但已被移除/离职者返回空权限——与 requireTeamAccess/hasPermission 的非成员分支
  // 同口径（否则鉴权拒绝、可见性却放行）。从未加入过的人（撤权集合不含该店）保持既有语义。
  // 读源＝单请求成员行预取；谓词仍是 member-resolution 的那一份实现。
  const rows = await membershipRows(ctx)
  if (revokedTeamIdsFromRows(rows).has(Number(teamId))) return rememberPerms([])

  const roleId = memberRoleId(activeMemberRowFromRows(rows, teamId))
  if (roleId == null) return rememberPerms([])

  return rememberPerms(await rolePermsUnion(ctx, [roleId]))
}

// ─── hasActiveGrant ────────────────────────────────────────────

/** 该租户内本人是否有挂着角色的 active 成员行（角色直接长在成员行上，没有单独的授权表）。 */
export async function hasActiveGrant(ctx: AuthCtx, teamId: number): Promise<boolean> {
  return memberRoleId(activeMemberRowFromRows(await membershipRows(ctx), teamId)) != null
}

// ─── getEffectivePerms ─────────────────────────────────────────

export async function getEffectivePerms(
  ctx: AuthCtx,
  teamId: number,
  member: { role_id?: number | null } | null
): Promise<string[]> {
  let perms = await loadPerms(ctx, teamId)
  const roleKey = tenantRoleKeyOf(member?.role_id)
  if (roleKey === 'manager' || roleKey === 'staff') {
    // 仅「该店成员行没挂任何角色」时注入档位兜底（迁移期不空窗）
    const hasGrant = await hasActiveGrant(ctx, teamId)
    if (!hasGrant) {
      const fallback = MEMBER_FALLBACK_PERMS[roleKey] || []
      perms = [...new Set([...perms, ...fallback])]
    }
  }
  return perms
}

// ─── effectivePermsForTeam ────────────────────────────────────

export async function effectivePermsForTeam(ctx: AuthCtx, teamId: number): Promise<string[]> {
  // 成员行读源＝单请求预取：`resolveTeamContext` 逐店解析时不再每店发一枚查询。
  const member = activeMemberRowFromRows(await membershipRows(ctx), teamId)
  if (isActiveOwnerMember(member)) return [...ALL_PERMS]
  return getEffectivePerms(ctx, teamId, member)
}

// ─── hasPermission ─────────────────────────────────────────────

export async function hasPermission(ctx: AuthCtx, perm: string, teamId: number): Promise<boolean> {
  await requireUser(ctx)
  if (!teamId) throw err.badRequest('缺少店铺 ID')

  const { getTeamDoc } = await import('./team-access.js')

  const team = await getTeamDoc(teamId)
  if (team && team.status !== 'active') return false

  // 成员行与撤权判定同读一枚单请求预取，谓词见 member-resolution 的 1a 段
  const rows = await membershipRows(ctx)
  const member = activeMemberRowFromRows(rows, teamId)
  if (isActiveOwnerMember(member)) {
    // owner 全权限：注入 ctx（与 requireTeamAccess 一致）
    const state = getMemo(ctx)
    state.teamId = teamId
    state.role = 'owner'
    state.perms = [...ALL_PERMS]
    state.team = team
    return true
  }

  //  权限审计 AUD-P0-2：非成员分支先排除「成员资格已失效」——
  // 已被移除/离职者不得凭残留的角色继续通过（从未加入过的人不受影响）。
  if (!member) {
    if (revokedTeamIdsFromRows(rows).has(Number(teamId))) return false
  }

  const perms = await getEffectivePerms(ctx, teamId, member)
  const hit = perms.includes(perm)
  if (hit) {
    const state = getMemo(ctx)
    state.teamId = teamId
    state.role = tenantRoleKeyOf(member?.role_id) ?? 'staff'
    state.perms = perms
    state.team = team
  }
  return hit
}

// ─── requirePerm ───────────────────────────────────────────────

export async function requirePerm(ctx: AuthCtx, perm: string, teamId: number): Promise<boolean> {
  await requireUser(ctx)
  if (!teamId) throw err.badRequest('缺少店铺 ID')

  // 已注入同店 ctx.perms 时走同步判定
  const state = getMemo(ctx)
  if (state.teamId === teamId && Array.isArray(state.perms)) {
    if (!state.perms.includes(perm)) throw err.forbidden(`无权限执行该操作（${perm}）`)
    return true
  }

  const ok = await hasPermission(ctx, perm, teamId)
  if (!ok) throw err.forbidden(`无权限执行该操作（${perm}）`)
  return ok
}

// ─── hasAnyPerm（同步） ────────────────────────────────────────

export function hasAnyPerm(ctx: AuthCtx, ...perms: string[]): boolean {
  const permsList = ctx.state?.perms
  return Array.isArray(permsList) && perms.some((p) => permsList.includes(p))
}

// ─── requireAnyPerm（跨店平台级） ──────────────────────────────

/**
 * 跨店平台级「任一权限点命中即放行」。`perm` 可为单枚点，也可为**一组成或语义的点**。
 *  registry 的 `perms` 是单枚字符串无或语义，故或语义只能落在本函数；调用方禁止在 handler 里
 *  自写「`resolveTeamContext` 判定＋throw 拒绝点」，一律走这里（同一 `resolveTeamContext`、同一个 403 形态）。
 * 单枚点时的报错文案用 `${perm}`，与多枚点 `${perms.join('／')}` 在长度 1 时同串。
 */
export async function requireAnyPerm(ctx: AuthCtx, perm: string | string[]): Promise<boolean> {
  await requireUser(ctx)
  const perms = Array.isArray(perm) ? perm : [perm]
  const { resolveTeamContext } = await import('./visible-teams.js')
  const { is_admin } = await resolveTeamContext(ctx, perms)
  if (!is_admin) throw err.forbidden(`无权限执行该操作（${perms.join('／')}）`)
  return true
}

// ─── requireAnyTeamPerm（全局管理权限） ────────────────────────

/**
 * catch 分支的 code 读取视图。为何要单独声明：本判据只认「Error 上挂了 code 且等于 403」，
 * 抛出的既可能是 ApiError（`code: number`），也可能是别的库里带 code 的 Error（值面不受本仓约束），
 * 故不窄化成 `instanceof ApiError`（那会改变判据）；code 声明为 unknown ＝ 不假装知道它的类型，
  * `=== 403` 严格比较即判据本身。
 */
interface ErrorWithCode extends Error { code?: unknown }

export async function requireAnyTeamPerm(ctx: AuthCtx, perm: string): Promise<boolean> {
  await requireUser(ctx)
  const { resolveVisibleTeamIds } = await import('./visible-teams.js')
  const scopeIds = await resolveVisibleTeamIds(ctx)
  if (!scopeIds.length) throw err.forbidden('暂无可用店铺')
  // 任一可见店有权限即放行；仅「无权限」拒绝（code 403）继续尝试其余店。
  // 非权限类异常（如参数错误）立即上抛，不被吞掉；全部店均无权限才拒绝。
  let lastErr: unknown = null
  for (const sid of scopeIds) {
    try {
      await requirePerm(ctx, perm, sid)
      return true
    } catch (e) {
      if (e instanceof Error && (e as ErrorWithCode).code === 403) {
        lastErr = e
        continue
      }
      throw e
    }
  }
  throw lastErr ?? err.forbidden(`无权限执行该操作（${perm}）`)
}
