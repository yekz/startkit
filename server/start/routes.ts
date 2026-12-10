// start/routes.ts — 健康检查 + POST /api action 协议入口 + /api/auth 登录路由
//
//  P1-07 架构裁定（owner 批准）：下线 RESTful 平行 API 面。
// 理由：① 三端（miniprogram / admin-web）全部走 `POST /api` 的 {action, data} 协议，
// ② RESTful 面零生产调用方，却承载第二套独立权限声明（漂移源，且部分路由如
// lending.transfer / leave.request / task.tpl.create / task.instance.update
// 恢复方式：git revert 本次提交即可取回全部 RESTful 路由组。
import router from '@adonisjs/core/services/router'
import { middleware } from '#start/kernel'
import RateLimitMiddleware from '#middleware/rate_limit_middleware'

// ── Phase 0 健康检查（框架 @adonisjs/health 驱动；就绪面与观测面分开设） ──
import { healthChecks, resourceChecks, securityChecks } from '#start/health'

async function healthHandler({ response }: any) {
  const report = await healthChecks.run()
  const body = {
    code: report.isHealthy ? 0 : 1,
    msg: report.isHealthy ? 'ok' : report.status,
    data: report,
  }
  if (report.isHealthy) {
    response.ok(body)
  } else {
    response.status(503).send(body)
  }
}

/**
 * 观测面：内存/磁盘水位。HTTP 状态恒 200——越线只体现在 `code`/`msg`/`checks[].status` 上，
 * 任何就绪探针都不消费本端点，因此容量水位不可能把健康实例判成不健康。
 */
async function resourceHealthHandler({ response }: any) {
  const report = await resourceChecks.run()
  response.ok({
    code: report.isHealthy ? 0 : 1,
    msg: report.isHealthy ? 'ok' : report.status,
    data: report,
  })
}

async function healthyHandler({ response }: any) {
  const report = await securityChecks.run()
  const body = {
    code: report.isHealthy ? 0 : 1,
    msg: report.isHealthy ? 'ok' : report.status,
    data: report,
  }
  if (report.isHealthy) {
    response.ok(body)
  } else {
    response.status(503).send(body)
  }
}

// L1 安全加固：health 端点挂 token 校验 middleware（.env 配 HEALTH_CHECK_TOKEN 才生效）
router.get('/health', healthHandler).use(middleware.health_token())
router.post('/health', healthHandler).use(middleware.health_token())

// /health/resources — 观测面（内存/磁盘水位），恒 200，不给就绪探针消费
router.get('/health/resources', resourceHealthHandler).use(middleware.health_token())

// /healthy — 运行时安全基线检查（独立于 DB/内存/磁盘健康，验证审计加固项生效）
router.get('/healthy', healthyHandler).use(middleware.health_token())

// ── Phase 1: POST /api action 协议入口（三端唯一业务入口） ──
// body: { action: 'item.create', data: {...} }
// 鉴权在 ApiController.handle 内按 ACTION_META 逐 action 执行（auth:[] = 公开，如 loginQr/checkLoginQr/devQuickLogin）。
import { handle as apiHandle } from '#controllers/ApiController'
import {
  systemAiRateLimitPerMin,
  systemApiRateLimitPerMin,
  systemLoginRateLimitPerMin,
} from '#services/ConfigService'

// ── U-P0-09 / U-P1-20 / U-P2-20：POST /api 主入口限流 ──
// `/api` 是全部 action 的唯一入口，同一个 auth.login 经 `/api` 与 `/api/auth/login`
//   两条路径都能到达；只在 RESTful 面挂限流等于没挂（走 `/api` 即绕过，审计实测 25 次全 200）。
// 现挂三级桶（均在 routes.ts 内，不下沉 action 层）：
//   ① 粗桶 `api-coarse`：覆盖全部 action，**仅按 IP** 计数，防单机异常流量打挂服务。
//      阈值刻意放宽——同一店铺的多名店员共用一个出口 IP，正常业务量会叠加，过严会误伤。
//   ② 严桶 `login`：仅「发起凭据尝试」的 3 个 action，**仅按 IP** 计数，关闭爆破面。
//      轮询类 admin.checkLoginQr 不在此列（只查询状态、不产生凭据）。
//      **刻意不按登录标识分桶**——auth.login 的 code 是微信单次码、auth.inviteLogin 的 code
//      就是被猜的口令，两者都由请求体决定，按它们分桶等于每次换桶、限流恒不触发
//      （与 U-P2-12「锁名含 code 分桶绕过」同型）。IP 是此处唯一攻击者不可自选的维度。
//      **与 RESTful 面 POST /api/auth/login 共用同一 name** —— 两个面若不共桶，同一 IP
//      在两条路径各得一份配额，双挂绕过只被减半而非关闭（本缺陷的原始形态）。
//   ③ AI 计费桶 `ai`：仅 `ai.ask` 一条会真扣千问费用并命中（correct 与 conversation* 只读写本库，
//      不计入），按 **IP+userId**
//      计数。userId 由 token 服务端反查、请求体不可控，故此维度安全；分到人头上可避免
//      「一人狂问 AI 把同店同事一起限掉」。用途是费用与滥用控制（读宽写严）。
// 阈值单一事实源 = canon.d/config.yaml 的 system.api_rate_limit_per_min /
//   system.login_rate_limit_per_min / system.ai_rate_limit_per_min（禁在此写第二份字面量，铁律 2.6）。
// 桶键含 name：不同 name 各自独立计数（三级桶必须分开，否则粗桶的宽松阈值会掩护其余两级）。
// 响应形态：本入口契约恒 HTTP 200 + body.code，故三级桶一律 httpStatus: 200
//   （理由见 rate_limit_middleware.ts 文件头「响应形态由 httpStatus 决定」段）。
const BRUTE_FORCE_ACTIONS = new Set(['auth.login', 'auth.inviteLogin', 'admin.loginQr'])
const AI_BILLABLE_ACTIONS = new Set(['ai.ask'])

/** 取 POST /api 请求的 action 名。body_ 由 server 级 json_body_middleware 注入，早于路由中间件。 */
function apiActionOf(ctx: any): string {
  const body = (ctx.request as any).body_ || {}
  return typeof body.action === 'string' ? body.action : ''
}

/**
 * 已登录用户的稳定标识（IP 之外的第二个限流维度）。
 * 取 ctx.auth_user.id —— **由 token 服务端反查得到，请求体不可控**，故不可被攻击者按次更换。
 * 无 token 时为 ''，桶退化为仅 IP（AI 类 action 均 auth:['user']，匿名请求会在 action 级鉴权被拒）。
 */
function authUserKeyOf(ctx: any): string {
  const u = (ctx as any).auth_user
  return u && u.id != null ? String(u.id) : ''
}

/** POST /api 契约：恒 HTTP 200 + body.code（见 ApiController 全部 .status(200)）。 */
const API_OK = 200

/**
 * `/api` 三级桶的统一构造入口。
 * 把 httpStatus: API_OK 收在**唯一构造点**，避免逐个 new 时漏传 —— 漏传即 HTTP 429，
 * 而 429 会被 axios 默认 validateStatus 在解析 body 前拦下，属静默的协议破坏。
 */
function apiBucket(
  name: string,
  max: () => Promise<number>,
  extra: { keyExtractor?: (ctx: any) => string; when?: (ctx: any) => boolean } = {},
) {
  return new RateLimitMiddleware({ name, windowMs: 60 * 1000, max, httpStatus: API_OK, ...extra })
}

const apiCoarseRateLimit = apiBucket('api-coarse', () => systemApiRateLimitPerMin())

const apiLoginRateLimit = apiBucket('login', () => systemLoginRateLimitPerMin(), {
  when: (ctx) => BRUTE_FORCE_ACTIONS.has(apiActionOf(ctx)),
})

const apiAiRateLimit = apiBucket('ai', () => systemAiRateLimitPerMin(), {
  keyExtractor: authUserKeyOf,
  when: (ctx) => AI_BILLABLE_ACTIONS.has(apiActionOf(ctx)),
})

router.post('/api', apiHandle)
  .use(async (ctx: any, next: any) => { await apiCoarseRateLimit.handle(ctx, next) })
  .use(async (ctx: any, next: any) => { await apiLoginRateLimit.handle(ctx, next) })
  .use(async (ctx: any, next: any) => { await apiAiRateLimit.handle(ctx, next) })

// ── Phase 1 auth 路由（小程序 401 自动重登链路依赖，保留） ──
import { login, me, setTheme, confirmLoginQr } from '#controllers/AuthController'
import { upload } from '#controllers/UploadController'

// M1 安全加固：登录端点限流。
// 阈值收归 canon（system.login_rate_limit_per_min，与 `/api` 严桶**同 name 同桶**——
//   两面共桶才能关闭双挂绕过；仅按 IP 分桶而不按登录标识的理由见上方 ②）。
const loginRateLimit = new RateLimitMiddleware({
  name: 'login',
  windowMs: 60 * 1000,
  max: () => systemLoginRateLimitPerMin(),
})

// 公开路由（无 token 也能访问）
router.group(() => {
  router.post('/login', login)
    .use(async (ctx: any, next: any) => { await loginRateLimit.handle(ctx, next) })
}).prefix('/api/auth')

// M1 安全加固：上传端点需登录（auth）+ IP 维度限流（20 次/分钟）。
// AUD-P0-3：限流不构成鉴权，匿名写入须拦截；调用方（miniprogram utils/upload.ts 与
//   components/schema-form）均带 Authorization: Bearer。
const uploadRateLimit = new RateLimitMiddleware({
  name: 'upload',
  windowMs: 60 * 1000,
  max: 20,
})
router.post('/api/upload', upload)
  .use(middleware.auth())
  .use(async (ctx: any, next: any) => { await uploadRateLimit.handle(ctx, next) })

// 需登录路由（auth middleware）
router.group(() => {
  router.get('/me', me as any)
  router.put('/theme', setTheme as any)
  router.post('/confirm-login-qr', confirmLoginQr as any)
}).prefix('/api/auth').use(middleware.auth())

// ── 审批中心 SSE 实时推送（方案 D1 批准，见档内登记行）──
// transmit v3 不自动注册路由——registerRoutes 提供 GET /__transmit/events（SSE 流）、
// POST /__transmit/subscribe|unsubscribe（授权闸见 app/services/ApprovalRealtime.ts）。
// v3 无 publish 端点（装机现查：controllers 仅 event_stream/subscribe/unsubscribe 三件），
// 原方案「publish 裸端点必封」项自动消解。三级限流复用 `/api` 粗桶同阈值，防匿名刷订阅打库。
import transmit from '@adonisjs/transmit/services/main'

transmit.registerRoutes((route: any) => {
  route.use(async (ctx: any, next: any) => { await apiCoarseRateLimit.handle(ctx, next) })
})

// ── Phase 2: /uploads 静态文件服务 ──
// 生产环境由 nginx location /uploads/ 直接代理（upload.ts 约定 E-18），
// 本地开发无 nginx，由 AdonisJS 兜底——用原生 fs stream 零依赖。
// 例外：credentials/ 子目录（凭证类）不走公开直出——生产 nginx 有 carve-out 转本路由，
// 本兜底路由对其强制签名校验（未带/过期/伪造一律 403，校验在存在性探测之前，不泄露文件是否存在）。
// 路径防穿越：复用 upload.ts isSafeRelPath 逻辑（禁止 .. / 绝对路径 / Windows 盘符）。
import { existsSync } from 'node:fs'
import path from 'node:path'
import { uploadDir, verifyUploadSignature } from '#services/upload'

router.get('/uploads/*', async ({ params, request, response }: any) => {
  const rel = params['*'].join('/')
  if (!rel || rel.includes('..') || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) {
    response.status(400).send({ code: 400, msg: 'illegal path' })
    return
  }
  // 凭证签名闸（单源判定 = services/upload.ts::verifyUploadSignature）
  if (rel.startsWith('credentials/') && !verifyUploadSignature(rel, request.input('e'), request.input('s'))) {
    response.status(403).send({ code: 403, msg: 'forbidden' })
    return
  }
  const abs = path.resolve(uploadDir(), rel)
  const root = path.resolve(uploadDir())
  // 双保险：resolve 后必须仍在 uploadDir 内（root 后缀必须是路径分隔符或恰好等于 root）
  if (!abs.startsWith(root) || (abs.length > root.length && abs[root.length] !== path.sep)) {
    response.status(400).send({ code: 400, msg: 'illegal path' })
    return
  }
  if (!existsSync(abs)) {
    response.status(404).send({ code: 404, msg: 'not found' })
    return
  }
  response.download(abs)
})
