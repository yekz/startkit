// json_body_middleware.ts — 兼容垫片（官方 bodyparser 收敛）
//
// 解析由官方 `@adonisjs/bodyparser` 完成（挂在 start/kernel.ts，位于本中间件之前）。
// 官方解析器遇坏 JSON 抛 SyntaxError、且支持 multipart/form；本中间件只保留
// 「把官方解析结果镜像到协议读取面」的兼容职责：
//   - `(request as any).body_`（协议 POST /api + action 入口的读取面；**消费侧唯一入口 =
//     `api/action-body.ts::actionBody()`**，本槽位禁止散装 cast；`ApiController.ts` 在鉴权后
//     把本 action 的载荷覆盖注入到这里，故消费方拿到的是 data 而非信封）
//   - `(request as any).raw_body_`（原始 body 字符串）
//   - 无 body 的请求（GET 等）官方 body() 返回空体 → 垫片给 `{}`。
//
// 坏 JSON 守卫不在本层：官方 bodyparser 解析坏 JSON 抛 SyntaxError → 冒泡到全局异常处理器
// （app/exceptions/handler.ts），在那里统一识别并返 400（见该文件注释）。
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

// 协议读取面边界声明形状：body_／raw_body_ 为运行时注入槽、rawBody 系 bodyparser 宏
//（Request 声明面均缺位），垫片按「可能是函数」探测。
type LegacyReq = { body(): unknown; rawBody?(): string; body_?: unknown; raw_body_?: unknown }

export default class JsonBodyMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    // 官方 bodyparser（内核）已在本中间件之前完成解析
    const req = ctx.request as unknown as LegacyReq // 第三方运行时注入边界（声明面缺位，见上方 LegacyReq 注）
    const body = (typeof req.body === 'function' ? req.body() : {}) || {}
    const rawBody = (typeof req.rawBody === 'function' ? req.rawBody() : '') || ''

    // 协议读取面镜像
    req.body_ = body
    req.raw_body_ = rawBody

    await next()
  }
}
