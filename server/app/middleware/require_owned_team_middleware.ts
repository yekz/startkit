import type { AuthCtx } from '../auth/scope.js'
// require_owned_team_middleware.ts — 店铺 owner 鉴权（可操作任意状态店铺，含停用/软删店）
// 旧 auth: ['user', 'owned'] → 调用 auth/team-access.requireOwnedTeam
// 与 require_owner 区别：不过 requireTeamAccess 的「店必须 active」闸，供 restore/del 等
// 状态流转入口用；老板判据仍是成员表 active owner 行（单源见 services/lib/owner-guard）。
// 约定 D8：错误统一 throw ApiError → 全局 handler 收口
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { err } from '../services/util.js'
import { bodyNumber } from '../api/action-body.js'

export default class RequireOwnedTeamMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: { teamKey?: string } = {}) {
    const teamKey = options.teamKey || 'team_id'
    // RESTful 路由（/api/teams/:id）id 在 URL 参数；旧协议 POST /api 才在 body.team_id
    const teamId = Number(ctx.params[teamKey] || ctx.params.id)
      || bodyNumber(ctx.request, teamKey) || Number(ctx.request.input(teamKey))

    if (!teamId) {
      throw err.badRequest('缺少店铺 ID')
    }

    const { requireOwnedTeam } = await import('../auth/team-access.js')
    await requireOwnedTeam(ctx as unknown as AuthCtx, teamId)

    await next()
  }
}
