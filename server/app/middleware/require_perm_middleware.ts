// require_perm_middleware.ts — 具体权限点鉴权（需先过 team_access）
// 旧 auth: ['user', 'store', 'perm'] + perms: 'expense.review' → 调用 auth/rbac.requirePerm
// options: { perms: string, teamKey?: string }
// 约定 D8：错误统一 throw ApiError → 全局 handler 收口，中间件不直接写响应
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { err } from '../services/util.js'
import { bodyNumber } from '../api/action-body.js'
import type { CtxState } from '../api/ctx-auth.js'

export default class RequirePermMiddleware {
  async handle(ctx: HttpContext & { state?: CtxState }, next: NextFn, options: { perms: string; teamKey?: string }) {
    const teamKey = options.teamKey || 'team_id'
    const teamId = bodyNumber(ctx.request, teamKey) || Number(ctx.request.input(teamKey))

    if (!teamId) {
      throw err.badRequest('缺少店铺 ID')
    }

    // 确保 team-access 已注入 ctx.state
    if (!ctx.state?.teamId || ctx.state.teamId !== teamId) {
      const { requireTeamAccess } = await import('../auth/team-access.js')
      await requireTeamAccess(ctx, teamId)
    }

    const { requirePerm } = await import('../auth/rbac.js')
    await requirePerm(ctx, options.perms, teamId)

    await next()
  }
}
