// app/controllers/PlatformController.ts — SaaS 平台域最小集（阶段 2 第 2 片）
//
// 6 枚 action 对应方案 §三 的 5 个平台权限点，注册见 api/registry.ts：
//   platform.tenant.list / platform.account.list / platform.config.list
//   / platform.audit.list / platform.member.list / platform.impersonate.start
//   platform.member.list 复用 platform.impersonate 权限点（唯一消费方是只读进入选身份）。
// 准入由 registry 的 `platform` 鉴权步（requirePlatformPerm）在服务层强制，
// 本文件的 handler 只做真实查表与最小投影，不自行判权限。
//
// 查表与模型直连一律收在 `services/platform.ts`（DP-05-A / CP-06-A 结构债棘轮），
// 本文件只负责鉴权后的出参组装；出网白名单投影的口径也写在那里的服务层。
import type { HttpContext } from '@adonisjs/core/http'
import { actionBody } from '../api/action-body.js'
import { toPositiveInt } from '../utils/to-int.js'
import { err } from '../services/util.js'
import type { ResolvedSession } from '../auth/login-router.js'
import { startPlatformImpersonation } from '../auth/impersonate.js'
import {
  listTenants, listPlatformAccounts, listGlobalConfigs, listGlobalAuditLogs,
  listPlatformMembers,
} from '../services/platform.js'

/** 平台会话由 auth_extract_middleware 注入，HttpContext 类型无此槽，按写入侧真实形状读取。 */
function platformSessionOf(ctx: HttpContext): ResolvedSession | null {
  return (ctx as unknown as { admin_session?: ResolvedSession | null }).admin_session ?? null
}

/** 租户（团队）列表：跨租户，§四「全部租户」下拉的数据源。 */
export async function tenantList({ response }: HttpContext) {
  const tenants = await listTenants()
  return response.status(200).json({ code: 0, msg: 'ok', data: { tenants, total: tenants.length } })
}

/** 平台账号列表：平台管理员不隶属任何租户，由 platform_admins 单表承载。 */
export async function accountList({ response }: HttpContext) {
  const accounts = await listPlatformAccounts()
  return response.status(200).json({ code: 0, msg: 'ok', data: { accounts, total: accounts.length } })
}

/** 全局配置列表：只回显键与「是否已配置」，值一律不回显（配置中心敏感值口径）。 */
export async function configList({ response }: HttpContext) {
  const configs = await listGlobalConfigs()
  return response.status(200).json({ code: 0, msg: 'ok', data: { configs, total: configs.length } })
}

/** 全局审计列表：最近 100 条，跨租户；before/after 明细不进列表出参。 */
export async function auditList({ response }: HttpContext) {
  const logs = await listGlobalAuditLogs()
  return response.status(200).json({ code: 0, msg: 'ok', data: { logs, total: logs.length } })
}

/** 平台域成员列表：按 team_id 取 active 成员，供只读进入时选身份。 */
export async function memberList(ctx: HttpContext) {
  const teamId = toPositiveInt(actionBody(ctx.request).team_id)
  if (teamId == null) throw err.badRequest('缺少 team_id')
  const members = await listPlatformMembers(teamId)
  return ctx.response.status(200).json({ code: 0, msg: 'ok', data: { members, total: members.length } })
}

/**
 * 平台管理员以目标租户成员身份只读进入（Q5）。
 * 权限点 platform.impersonate 已由 registry 的 platform 鉴权步校验；
 * startPlatformImpersonation 服务层再校验平台角色、租户与成员归属并留痕。
 */
export async function impersonateStart(ctx: HttpContext) {
  const data = actionBody(ctx.request)
  const teamId = toPositiveInt(data.team_id)
  const memberId = toPositiveInt(data.member_id)
  if (teamId == null || memberId == null) throw err.badRequest('缺少 team_id / member_id')

  const session = platformSessionOf(ctx)
  if (!session) throw err.unauthorized('未登录')
  const result = await startPlatformImpersonation({
    adminId: session.userId,
    teamId,
    memberId,
  })
  return ctx.response.status(200).json({ code: 0, msg: 'ok', data: result })
}
