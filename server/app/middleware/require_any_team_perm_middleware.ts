import type { AuthCtx } from '../auth/scope.js'
// require_any_team_perm_middleware.ts — 全局管理权限鉴权（任一可见店有该 perm 即可）
// 旧 auth: ['user', 'anyteamperm'] + perms: 'expense.review' → 调用 auth/rbac.requireAnyTeamPerm
// options: { perms: string }
// 约定 D8：错误统一 throw ApiError → 全局 handler 收口
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

export default class RequireAnyTeamPermMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: { perms: string }) {
    const { requireAnyTeamPerm } = await import('../auth/rbac.js')
    await requireAnyTeamPerm(ctx as unknown as AuthCtx, options.perms)

    await next()
  }
}
