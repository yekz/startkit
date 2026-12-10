// require_user_middleware.ts — 必须已登录（路由级）
// 配合 auth_extract_middleware 使用：检查 ctx.auth_user 存在且 active
// 约定 D8：错误统一 throw ApiError → 全局 handler 收口
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { err } from '../services/util.js'
import { ctxAuthUser } from '../api/ctx-auth.js'

export default class RequireUserMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const user = ctxAuthUser(ctx)
    if (!user) {
      throw err.unauthorized('未登录或登录已过期')
    }
    await next()
  }
}
