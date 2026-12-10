import type { AuthCtx } from '../auth/scope.js'
// require_any_perm_middleware.ts — 跨店平台级权限鉴权（不绑定具体店铺）
// 旧 auth: ['user', 'anyperm'] + perms: 'admin.manage' → 调用 auth/rbac.requireAnyPerm
// options: { perms: string }
// 约定 D8：错误统一 throw ApiError → 全局 handler 收口
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

export default class RequireAnyPermMiddleware {
  async handle(ctx: HttpContext, next: NextFn, options: { perms: string }) {
    const { requireAnyPerm } = await import('../auth/rbac.js')
    await requireAnyPerm(ctx as unknown as AuthCtx, options.perms)

    await next()
  }
}
