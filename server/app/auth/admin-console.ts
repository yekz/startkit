// app/auth/admin-console.ts — 后台登录资格（按 `roles.scope` 准入）+ 可见店铺列表构建
//
// **scope 决定准入，不是角色名决定准入**。
//   platform → 平台域；tenant → 租户域；c → 一律拒绝后台登录；未知/空 → fail-closed 拒绝。
//   加角色不必改准入代码：`scopeAccessForEntry` 只认 scope 三档，不枚举角色名。
//   纯函数矩阵（4 角色 × 5 入口）落 tests/admin_console_scope.spec.ts，先写测试再改实现（§八 风险表）。
//
// DB 版 `canAccessAdminConsole` 的入参默认＝**成员行主键 `members.id`**（阶段 1 身份腿口径）。
//   但登录腿手里往往是 `users.id`（`users.id` 与 `members.id` 取值域重叠、不同源，传错会把
//   同号 members 行误当本人），故本函数收 **actor**（`{ id, openid }`）：有 openid 一律按
//   openid 锚取行，只有裸 id 时才按 members.id 语义取——归一实现单源＝
//   `services/lib/member-identity.actorMemberRows`，本文件不再自写第二份分支。
//   C 端用户能否进后台由纯函数矩阵（scope=c → 拒绝）与登录分流（不发 admin_sessions）共同判定。
import Roles from '../models/Roles.js'
import Teams from '../models/Teams.js'
import { ownerTeamIdsFromRows } from '../services/lib/owner-guard.js'
import { actorMemberRows } from '../services/lib/member-identity.js'
import type { IdentityActor } from '../services/lib/member-identity.js'
import { err } from '../services/util.js'
import { AdminConsoleTeamTransformer } from '../transformers/admin-console-team.js'
import type { AdminConsoleTeamDTO, AdminConsoleTeamRow } from '../transformers/admin-console-team.js'

/** 可见店条目（与 getVisibleTeamIds / VisibleTeam 同构，最小化依赖面） */
interface TeamMemberEntry {
  team_id: number
  role: string
  is_view: boolean
}

// ── 准入矩阵（纯函数，方案 §三 / §四 / §七） ─────────────────────

/** 五个登录入口（方案 §七「登录与会话」五行 + §四 双后台边界）。 */
export type AdminEntry =
  | 'platform_console'   // SaaS 管理后台 /platform/*
  | 'tenant_console'     // 租户后台 /app/*
  | 'mp_b'               // 小程序 B 端（members）
  | 'mp_c'               // 小程序 C 端（users）
  | 'impersonation'      // 平台管理员只读进入租户后台（Q5）

export type AdminDomain = 'platform' | 'tenant' | 'c'
export type AdminMode = 'full' | 'readonly'

export interface ScopeAccess {
  allowed: boolean
  domain: AdminDomain | null
  /** full=可读写；readonly=只读查看（平台 impersonation）；null=拒绝 */
  mode: AdminMode | null
}

const DENY: ScopeAccess = { allowed: false, domain: null, mode: null }

const REGISTERED_ENTRIES: readonly string[] = [
  'platform_console', 'tenant_console', 'mp_b', 'mp_c', 'impersonation',
]

/**
 * 按 `roles.scope` 判定某角色能否进入某入口，并给出落地域名与读写模式。
 * 这是后台准入的**唯一纯函数判据**：不读库、不认角色名，加角色不改此函数。
 * 未登记的入口 / 未知 scope 一律 fail-closed 拒绝。
 */
export function scopeAccessForEntry(
  scope: string | null | undefined,
  entry: string,
): ScopeAccess {
  if (!REGISTERED_ENTRIES.includes(entry)) return DENY
  switch (scope) {
    case 'platform':
      if (entry === 'platform_console') return { allowed: true, domain: 'platform', mode: 'full' }
      // Q5：平台管理员进入租户后台只读查看，写类 handler 由服务层拒绝
      if (entry === 'impersonation') return { allowed: true, domain: 'tenant', mode: 'readonly' }
      return DENY
    case 'tenant':
      if (entry === 'tenant_console' || entry === 'mp_b') {
        return { allowed: true, domain: 'tenant', mode: 'full' }
      }
      return DENY
    case 'c':
      if (entry === 'mp_c') return { allowed: true, domain: 'c', mode: 'full' }
      return DENY
    default:
      return DENY
  }
}

/**
 * 后台登录资格判定（DB 版）：本人 active 成员行挂的角色里，
 *   · 任一 active 老板档成员行 → 放行（老板判定委托 owner-guard 单源守卫，G-OW-4）；
 *   · scope=platform → 放行（平台域）；
 *   · scope=tenant 且角色权限集含 `admin.login` → 放行（租户域，§四 准入）；
 *   · scope=c / 未知 → 拒绝（fail-closed）。
 * 作用域由 `roles.scope` 决定，不查角色名；老板判据不自写第二份（不本地比对 role/status）。
 *
 * 入参收 actor（`{ id, openid }` 或裸 members.id）：登录腿手里是 `users.id` 时必须连 openid
 * 一起给，否则按 members.id 语义取到的是同号的别人。取行归一只走 `actorMemberRows`。
 */
export async function canAccessAdminConsole(actor: IdentityActor): Promise<boolean> {
  const rows = await actorMemberRows(actor)
  if (!rows.length) return false

  // G-OW-4：老板判定委托 owner-guard 单源（成员表 active 老板档成员行），不在此重写判据。
  if (ownerTeamIdsFromRows(rows).length) return true

  const roleIds = [...new Set(
    rows
      .filter((r) => r.status === 'active')
      .map((r) => (r.role_id != null ? Number(r.role_id) : null))
      .filter((n): n is number => n != null && Number.isFinite(n) && n > 0)
  )]
  if (!roleIds.length) return false

  const roles = await Roles.query().whereIn('id', roleIds).exec()
  return roles.some((r) => {
    if (r.scope === 'platform') return true
    if (r.scope !== 'tenant') return false
    let perms: string[]
    try { perms = JSON.parse(r.permissions || '[]') } catch { perms = [] }
    return Array.isArray(perms) && perms.includes('admin.login')
  })
}

// 已随权限点与两端积分页一并下线。

/**
 * 后台准入闸（异常形态）：准入判据仍只有 `canAccessAdminConsole` 一份，
 * 本函数只负责把 false 转成 `err.forbidden`。收口在此的理由：扫码登录 / 选择租户
 * 两条腿原各写一遍同款拒绝点，合并后只剩一个审计落点（CP-02-C 手写拒绝点棘轮）。
 */
export async function assertAdminConsoleAccess(actor: IdentityActor): Promise<void> {
  if (!(await canAccessAdminConsole(actor))) throw err.forbidden('暂无后台访问权限')
}

/** 构建可见店铺列表：白名单 members → team 文档 + my_role/is_view；owner 可见已删店，非 owner 不可见；sort_order 排序。
 *  条目形状单源 = transformers/admin-console-team.ts 的 AdminConsoleTeamDTO（body 里逐条经该 transformer 产出）。 */
export async function collectTeams(members: TeamMemberEntry[]): Promise<AdminConsoleTeamDTO[]> {
  const teams: AdminConsoleTeamDTO[] = []
  if (members && members.length) {
    const ids = members.map((m) => m.team_id).filter(Boolean)
    const rows = await Teams.withTrashed(Teams.query().whereIn('id', ids)).exec() // 含软删店（不过滤）
    const memberByTeam = new Map(members.map((m) => [m.team_id, m]))
    // 出网走 transformers/admin-console-team.ts 显式白名单（22 键 = Teams serialize 全 20 列
    //   + my_role + is_view），禁裸展开模型实例。
    //   my_role/is_view 属本投影的派生读面，按 TeamTransformer::list 的先例经实例临时属性注入。
    for (const s of rows) {
      const m = memberByTeam.get(s.id)
      if (!m) continue
      if (!(m.role === 'owner' || s.status !== 'deleted')) continue
      const row = s as unknown as AdminConsoleTeamRow
      row.my_role = m.role
      row.is_view = m.is_view
      teams.push(AdminConsoleTeamTransformer.item(row))
    }
  }
  teams.sort((a, b) =>
    (Number(a.sort_order) || 999) - (Number(b.sort_order) || 999) ||
    String(a.id).localeCompare(String(b.id))
  )
  return teams
}
