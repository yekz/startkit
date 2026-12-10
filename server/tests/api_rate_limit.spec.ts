// tests/api_rate_limit.spec.ts — U-P0-09 / U-P1-20 / U-P2-20 限流三合一 红线
// 缺陷本尊：唯一挂限流的是 RESTful 面 `POST /api/auth/login`，而 `POST /api`
//   （全部 action 的唯一入口）**零限流中间件** —— 同一个 auth.login 经 `/api` 与
//   `/api/auth/login` 两条路径都能到达，走 `/api` 即完全绕过（审计实测 25 次全 200）。
// 修法：`/api` 挂三级桶（粗桶 IP 全 action / 严桶 IP 仅 3 个凭据尝试类 action /
//   AI 计费桶 IP+userId 仅 3 个会扣千问费用的 action），严桶与 RESTful 面**共用同一 name**。
//
// 两条反直觉但必须钉住的设计约束（都踩过坑）：
//   ① **严桶只按 IP 分桶，不按登录标识**。auth.login 的 code 是微信单次码、auth.inviteLogin
//      的 code 就是被猜的口令，两者都由请求体决定 → 按它们分桶等于每次换桶、限流恒不触发
//      （与 U-P2-12「锁名含 code 分桶绕过」同型）。本文件原实现取 `body.data.code` 做维度，
//      被 QA 审查判为「严桶形同虚设」，故改为仅 IP。
//   ② **`/api` 上被限时必须返回 HTTP 200 + body.code 429**。该入口契约恒 HTTP 200
//      （ApiController 全部 .status(200)）；返回 HTTP 429 会让 axios 默认 validateStatus
//      先抛异常、body 里的 retry_after_sec 到不了前端（admin-web/src/api/client.ts 只对
//      「无 response」做特殊处理，miniprogram 忽略 statusCode）。故三级桶传 httpStatus: 200，
//      而 RESTful 面保持 429（其既有语义，且该面不属 action 协议）。
//
// 【测试基座约束：为什么集成层不靠「改小阈值」而靠 remaining 差值】
//   tests/bootstrap.ts 会 spawn 一个**独立 HTTP server 进程**（run_japa.ts 注释有载），
//   两个进程各有独立的 ConfigService `_cache`（CACHE_TTL_MS = 5 分钟）。因此测试进程里的
//   `configSet` **无法让在跑的 server 进程立即改阈值**——server 首次读某键后 5 分钟内吃缓存。
//   实测：测试进程内 `systemLoginRateLimitPerMin()` 已返回 2，server 仍按旧值 7 计数。
//   故集成层以**与阈值无关的性质**为主，阈值语义另由进程内中间件单测锁死：
//     · 响应带 X-RateLimit-* 头（证明中间件已挂；缺陷形态下该头为 null）；
//     · 服务端阈值 == 进程内同一 getter 的读数（证明阈值来自 canon/DB 单一事实源，非硬编码）；
//     · 同一桶的 `remaining` 必须连续递减（证明两条路径共桶 / 换标识不换桶）；
//     · AI 桶是**唯一未被 bootstrap 抬高的桶**，故可真正跑到 429，用于钉住响应形态与分档。
//   bootstrap 把粗桶与严桶阈值抬成**互不相同的两个值**（1000000 / 900000），目的有二：
//     ① 让全量套件从 127.0.0.1 发出的上千次 /api 请求不撞桶（两桶都按 IP 计数，而测试请求
//        全部来自回环，与生产「客户端 IP 天然分散」的假设不同）；
//     ② 使 `X-RateLimit-Limit` **能唯一指认桶来源**——若两桶同值，「共桶」断言恒真
//        （严桶即使完全失效、r2 落到粗桶，limit 仍相等），判别力退化为 remaining 的算术
//        巧合，且随窗口滚动双向脆弱。取不同值后该断言由「推断」升为「断言」。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'
import RateLimitMiddleware from '../app/middleware/rate_limit_middleware.js'

const { systemAiRateLimitPerMin, systemApiRateLimitPerMin, systemLoginRateLimitPerMin } =
  await import('../app/services/ConfigService.js')

/** 基线用户（01_BaselineSeeder 固定）：子静 openid。仅用于取一个合法 token 制造 userId 维度。 */
const ZI_JING_OPENID = 'o_fake_zj_004'

/** 最小 ctx：ip() 恒定 + 可记录 status/header + 可注入 auth_user */
function fakeCtx(ip: string, sink?: string[], authUserId?: number): any {
  const ctx: any = {
    request: { ip: () => ip, header: () => undefined, body_: {} },
    response: {
      _status: 0,
      status(c: number) { this._status = c; return this },
      json(_b: unknown) { return this },
      header(k: string, v: string) { sink?.push(`${k}=${v}`); return this },
    },
    state: {},
  }
  if (authUserId !== undefined) ctx.auth_user = { id: authUserId }
  return ctx
}

/** 与 start/routes.ts::authUserKeyOf 同构：只取服务端派生的 auth_user.id */
const userIdKeyOf = (ctx: any) => (ctx.auth_user?.id != null ? String(ctx.auth_user.id) : '')

test.group('限流中间件语义（rate_limit_middleware）', () => {
  test('红线：超过 max 即拦截且不再放行（next 不被调用）', async () => {
    const mw = new RateLimitMiddleware({ name: `spec-${Date.now()}-a`, windowMs: 60_000, max: 3 })
    let passed = 0
    let blocked = 0
    for (let i = 0; i < 6; i++) {
      await mw.handle(fakeCtx('10.0.0.1'), async () => { passed++ })
      if (passed < i + 1) blocked++
    }
    assert.equal(passed, 3, '前 3 次应放行')
    assert.equal(blocked, 3, '第 4 次起应全部拦截')
  })

  test('动态阈值（canon/DB 驱动）：max 为函数时按解析值生效，且放宽阈值不清零已累积计数', async () => {
    let limit = 2
    const mw = new RateLimitMiddleware({
      name: `spec-${Date.now()}-b`, windowMs: 60_000, max: () => limit,
    })
    const hit = async () => { let ok = false; await mw.handle(fakeCtx('10.0.0.2'), async () => { ok = true }); return ok }
    // 计数在拦截时也自增（先 ++ 再判 > max），故三轮后 count=3
    assert.equal(await hit(), true, 'count=1 应放行')
    assert.equal(await hit(), true, 'count=2 应放行')
    assert.equal(await hit(), false, 'count=3 > limit=2 应被拦')
    limit = 5
    assert.equal(await hit(), true, '放宽到 5 后 count=4 应放行')
    assert.equal(await hit(), true, 'count=5 应放行')
    assert.equal(await hit(), false,
      'count=6 > 5 应被拦 —— 若改阈值时计数被清零，本轮 count 只会是 1，此处会误判为放行')
  })

  test('分档门控 when=false → 完全不计数（登录严桶不得被非登录 action 消耗）', async () => {
    const mw = new RateLimitMiddleware({
      name: `spec-${Date.now()}-c`, windowMs: 60_000, max: 1, when: () => false,
    })
    let passed = 0
    for (let i = 0; i < 10; i++) await mw.handle(fakeCtx('10.0.0.3'), async () => { passed++ })
    assert.equal(passed, 10, '门控不匹配时不得建桶、不得拦截')
  })

  test('桶命名空间：name 不同则互不影响，name 相同则共桶', async () => {
    const ip = '10.0.0.4'
    const a = new RateLimitMiddleware({ name: `spec-${Date.now()}-d1`, windowMs: 60_000, max: 1 })
    const b = new RateLimitMiddleware({ name: `spec-${Date.now()}-d2`, windowMs: 60_000, max: 1 })
    const hit = async (mw: RateLimitMiddleware) => {
      let ok = false; await mw.handle(fakeCtx(ip), async () => { ok = true }); return ok
    }
    assert.equal(await hit(a), true)
    assert.equal(await hit(a), false, '同 name 同 IP 共享计数')
    assert.equal(await hit(b), true, '不同 name 不得共享计数（否则粗桶的宽松阈值会掩护严桶）')

    // 同名实例共桶 —— 这正是「/api 与 /api/auth/login 必须共桶」的机制保证
    const shared = `spec-${Date.now()}-shared`
    const c1 = new RateLimitMiddleware({ name: shared, windowMs: 60_000, max: 2 })
    const c2 = new RateLimitMiddleware({ name: shared, windowMs: 60_000, max: 2 })
    assert.equal(await hit(c1), true)
    assert.equal(await hit(c2), true)
    assert.equal(await hit(c1), false, '同名两实例必须共享同一桶（跨路径限流合一）')
  })

  test('红线：响应形态 httpStatus 可配 —— 默认 429，传 200 时仍带 body.code=429', async () => {
    const def = fakeCtx('10.0.0.5')
    const defMw = new RateLimitMiddleware({ name: `spec-${Date.now()}-e1`, windowMs: 60_000, max: 0 })
    await defMw.handle(def, async () => {})
    assert.equal(def.response._status, 429, '默认应为 HTTP 429（RESTful 面既有语义）')

    const proto = fakeCtx('10.0.0.6')
    const protoMw = new RateLimitMiddleware({
      name: `spec-${Date.now()}-e2`, windowMs: 60_000, max: 0, httpStatus: 200,
    })
    await protoMw.handle(proto, async () => {})
    assert.equal(proto.response._status, 200,
      'POST /api 入口须传 200 —— 该入口契约恒 HTTP 200 + body.code，429 会让客户端在解析 body 前抛异常')
  })

  test('拦截路径同样下发 RateLimit 头（被限时前端/运维仍需知道阈值与余量）', async () => {
    const sink: string[] = []
    const mw = new RateLimitMiddleware({ name: `spec-${Date.now()}-f`, windowMs: 60_000, max: 0 })
    await mw.handle(fakeCtx('10.0.0.7', sink), async () => {})
    assert.ok(sink.some((h) => h.startsWith('X-RateLimit-Limit=')), `拦截时应下发 Limit 头，实际=${sink}`)
    assert.ok(sink.some((h) => h.startsWith('X-RateLimit-Remaining=')), '拦截时应下发 Remaining 头')
  })

  test('keyExtractor 只认服务端派生标识：auth_user.id 分桶，无 token 退化为仅 IP', async () => {
    const mw = new RateLimitMiddleware({
      name: `spec-${Date.now()}-g`, windowMs: 60_000, max: 1, keyExtractor: userIdKeyOf,
    })
    const hit = async (userId?: number) => {
      let ok = false
      await mw.handle(fakeCtx('10.0.0.8', undefined, userId), async () => { ok = true })
      return ok
    }
    assert.equal(await hit(11), true)
    assert.equal(await hit(11), false, '同一 userId 应共享计数')
    assert.equal(await hit(12), true, '不同 userId 各享独立桶（分到人头，避免一人狂问限掉同事）')
    assert.equal(await hit(undefined), true, '无 token 退化为仅 IP 桶，与带 token 的桶互不影响')
  })
})

test.group('限流路由接线（HTTP 集成）', () => {
  async function postApi(action: string, data: Record<string, any> = {}, token?: string) {
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify({ action, data }),
    })
    return {
      status: res.status,
      body: (await res.json()) as any,
      limit: res.headers.get('x-ratelimit-limit'),
      remaining: res.headers.get('x-ratelimit-remaining'),
    }
  }

  async function postLogin(body: Record<string, any>) {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return {
      status: res.status,
      body: (await res.json()) as any,
      limit: res.headers.get('x-ratelimit-limit'),
      remaining: res.headers.get('x-ratelimit-remaining'),
    }
  }

  test('红线：POST /api 已挂粗桶（缺陷形态下响应无 RateLimit 头）', async () => {
    const r = await postApi('admin.checkLoginQr', { code: 'ZZZZZZZZ', device_id: 'spec-rl' })
    assert.ok(r.limit !== null,
      'POST /api 必须带 X-RateLimit-Limit（null = 路由未挂限流中间件，即本缺陷的原始形态）')
    assert.ok(Number(r.limit) >= 1, `阈值应为正数，实际=${r.limit}`)
  })

  test('红线：阈值取自 canon/DB 单一事实源（非硬编码字面量）', async () => {
    const api = await postApi('admin.checkLoginQr', { code: 'ZZZZZZZY', device_id: 'spec-rl' })
    assert.equal(api.limit, String(await systemApiRateLimitPerMin()),
      '服务端粗桶阈值必须等于同一 canon 键的读数（否则说明阈值是第二份硬编码字面量）')

    const login = await postLogin({ code: `rl-src-${Date.now()}` })
    assert.equal(login.limit, String(await systemLoginRateLimitPerMin()),
      '服务端严桶阈值必须等于同一 canon 键的读数')

    const ai = await postApi('ai.ask', { question: 'x' })
    assert.equal(ai.limit, String(await systemAiRateLimitPerMin()),
      'AI 桶阈值必须等于同一 canon 键的读数（该键未被 bootstrap 抬高，故此处即 canon 默认值）')
  })

  test('红线：两条路径共桶 —— /api/auth/login 扣减的配额在 /api 上继续扣减（双挂绕过关闭）', async () => {
    // 路径①：RESTful 面
    const r1 = await postLogin({ code: `rl-shared-${Date.now()}` })
    assert.notEqual(r1.status, 429, '第 1 次不应被限')
    assert.ok(r1.limit !== null && r1.remaining !== null, 'RESTful 面必须带严桶头')

    // 先证明 `limit` 头**能**指认桶来源：严桶与粗桶阈值被 bootstrap 抬成不同值。
    // 否则下面的「共桶」断言在同值下恒真——严桶即使完全失效（r2 落到粗桶），
    // limit 仍相等，断言退化为 remaining 的算术巧合。
    const strictLimit = String(await systemLoginRateLimitPerMin())
    const coarseLimit = String(await systemApiRateLimitPerMin())
    assert.notEqual(strictLimit, coarseLimit,
      '严桶与粗桶阈值必须不同（bootstrap 抬值口径），否则 limit 头无法指认桶来源、共桶断言恒真')
    assert.equal(r1.limit, strictLimit,
      `RESTful 面 /api/auth/login 必须命中严桶（阈值 ${strictLimit}），实际=${r1.limit}（等于粗桶 ${coarseLimit} 即说明严桶未生效）`)

    // 路径②：action 面
    const r2 = await postApi('auth.login', { code: `rl-shared-${Date.now()}-b` })
    assert.equal(r2.limit, r1.limit,
      `两条路径必须命中同一严桶（同 name）；阈值 ${r2.limit} != ${r1.limit}`)
    assert.equal(r2.limit, strictLimit,
      `action 面同样必须落在严桶（阈值 ${strictLimit}）而非粗桶（${coarseLimit}）——`
      + `若严桶的 when 门控或 action 名单失效，此处会落到粗桶，本断言即转红（不依赖 remaining 算术）`)
    assert.equal(Number(r2.remaining), Number(r1.remaining) - 1,
      `action 面必须在 RESTful 面已扣减的计数上继续扣减（共桶）。`
      + `实际 remaining ${r1.remaining} → ${r2.remaining}：`
      + `若两桶独立，action 面会新建桶、remaining 回退到满额-1（= ${Number(r1.limit) - 1}），双挂绕过只被减半而非关闭`)
  })

  test('红线：换登录标识不换桶 —— 严桶维度是 IP，攻击者按次换 code 无效', async () => {
    const a = await postApi('auth.inviteLogin', { code: `guess-a-${Date.now()}` })
    const b = await postApi('auth.inviteLogin', { code: `guess-b-${Date.now()}` })
    assert.equal(Number(b.remaining), Number(a.remaining) - 1,
      `同一个 IP 换一个被猜口令必须继续扣同一个桶。实际 ${a.remaining} → ${b.remaining}：`
      + `若按 code 分桶，每次换口令都会新建桶、限流恒不触发（U-P2-12 同型缺陷）`)
  })

  test('红线：严桶只作用于凭据尝试类 action（轮询类不消耗）', async () => {
    const b = await postLogin({ code: `rl-tier-${Date.now()}` })
    // 夹一次非登录类 action（同样携带 code 字段，但只查状态、不产生凭据）
    const poll = await postApi('admin.checkLoginQr', { code: 'ZZZZZZZZ', device_id: 'spec-rl' })
    assert.notEqual(poll.status, 429, '非登录类 action 不应被严桶拦')
    const c = await postApi('auth.login', { code: `rl-tier-${Date.now()}-b` })
    assert.equal(Number(c.remaining), Number(b.remaining) - 1,
      `中间那次非登录类 action 不得消耗严桶（否则此处会少 2）。实际 ${b.remaining} → ${c.remaining}`)
  })

  test('红线：AI 计费桶 —— 只作用于会扣千问费用的 action，且被限时仍 HTTP 200 + body.code 429', async () => {
    // AI 桶是唯一未被 bootstrap 抬高的桶（canon 默认值），故可真正跑到超限。
    // 不带 token 时 auth_user 为空 → 桶键退化为「仅 IP」，恰好与下一个用例构成对照。
    const limit = await systemAiRateLimitPerMin()
    assert.ok(limit > 0 && limit < 1000, `AI 桶阈值应取 canon 默认值而非测试放宽值，实际=${limit}`)

    let blocked: any = null
    for (let i = 0; i < limit + 2; i++) {
      const r = await postApi('ai.ask', { question: 'spec-rate-limit' })
      if (r.body?.code === 429) { blocked = r; break }
    }
    assert.ok(blocked, `连续 ${limit + 2} 次 ai.ask 应触发 AI 桶超限`)
    assert.equal(blocked.status, 200,
      'POST /api 被限时必须仍返回 HTTP 200 —— 该入口契约恒 200，返 429 会让客户端在解析 body 前抛异常')
    assert.equal(blocked.body.code, 429, '超限信号走 body.code')
    assert.ok(blocked.body.data?.retry_after_sec > 0, '须告知重试等待秒数')

    // 非计费类 AI action（只读会话列表）不得被 AI 桶拦，也不得命中 AI 桶阈值
    const readOnly = await postApi('ai.conversationList', {})
    assert.notEqual(readOnly.body?.code, 429, '读类 ai.conversation* 不属计费桶（读宽写严）')
    assert.equal(readOnly.limit, String(await systemApiRateLimitPerMin()),
      `读类 AI action 应命中粗桶阈值；实际=${readOnly.limit}（等于 AI 桶阈值即说明分档失效）`)
  })

  test('红线：AI 桶按 userId 分桶 —— 无 token 的桶被耗尽不影响已登录用户', async () => {
    // 上一个用例已把「仅 IP」的 AI 桶打满；此处换一个带 token 的请求，桶键为 IP+userId。
    const lr = await postLogin({ code: ZI_JING_OPENID })
    assert.equal(lr.body.code, 0, `取 token 失败：${JSON.stringify(lr.body).slice(0, 200)}`)
    const token = lr.body.data.token as string

    // ai.ask 缺问题 → handler 在调用千问之前就抛 400，零副作用；但中间件已先计数
    const r = await postApi('ai.ask', {}, token)
    assert.notEqual(r.body?.code, 429,
      '已登录用户必须落在自己的 IP+userId 桶里，不被「仅 IP」桶的耗尽连坐 ——'
      + ' 若 keyExtractor 失效（恒返回空串），此处会与无 token 请求共桶而被拦')
    assert.equal(r.limit, String(await systemAiRateLimitPerMin()),
      '带 token 的 ai.ask 仍应命中 AI 桶阈值（证明该 action 在计费桶名单内）')
  })
})
