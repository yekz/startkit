// server/app/services/DevQuickUsersService.ts — dev-only 快速登录候选名单
//
// 用途：本地开发/测试时，登录页列出「能进后台的账号」供一键登录。
// 只在 NODE_ENV=development|test 由 admin.loginQr 下发；生产不返回，避免暴露账号名单。
//
// 落点：查询与投影收在 service，controller 只做环境判定与出网。
//   （后端结构债闸 CP-06-A 要求 controller 不直连 model）
import PlatformAdmins from '../models/PlatformAdmins.js'
import Members from '../models/Members.js'
import Teams from '../models/Teams.js'
import Roles from '../models/Roles.js'

export interface DevQuickUser {
  openid: string
  name: string
  kind: 'platform' | 'tenant'
  role: string
  team_name?: string
}

/**
 * 在职平台管理员 + 在职租户成员，按 openid 去重（平台优先）。
 * 已移除成员（removed_at 非空）与停用账号不出现。
 */
export async function listDevQuickUsers(): Promise<DevQuickUser[]> {
  const [platformRows, memberRows] = await Promise.all([
    PlatformAdmins.query().where('status', 'active').orderBy('id'),
    Members.query().where('status', 'active').whereNull('removed_at').orderBy('id'),
  ])

  const teamIds = [...new Set(memberRows.map((m) => m.team_id).filter((v): v is number => v != null))]
  const roleIds = [...new Set(
    [...platformRows.map((p) => p.role_id), ...memberRows.map((m) => m.role_id)]
      .filter((v): v is number => v != null),
  )]
  const teamRows = teamIds.length ? await Teams.query().whereIn('id', teamIds) : []
  const roleRows = roleIds.length ? await Roles.query().whereIn('id', roleIds) : []
  const teamName = new Map(teamRows.map((t) => [t.id, t.name]))
  const roleName = new Map(roleRows.map((r) => [r.id, r.name]))

  const out: DevQuickUser[] = []
  const seen = new Set<string>()
  for (const p of platformRows) {
    if (!p.openid || seen.has(p.openid)) continue
    seen.add(p.openid)
    out.push({
      openid: p.openid,
      name: p.display_name || p.nickname || '平台管理员',
      kind: 'platform',
      role: p.role_id != null ? roleName.get(p.role_id) ?? '平台' : '平台',
    })
  }
  for (const m of memberRows) {
    if (!m.openid || seen.has(m.openid)) continue
    seen.add(m.openid)
    out.push({
      openid: m.openid,
      name: m.display_name || m.nickname || '租户成员',
      kind: 'tenant',
      role: m.role_id != null ? roleName.get(m.role_id) ?? '成员' : '成员',
      ...(m.team_id != null ? { team_name: teamName.get(m.team_id) ?? '' } : {}),
    })
  }
  return out
}
