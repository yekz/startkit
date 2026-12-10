// require_team_access_middleware.ts — 店铺访问鉴权
// 旧 auth: ['user', 'store'] → 调用 auth/team-access.requireTeamAccess
// 注入 ctx.state.teamId / ctx.state.team / ctx.state.role / ctx.state.perms / ctx.state.member
// 约定 D8：错误统一 throw ApiError → 全局 handler 收口
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { err } from '../services/util.js'
import type { AuthCtx } from '../auth/scope.js'
import { bodyNumber } from '../api/action-body.js'

export default class RequireTeamAccessMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: { teamKey?: string } = {}) {
    const teamKey = options.teamKey || 'team_id'
    const teamId = bodyNumber(ctx.request, teamKey) || Number(ctx.request.input(teamKey))

    if (!teamId) {
      throw err.badRequest('缺少店铺 ID')
    }

    const { requireTeamAccess } = await import('../auth/team-access.js')
    await requireTeamAccess(ctx as unknown as AuthCtx, teamId)

    await next()
  }
}
