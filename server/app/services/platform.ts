// app/services/platform.ts — 平台域读腿
//
// 6 枚 platform.* action 的查表落点收在本层：controller 只做鉴权后的出参组装，
// 不直连模型、不建查询（DP-05-A / CP-06-A 结构债棘轮：新增聚合必须落 services/）。
//
// 出网口径（安全）：一律显式白名单投影，不裸展开模型——
//   · 全局配置只回「键 + 是否已配置」，值不回显（配置中心含敏感项）；
//   · 审计列表只给元信息，before/after 明细不进列表出参（可能含业务数据）。
//   · 成员列表只给成员主键与展示名，openid / 手机号 / 邀请码一律不回显。
import Teams from '../models/Teams.js'
import PlatformAdmins from '../models/PlatformAdmins.js'
import GlobalConfig from '../models/GlobalConfig.js'
import AuditLogs from '../models/AuditLogs.js'
import Members from '../models/Members.js'
import TenantConfigs from '../models/TenantConfigs.js'
import { CONFIG_KEYS } from './lib/canon-config.generated.js'

/** 租户（团队）列表：跨租户，§四「全部租户」下拉的数据源。 */
export async function listTenants() {
  const rows = await Teams.query().orderBy('id', 'asc').exec()
  return rows.map((t) => ({
    id: t.id,
    name: t.name,
    status: t.status,
    plan: t.plan,
    created_at: t.created_at,
  }))
}

/** 平台账号列表：平台管理员不隶属任何租户，由 platform_admins 单表承载。 */
export async function listPlatformAccounts() {
  const rows = await PlatformAdmins.query().orderBy('id', 'asc').exec()
  return rows.map((a) => ({
    id: a.id,
    openid: a.openid,
    role_id: a.role_id,
    nickname: a.nickname,
    status: a.status,
  }))
}

/** 全局配置列表：键 + 覆盖层级 + 是否已配置 + 覆盖租户数（值一律不回显）。 */
export async function listGlobalConfigs() {
  const [rows, overrides] = await Promise.all([
    GlobalConfig.query().orderBy('key', 'asc').exec(),
    TenantConfigs.query().select('config_key').groupBy('config_key').count('* as n').exec(),
  ])
  const dbSet = new Set(rows.filter((c) => c.value != null && c.value !== '').map((c) => String(c.key)))
  const overrideCounts = new Map<string, number>()
  for (const r of overrides as unknown as Array<{ config_key?: string; n?: number | string }>) {
    if (r.config_key) overrideCounts.set(String(r.config_key), Number(r.n ?? 0))
  }
  return CONFIG_KEYS.map((reg) => ({
    key: reg.key,
    scope: reg.scope === 'tenant' ? 'tenant' as const : 'platform' as const,
    value_set: dbSet.has(reg.key),
    tenant_overrides: overrideCounts.get(reg.key) ?? 0,
  }))
}

/** 全局审计列表：按 id 倒序取最近 limit 条，跨租户。 */
export async function listGlobalAuditLogs(limit = 100) {
  const rows = await AuditLogs.query().orderBy('id', 'desc').limit(limit).exec()
  return rows.map((l) => ({
    id: l.id,
    team_id: l.team_id,
    user_id: l.user_id,
    action: l.action,
    target_type: l.target_type,
    target_id: l.target_id,
    created_at: l.created_at,
  }))
}

/** 平台域成员列表：按租户取 active 成员，供只读进入时选身份。 */
export async function listPlatformMembers(teamId: number) {
  const rows = await Members.query()
    .where('team_id', teamId)
    .where('status', 'active')
    .orderBy('id', 'asc')
    .exec()
  return rows.map((m) => ({
    id: m.id,
    team_id: m.team_id,
    nickname: m.nickname,
    display_name: m.display_name,
    role_id: m.role_id,
    status: m.status,
  }))
}
