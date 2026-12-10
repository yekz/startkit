// health_token_middleware.ts — /health 端点 token 认证
// 防止健康检查端点暴露内部状态给无来源请求（生产 nginx 层会兜底 444/deny，
// 但应用层加 token 可防御端口直暴露场景）
import { timingSafeEqual } from 'node:crypto'
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

export default class HealthTokenMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const expected = process.env.HEALTH_CHECK_TOKEN
    // 无配置 → 跳过 token 校验（本地开发默认）；有配置 → 必须命中
    if (expected) {
      const provided = ctx.request.header('x-health-token') || ctx.request.header('x-health-check-token') || ''
      const expBuf = Buffer.from(expected)
      const proBuf = Buffer.from(provided)
      // 长度不等时 timingSafeEqual 会抛错，先比长度；常量时间比较防时序侧信道
      const ok = expBuf.length === proBuf.length && timingSafeEqual(expBuf, proBuf)
      if (!ok) {
        ctx.response.status(401).json({ code: 401, msg: 'health check token invalid', data: null })
        return
      }
    }
    await next()
  }
}
