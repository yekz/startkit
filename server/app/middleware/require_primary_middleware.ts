// 旧 auth: ['user', 'primary'] → 调用 auth/team-access.requirePrimaryShopTeam
// 传入整个 body（不是 team_id），内部自动选择主店或老板跨店覆盖
// 约定 D8：错误统一 throw ApiError → 全局 handler 收口
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { AuthCtx } from '../auth/scope.js'
import { bodyPayload } from '../api/action-body.js'

export default class RequirePrimaryMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const data = bodyPayload(ctx.request)

    const { requirePrimaryShopTeam } = await import('../auth/team-access.js')
    await requirePrimaryShopTeam(ctx as unknown as AuthCtx, data)

    await next()
  }
}
