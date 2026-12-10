// app/exceptions/handler.ts — 全局异常处理器
// 约定 D8：所有业务响应 HTTP 200 + { code, msg, data }，code 字段承载业务/框架错误码。
//
// 【架构】错误链路：中间件 / Controller / Service → throw ApiError 或框架异常
// → AdonisJS 自动冒泡 → 本 handler 统一收口
//   - report() 先于 handle() 被调用，fire-and-forget 写库（不阻塞响应）
//   - handle() 将各种错误格式化为 D8 业务响应
//   - 例外：`POST /api` 的兜底 catch（controllers/ApiController.ts）为收敛对外文案而吞掉异常、
//     不再向上冒泡，故本 handler 对业务主流量不触发——该处自行调用 recordServerError 落库，
//     入库口径与本 handler 同源（services/lib/error-log-record.ts）。
import { HttpContext, ExceptionHandler } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import { ApiError } from '../services/util.js'
import { isDbLikeError } from '../services/lib/safe-error.js'
import { recordServerError } from '../services/lib/error-log-record.js'

export default class HttpExceptionHandler extends ExceptionHandler {
  /**
   * 将错误转为 HTTP 响应。
   * 优先级：ApiError（业务码） → 坏 JSON（特判） → 带 status 的框架异常 → fallback 500
   *
   * 为什么不靠官方 HttpException 子类 instanceof？
   * AdonisJS 内建异常（bodyparser 422、路由 404、校验失败等）都直接带 .status 字段，
   * 用 e.status 统一识别即可，覆盖 HttpException 的效果且不需要额外 import。
   */
  override async handle(error: unknown, ctx: HttpContext) {
    const { response } = ctx

    // 1. ApiError：业务层主动抛出的错误，直接用业务码
    if (error instanceof ApiError) {
      response.status(200).json({ code: error.code, msg: error.message, data: null })
      return
    }

    const e = error as { status?: number; message?: string } // HTTP 异常边界声明形状（键皆可选＝非 Error 抛出物可缺，读取仍走 e?.x 旧口径）

    // 2. 官方 bodyparser 的坏 JSON → 特判为业务 400「请求体 JSON 解析失败」
    //    两条路径：strict 拒绝非 {/[ 开头（status 422, "Invalid JSON..."）
    //              {/[ 开头但语法坏（SyntaxError + status 400）
    const isBadJson =
      (e?.status === 422 && typeof e?.message === 'string' && /Invalid JSON/i.test(e.message)) ||
      (error instanceof SyntaxError && e?.status === 400)
    if (isBadJson) {
      response.status(200).json({ code: 400, msg: '请求体 JSON 解析失败', data: null })
      return
    }

    // 3. 框架异常 / 第三方异常：带 status 字段的按 status 映射
    //    路由 404、校验失败、认证失败等都走这条
    const code = (typeof e?.status === 'number') ? e.status : 500
    const isProd = process.env.NODE_ENV === 'production'
    let msg = e?.message || '服务端错误'

    // 生产环境隐藏 Vine 验证错误细节（避免暴露内部 schema 字段名）
    if (isProd && code === 422 && /validation/i.test(msg || '')) {
      msg = '参数校验失败'
    }
    // 生产环境 5xx 统一隐藏
    if (isProd && code >= 500) {
      msg = '服务端错误'
    }

    // U-P1-19：DB / 驱动异常按其自身 status 未必落到上面的 5xx 掩码分支
    //   （实测泄漏路径在 ApiController 的 catch，已单独收敛；此处补全局兜底，防新入口重蹈）。
    //   特征命中即：生产对外固定文案 + 详情入日志；非生产保留原文便于本地排查。
    if (isDbLikeError(error)) {
      if (isProd) {
        logger.error({ err: error, code }, '[exception] 数据库异常（详情仅入日志，对外收敛）')
        msg = '服务端错误'
      }
    }

    response.status(200).json({
      code,
      msg,
      data: null,
    })
  }

  /**
   * 异步上报异常到 error_log 表（fire-and-forget）。
   * 只记录意外错误（code >= 500），业务错误（400/401/403）不入库——
   * 否则认证失败、参数校验失败会把 error_log 表淹没。
   *
   * 【取值单源】行形状与词表在 services/lib/error-log-record.ts，与 POST /api 兜底 catch 共用
   * （那条路径吞掉异常后本处理器不再触发，须自己落库）；漂移由
   * tests/test_error_log_kind_alignment.py 机器守卫拦截。
   *
   * 注意：report() 先于 handle() 被框架调用，所以必须不 await，
   * 否则会阻塞 handle() 给前端返回响应。
   */
  override async report(error: unknown, ctx: HttpContext) {
    // 业务错误 / 预期错误不入库
    if (error instanceof ApiError) return

    const e = error as { status?: number; message?: string } // HTTP 异常边界声明形状（键皆可选＝非 Error 抛出物可缺，读取仍走 e?.x 旧口径）
    const code = (typeof e?.status === 'number') ? e.status : 500
    if (code < 500) return

    recordServerError(ctx, error)

    // 继续走默认 report（控制台输出）
    return super.report(error, ctx)
  }
}
