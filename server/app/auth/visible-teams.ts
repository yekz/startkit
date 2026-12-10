// app/auth/visible-teams.ts — 鉴权子模块（可见租户白名单 + 跨租户上下文）
// 依赖方向：
//   - 顶层 import：services/lib/member-identity（档位换算）＋ services/lib/grant-rows（按角色取点的单请求读）
//     ＋ services/lib/team-snapshot（`teams` 行的进程内 TTL 快照，第二十二批·候选丁乙）
//   - 惰性 import（函数体内）：rbac（effectivePermsForTeam）——循环引用
//
// ctxMemo 机制 → 用 ctx.state 单请求缓存（_cachedVisible / _cachedTeamContext）
//
// 【可见集的唯一来源】本人（同一 openid）名下的 active 成员行。角色就长在成员行上，
//   没有「另建一张授权行把人放进他不在册的租户」这条路，故 is_view 恒 false——
//   留着它是出网投影的键位（admin-console-team 的 my_role/is_view），不是第二种可见性。

import type { AuthCtx } from './scope.js'

import type Members from '../models/Members.js'
import { teamRowsByIds, activeTeamIdsAmong } from '../services/lib/team-snapshot.js'
import { tenantRoleKeyOf } from '../services/lib/member-identity.js'
import { toPositiveInt } from '../utils/to-int.js'
import { actorMemberRowsForRequest } from '../services/member-resolution.js'
import { ownerTeamIdsFromRows } from '../services/lib/owner-guard.js'

export interface VisibleTeam {
  team_id: number
  /** 取值域＝members.id（身份行主键） */
  user_id: number
  role: string
  status: string
  /** 恒 false：可见集只有「在册」一条来源，没有第二种授权可见性 */
  is_view: boolean
}

/**
 * 本文件在 ctx.state 上写的两枚定形 memo 键（键清单＝下面全部读写点，别无他键）。
 * 同一枚袋上还另有两枚由别处写入的 memo 键，本文件经函数取用、不直接读写：
 *   · `_cachedMembershipRows` ← services/member-resolution.ts 的 `actorMemberRowsForRequest`；
 *   · `_cachedRolePermsByRole` ← services/lib/grant-rows.ts
 *     （本文件的按角色取点全走该件，与 rbac 共用同一枚缓存）。
 * ctx.state 的值面按 AuthCtx 声明为 unknown（同一枚袋还要装 AuthScope 的定型槽），
 * 而这里读写的是 number[] / VisibleTeam[] 等具形值 ⇒ 两侧不同源，各读写点取本视图收窄。
 * 键的**存在性**由读写点的 `if (memo[cacheKey])` 真值判定守卫，本视图只定值形状，故声明为非可选。
 */
interface VisibleMemo {
  _cachedVisible: VisibleTeam[]
  _cachedTenantTeamIds: number[]
}

/** `_cachedTeamContext_<adminPerms>` 分组的值形状（键名随 adminPerms 组合动态拼接 ⇒ 用 Record 定值面） */
type TeamContextEntry = { team_ids: number[]; is_admin: boolean }

/** 成员行 → 可见租户条目（档位名换算见 member-identity，权限点另按 role_id 解析）。
 *  `user_id` 取**该行自己的**主键：同一 openid 在各租户各有一行，逐行 id 才是「这一租户里的身份」。 */
function visibleTeamOfRow(m: Members): VisibleTeam {
  return {
    team_id: Number(m.team_id),
    user_id: Number(m.id),
    role: tenantRoleKeyOf(m.role_id) ?? 'staff',
    status: m.status ?? 'active',
    is_view: false,
  }
}

// ─── getVisibleTeamIds ────────────────────────────────────────

export async function getVisibleTeamIds(ctx: AuthCtx): Promise<VisibleTeam[]> {
  // 身份锚＝openid（`auth_user` 可能是 PlatformAdmins／Members／Users 三种实例之一，`.id` 不同空间；
  // 无 openid 的伪 ctx 退回 id 锚，语义见 member-resolution 的 actorMemberRowsForRequest）
  const actor = ctx.auth_user
  if (actor?.id == null && !actor?.openid) return []

  // 【事务一致性】事务内调用须传 ctx._trx：否则查询走连接池另一条连接，读不到事务内未提交的写入
  const trx = ctx._trx ?? ctx.trx

  // ctx 级缓存（单请求共享）
  const memo = (ctx.state || (ctx.state = {})) as unknown as VisibleMemo // 双段转达：袋值面 unknown，本键写入 VisibleTeam[]
  const cacheKey = '_cachedVisible'
  if (memo[cacheKey]) return memo[cacheKey]

  // 单请求成员行预取：无事务时一次读回该人全部身份行，下面的可见集与老板扇出共用它。
  // 事务内 `rows` 恒为逐字现查（事务里未提交的成员写入必须被读到）。
  const rows = await actorMemberRowsForRequest(ctx, actor, trx)
  const result: VisibleTeam[] = rows
    .filter((r) => r.status === 'active' && Number.isFinite(Number(r.team_id)))
    .map((r) => visibleTeamOfRow(r))

  memo[cacheKey] = result
  return result
}

// ─── getTenantTeamIds ─────────────────────────────────────────
// 读侧口径（租户并集）＝「本人任老板的 active 租户」∪「getVisibleTeamIds 的在册租户」。
// 【本函数只答归属，不答可读性】原「按建档人把店串成连锁」的锚已随 `teams.owner_id` 删除——
// 一行 members 就是一个租户的身份，租户不再由「哪个人的店」推导，故并集就是本人名下全部在册租户。
// 与 getVisibleTeamIds 仍是两个函数、两套语义，禁合并——后者是逐店 requireTeamAccess 的
// 店围栏数据源；本函数 = 读聚合范围 ∪ 全局资源写动作的租户归属闸口径（ItemService.assertMasterInTenant）。
// 无登录态 → 返回空数组（自身不抛错，由调用方决定 forbidden/notFound）。

export async function getTenantTeamIds(ctx: AuthCtx): Promise<number[]> {
  const actor = ctx.auth_user
  if (actor?.id == null && !actor?.openid) return []

  // 【事务一致性】与 getVisibleTeamIds 同口径：事务内调用须走 ctx._trx/ctx.trx
  // 事务腿在 team-snapshot 里既不读也不写快照，现查。
  const trx = ctx._trx ?? ctx.trx

  // ctx 级缓存（单请求共享）
  const memo = (ctx.state || (ctx.state = {})) as unknown as VisibleMemo // 双段转达同 _cachedVisible：本键写入 number[]
  const cacheKey = '_cachedTenantTeamIds'
  if (memo[cacheKey]) return memo[cacheKey]

  // 老板店集合的读源：一律走 openid 锚的单请求成员行预取（trx 腿恒逐字现查），判据仍见 owner-guard。
  // 两腿合并成一条：`activeOwnerTeamIds(memberId)` 的内部就是「按人取老板租户 ∩ 活店」，
  // 而 rows 已经在手（父集），故直接按行派生后求交，省掉那枚按 memberId 的重复取行。
  const rows = await actorMemberRowsForRequest(ctx, actor, trx)
  const myOwnedTeamIds = await activeTeamIdsAmong(ownerTeamIdsFromRows(rows), trx)

  const merged = new Set<number>(myOwnedTeamIds)
  for (const v of await getVisibleTeamIds(ctx)) {
    if (v.team_id) merged.add(v.team_id)
  }

  // 【软删店收口】并集后统一按活店求交：在册分支只给 active 行，老板分支含停用店
  // ⇒ 在这一处收口，两条读路径共用，结果恒不含软删店。
  let ids = [...merged]
  if (ids.length) {
    const live = await teamRowsByIds(ids, trx)
    const liveIds = new Set(live.map((s) => Number(s.id)))
    ids = ids.filter((id) => liveIds.has(id))
  }
  memo[cacheKey] = ids
  return ids
}

// ─── resolveTeamContext ───────────────────────────────────────

export async function resolveTeamContext(
  ctx: AuthCtx,
  adminPerms: string[] = []
): Promise<{ team_ids: number[]; is_admin: boolean }> {
  // 按 adminPerms 分键缓存
  // 双段转达：袋值面 unknown，本组键（键名随 adminPerms 拼接）写入的都是同一形状的 team context
  const memo = (ctx.state || (ctx.state = {})) as unknown as Record<string, TeamContextEntry>
  const cacheKey = `_cachedTeamContext_${adminPerms.join(',')}`
  if (memo[cacheKey]) return memo[cacheKey]

  const actor = ctx.auth_user
  if (actor?.id == null && !actor?.openid) return { team_ids: [], is_admin: false }

  const visible = await getVisibleTeamIds(ctx)
  const visibleIds = visible.map((v) => v.team_id).filter(Boolean)

  // 老板店集合：成员行读自单请求预取（上面 getVisibleTeamIds 已取回同一批行），
  // 「∩ 活店」那半走 team-snapshot ⇒ 与 `activeOwnerTeamIds(memberId, ownedIds)` 同判据，
  // 取行那半走 openid 锚（`auth_user.id` 不一定是 members.id）。
  const rows = await actorMemberRowsForRequest(ctx, actor, ctx._trx ?? ctx.trx)
  const ownedIds = await activeTeamIdsAmong(ownerTeamIdsFromRows(rows), ctx._trx ?? ctx.trx)

  const teamIds = [...new Set([...visibleIds, ...ownedIds])]

  // owner 护栏（②保留）：任一可见店持 active 老板档成员行 → is_admin（判据单源见 owner-guard）
  let isAdmin = ownerTeamIdsFromRows(rows).length > 0 || ownedIds.length > 0

  // 非 owner 的 admin 判定：逐店有效权限点 ∩ adminPerms
  if (!isAdmin && adminPerms.length) {
    const { effectivePermsForTeam } = await import('./rbac.js')
    // 分批并行（每批 4 店），短路退出
    for (let i = 0; i < teamIds.length; i += 4) {
      const chunk = teamIds.slice(i, i + 4)
      const hits = await Promise.all(
        chunk.map(async (sid) => {
          const perms = await effectivePermsForTeam(ctx, sid)
          return adminPerms.some((p) => perms.includes(p))
        })
      )
      if (hits.some(Boolean)) {
        isAdmin = true
        break
      }
    }
  }

  const result = { team_ids: teamIds, is_admin: isAdmin }
  memo[cacheKey] = result
  return result
}

// ─── resolveVisibleTeamIds ────────────────────────────────────

export async function resolveVisibleTeamIds(ctx: AuthCtx, data: Record<string, unknown> = {}): Promise<number[]> {
  const { team_ids } = await resolveTeamContext(ctx)
  // F1 容错：旧前端 `team_id: "1"`（数字字符串）→ toPositiveInt 收为 1
  const requested = toPositiveInt(data.team_id)
  if (requested && requested !== -1 /* '__all__' sentinel */) {
    return team_ids.includes(requested) ? [requested] : []
  }
  return team_ids
}
