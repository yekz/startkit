// 分层：controller 只做「校验 → 委托 service → 出参」；聚合全在 AuditMonthlyService。
// 鉴权：ACTION_META['audit.monthly'] = { auth: ['user'], gated_in_handler: 'owner' }
//       本 action 无独立权限点，权限门由 handler 内店主护栏承担，
//       与 audit.list／audit.export 同口径，见 server/app/api/registry.ts。
import type { HttpContext } from '@adonisjs/core/http'
import type { AuthCtx } from '../auth/scope.js'
import { validateSchema } from '../validators/validate.js'
import { auditMonthlySchema, auditMonthlyMessages } from '../validators/audit.js'
import { monthlyReport, type AuditSection, ALL_SECTIONS } from '../services/AuditMonthlyService.js'
import { today, err } from '../services/util.js'
import { getVisibleTeamIds, resolveTeamContext } from '../auth/visible-teams.js'
import { assertAnyTeamOwner } from '../services/lib/owner-guard.js'
import { actionBody } from '../api/action-body.js'

/** 当前东八区月 YYYY-MM */
function currentMonth(): string {
  return today().slice(0, 7)
}

/**
 * 入参：{ team_id?, all?, month?, sections? }
 * - all=true：按调用者可见店（getVisibleTeamIds 白名单）聚合（全部店铺支持）
 * - 缺省：单店，须传 team_id
 * 出参：AuditMonthlyService.monthlyReport 返回的 MonthlyReport（team_scope = single | all）
 */
export async function monthly(ctx: HttpContext & { auth_user?: { id: number; openid: string } }) {
  const { request, response } = ctx
  // 本 action 无独立权限点，权限门由 handler 内店主护栏承担（单源 owner-guard）。
  await assertAnyTeamOwner(ctx.auth_user, '月度审计仅老板可查看')
  const body = actionBody(request)
  const data = await validateSchema(auditMonthlySchema, body, auditMonthlyMessages)

  const month = typeof data.month === 'string' ? data.month : currentMonth()
  const raw = data.sections as readonly string[] | undefined
  const sections: AuditSection[] = raw && raw.length
    ? (raw.filter((s) => (ALL_SECTIONS as string[]).includes(s)) as AuditSection[])
    : []

  let teamIds: number[]
  if (data.all === true) {
    const visible = await getVisibleTeamIds(ctx as AuthCtx)
    teamIds = [...new Set(visible.map((v) => v.team_id).filter((x): x is number => Number.isFinite(x) && x > 0))]
    if (!teamIds.length) throw err.badRequest('无可见店铺')
  } else {
    if (!data.team_id) throw err.badRequest('缺少店铺 ID')
    // U-P0-18（批次二）：单店分支必须过可见域校验，禁任意 team_id 直读他店月报
    const sid = Number(data.team_id)
    const { team_ids: scopeIds } = await resolveTeamContext(ctx as AuthCtx)
    if (!scopeIds.includes(sid)) throw err.forbidden('无权访问该店铺')
    teamIds = [sid]
  }

  const report = await monthlyReport(teamIds, month, sections)
  return response.json({ code: 0, msg: 'ok', data: report })
}
