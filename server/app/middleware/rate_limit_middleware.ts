// rate_limit_middleware.ts — 内存计数器限流（单 PM2 进程足够）
// 暴露 ctx.state.rateInfo = { limit, remaining } 供上层查看
// 支持两种维度：IP 维度（通用）+ 可选的 keyExtractor（如 username/deviceId 双维度）
// IP 口径（防 XFF 伪造绕过）：一律走 ctx.request.ip()，禁读裸
// x-forwarded-for 头——生产 nginx 用 $proxy_add_x_forwarded_for 会把客户端自带值
// 置于列表首位，split(',')[0] 即攻击者可控，每请求换一个头值即每次新建桶、限流恒不触发。
// trustProxy 已归一（config/app.ts：生产仅信任 127.0.0.1 传来的 XFF，proxy-addr 由右向
// 左取首个不可信地址 = nginx 追加的真实客户端 IP），故 ip() 本身即安全口径。
// 回归：server/tests/unit_bundle.spec.ts
//
// 响应形态由 httpStatus 决定（默认 429）：`POST /api` 的契约是**恒 HTTP 200 + body.code**
// （见 ApiController 全部 .status(200)），故挂在该入口的桶必须传 httpStatus: 200 ——
// 否则 axios 默认 validateStatus 会先抛异常，body 里的 retry_after_sec 到不了前端
// （admin-web/src/api/client.ts 只对「无 response」做特殊处理；miniprogram 忽略 statusCode）。
// 回归：server/tests/api_rate_limit.spec.ts
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'

// ctx.state 槽位由框架/中间件运行时挂载、HttpContext 类型未声明（同 api/ctx-auth.ts 口径）：
// 交叠型仅作读写形状收敛，属性访问与赋值保持既有写法，运行时零改动
type StateSink = { state?: Record<string, unknown> }

interface RateEntry { count: number; resetAt: number }
// 全局 Map<bucketKey, { count, resetAt }> — bucketKey 由外部 keyExtractor 拼出
const buckets = new Map<string, RateEntry>()

// 后台清理：每 5 分钟扫一次过期桶，防止内存泄漏
setInterval(() => {
  const now = Date.now()
  for (const [key, entry] of buckets) {
    if (entry.resetAt < now) buckets.delete(key)
  }
}, 5 * 60 * 1000).unref()

export interface RateLimitOptions {
  /** 时间窗（毫秒） */
  windowMs: number
  /** 允许次数；可为函数（每次请求解析，便于从 canon/DB 动态取值，如 system.api_rate_limit_per_min） */
  max: number | (() => number | Promise<number>)
  /**
   * 从 ctx 提取附加维度的函数（如 username/userId），返回字符串或 undefined。
   * ⚠️ 只能取**服务端派生、请求体不可控**的标识（如 ctx.auth_user.id）。取请求体里的值
   * （username/code/openid）＝ 按攻击者自选值分桶，每次换一个值即新建桶，限流恒不触发
   * （即 U-P2-12「锁名含 code 分桶绕过」同型缺陷）。
   */
  keyExtractor?: (ctx: HttpContext) => string | undefined
  /**
   * 仅当返回 true 时计数，否则直接放行（不建桶、不下发 RateLimit 头）。
   * 用途：同一入口内按请求内容分档——如 POST /api 对登录类 action 另加严桶。
   */
  when?: (ctx: HttpContext) => boolean
  /**
   * 桶命名空间。**同一 IP 上挂多个限流器时必须各自命名**，否则共享同一计数器
   * （桶键为 `${name}:${ip}:${extra}`；不命名则退化为 `default`，与既有实例语义一致）。
   */
  name?: string
  /**
   * 超限时的 HTTP 状态码（默认 429）。`POST /api` 入口须传 200 —— 该入口契约恒
   * HTTP 200 + body.code，传 429 会让客户端在解析 body 前就抛异常（见文件头注释）。
   */
  httpStatus?: number
}

export default class RateLimitMiddleware {
  constructor(private opts: RateLimitOptions) {}

  async handle(ctx: HttpContext, next: NextFn) {
    // 分档门控：不匹配的请求不计入本桶（用于「同一入口按 action 分档」）
    if (this.opts.when && !this.opts.when(ctx)) {
      await next()
      return
    }

    // 动态阈值：canon/DB 可改，改后无需重启（configGet 有进程内缓存）
    const max = typeof this.opts.max === 'function' ? await this.opts.max() : this.opts.max

    const ip = ctx.request.ip() || '0.0.0.0'
    const extra = this.opts.keyExtractor?.(ctx) || ''
    const bucketKey = `${this.opts.name || 'default'}:${ip}:${extra}`
    const now = Date.now()

    let entry = buckets.get(bucketKey)
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + this.opts.windowMs }
    }

    entry.count++
    buckets.set(bucketKey, entry)

    const remaining = Math.max(0, max - entry.count)
    ;(ctx as unknown as StateSink).state = (ctx as unknown as StateSink).state || {} // StateSink＝ctx.state 运行时槽声明形状
    ;(ctx as unknown as Required<StateSink>).state.rateInfo = { limit: max, remaining } // 上行已保证非空；rateInfo 为 unknown 值

    // 放行与拦截两条路径都下发 RateLimit 头——被限时客户端/运维同样需要阈值与余量
    ctx.response.header('X-RateLimit-Limit', String(max))
    ctx.response.header('X-RateLimit-Remaining', String(remaining))

    if (entry.count > max) {
      ctx.response.status(this.opts.httpStatus ?? 429).json({
        code: 429,
        msg: '请求过于频繁，请稍后再试',
        data: { retry_after_sec: Math.ceil((entry.resetAt - now) / 1000) },
      })
      return
    }

    await next()
  }
}
