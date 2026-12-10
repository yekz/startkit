// otel_attributes_middleware.ts — 给当前活跃的 HTTP span 注入业务上下文
// 放 router.use 最后，此时 auth_extract 已注入 auth_user，bodyparser 已解析 body.team_id
import logger from '@adonisjs/core/services/logger'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import { actorNameOf } from '../services/util.js'
import { bodyValue } from '../api/action-body.js'
import { ctxAuthUser, ctxState, type CtxState } from '../api/ctx-auth.js'

export default class OtelAttributesMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    // 先放行，保证 handler 正常执行；after next() 再给 span 加属性
    // 这样即使 setAttributes 抛错也不会影响请求本身
    await next()

    try {
      const authUser = ctxAuthUser(ctx)
      const state: CtxState = ctxState(ctx) || {}
      const rawTeamId = bodyValue(ctx.request, 'team_id')

      const attrs: Record<string, string | number> = {}
      if (authUser?.id) attrs['app.user.id'] = Number(authUser.id)
      const userName = actorNameOf(authUser)
      if (userName) attrs['app.user.name'] = userName
      if (state.teamId) attrs['app.team.id'] = Number(state.teamId)
      if (rawTeamId && !state.teamId) attrs['app.team.id'] = Number(rawTeamId)

      if (Object.keys(attrs).length > 0) {
        // 动态 import 避免启动时循环依赖
        const { setAttributes } = await import('@adonisjs/otel/helpers')
        setAttributes(attrs)
      }
    } catch (e) {
      // 可观测性埋点是旁路能力，写 span 属性失败绝不影响响应
      logger.debug({ err: e }, '[otel] 写 HTTP span 属性失败（旁路，不影响响应）')
    }
  }
}
