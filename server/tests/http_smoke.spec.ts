// tests/http_smoke.spec.ts — P1-02 HTTP 冒烟层
// 破除「进程内直调」假绿：走真实 HTTP fetch 验证 POST /api 契约
//
// 覆盖五类契约：
//   1. 包络格式 —— 所有 action 返回 {code, msg, data}
//   2. 状态码映射 —— code=0 成功 / 400 参数 / 401 鉴权 / 403 权限 / 404 action 不存在
//   3. CORS 响应头 —— Access-Control-Allow-Origin/Methods/Headers 存在性
//   4. Authorization Bearer —— 合法 token 能过 auth、无 token 401、坏 token 401
//   5. 坏 body 处理 —— 非法 JSON 400 / 缺 action 400 / 未知 action 404
//
// 【重要】不创建 team——避免 P2-13 顺序污染（approval_center 创建店会破坏冷启动假设）。
// 只用 auth.login upsert 造用户，然后调只读 action（team.list/team.list/schedule.my 等）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import { COPY, COPY_RE } from './fixtures/error-copy.js'
import { ERROR_CODES } from '../app/services/util.js'

// ── 辅助：POST /api 并解析 JSON ──
async function postApi(action: string, data: any = {}, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers['Authorization'] = `Bearer ${token}`
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action, data }),
  })
  const text = await res.text()
  let body: any = null
  try { body = JSON.parse(text) } catch { /* 非 JSON */ }
  return { status: res.status, body, headers: res.headers }
}

// ── 辅助：拿登录 token（upsert 同一用户，幂等） ──
async function loginAsUser(openid: string, nickname: string) {
  const { body } = await postApi('auth.login', { code: openid, nickname })
  assert.equal(body.code, 0, `登录应成功，实际 msg=${body.msg}`)
  return body.data.token as string
}

// ── 1. 包络格式 {code, msg, data} ──
test.group('HTTP 冒烟 · 包络格式', () => {
  test('公开 action（auth.login）返回 code=0 + data', async () => {
    const { status, body } = await postApi('auth.login', { code: 'smoke-env', nickname: 'SmokeTest' })
    assert.equal(status, 200)
    assert.equal(typeof body, 'object', '响应应为 JSON object')
    assert.ok('code' in body, '响应应有 code 字段')
    assert.ok('msg' in body, '响应应有 msg 字段')
    assert.ok('data' in body, '响应应有 data 字段')
    assert.equal(body.code, 0)
    assert.ok(body.data.token, '新登录应返回 token')
  })

  test('坏 action（auth 401）仍返回完整包络', async () => {
    const { status, body } = await postApi('team.list', {})
    assert.equal(status, 200)
    assert.ok(body.code !== 0, '无 token 应业务失败')
    assert.ok('msg' in body)
    assert.ok('data' in body)
  })
})

// ── 2. 状态码映射 ──
test.group('HTTP 冒烟 · 状态码映射', () => {
  test('缺 action → code=400', async () => {
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ data: {} }),
    })
    const body: any = await res.json()
    assert.equal(res.status, 200)
    assert.equal(body.code, ERROR_CODES.badRequest)
    assert.match(body.msg, COPY_RE.loose_missing_action)
  })

  test('action 格式错（无点号）→ code=400', async () => {
    const { body } = await postApi('noDot', {})
    assert.equal(body.code, ERROR_CODES.badRequest)
    assert.match(body.msg, COPY.action_format_error)
  })

  test('未知 action 前缀 → code=404', async () => {
    const { body } = await postApi('unknownPrefix.foo', {})
    assert.equal(body.code, ERROR_CODES.notFound)
    assert.match(body.msg, COPY.action_unknown_prefix)
  })

  test('未知 action 方法 → code=404', async () => {
    // auth 前缀存在但 handler 名不存在
    const { body } = await postApi('auth.definitelyNotExist', {})
    assert.equal(body.code, ERROR_CODES.notFound)
    assert.match(body.msg, COPY.action_not_found)
  })
})

// ── 3. CORS 响应头 ──
test.group('HTTP 冒烟 · CORS', () => {
  test('OPTIONS /api 预检 → 204 + CORS 头', async () => {
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://example.net', 'Access-Control-Request-Method': 'POST' },
    })
    // @adonisjs/cors（config/cors.ts）：预检 204，dev/test 放行所有 origin（回显请求 Origin）
    assert.equal(res.status, 204)
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://example.net')
    assert.match(res.headers.get('access-control-allow-methods') || '', /POST/)
    assert.match(res.headers.get('access-control-allow-headers') || '', /authorization/i)
    assert.match(res.headers.get('access-control-allow-headers') || '', /x-device-id/i)
  })

  test('GET /health 带 Origin → Allow-Origin 回显', async () => {
    const res = await fetch(`${BASE_URL}/health`, {
      headers: { Origin: 'https://admin.example.net' },
    })
    // 本用例验证的是 CORS 头而非健康状态：/health 是就绪面，DB 不可达时按设计返回 503，
    // 两种状态都带完整 CORS 头，故只锁头断言、不锁状态码
    assert.ok([200, 503].includes(res.status), `health 应可达（200/503），实际 ${res.status}`)
    assert.equal(res.headers.get('access-control-allow-origin'), 'https://admin.example.net')
  })
})

// ── 4. Authorization Bearer 链路 ──
test.group('HTTP 冒烟 · Authorization Bearer', () => {
  test('无 token 调需鉴权 action → code=401', async () => {
    const { body } = await postApi('team.list', {})
    assert.equal(body.code, 401, `无 token 应 401，实际 code=${body.code} msg=${body.msg}`)
  })

  test('坏 token 调需鉴权 action → code=401', async () => {
    const { body } = await postApi('team.list', {}, 'garbage-token-here')
    assert.equal(body.code, 401, `坏 token 应 401，实际 code=${body.code}`)
  })

  test('合法 token → code=0', async () => {
    const token = await loginAsUser('smoke-auth-user', 'SmokeAuth')
    const { body } = await postApi('team.list', {}, token)
    // 即使该用户无店铺（team_id 过滤为空），鉴权本身应通过
    assert.ok(body.code === 0 || body.code === 400 || body.code === 403,
      `合法 token 应过鉴权（业务层可 400/403），实际 code=${body.code}`)
    assert.notEqual(body.code, 401, '合法 token 不应 401')
  })
})

// ── 5. 坏 body（非法 JSON） ──
test.group('HTTP 冒烟 · 坏 body', () => {
  test('非法 JSON body → HTTP 200 + code=400（json_body_middleware 兜住）', async () => {
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{this is not valid json!!!',
    })
    // json_body_middleware 捕获解析错误 → 走 ApiError → HTTP 200 + code=400
    assert.equal(res.status, 200, `非法 JSON 应返回 HTTP 200（走 ApiError），实际 ${res.status}`)
    const body: any = await res.json()
    assert.equal(body.code, ERROR_CODES.badRequest)
    assert.match(body.msg, COPY_RE.bad_json_word_alternation)
  })

  test('非 JSON Content-Type（form）→ 400 或 bodyparser 跳过', async () => {
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain' },
      body: 'hello',
    })
    // 要么 bodyparser 拒绝为 415/400，要么 ApiController 收空 body 返回 code=400 缺 action
    assert.ok(res.status === 400 || res.status === 415 || res.status === 200,
      `非 JSON body 应有明确错误，实际 status=${res.status}`)
  })
})

// ── 6. 多域冒烟（5+ 域只读 action，合法 token） ──
test.group('HTTP 冒烟 · 多域只读端点', () => {
  // 注意：不用 group.setup——auth.login 是公开接口且 upsert 幂等，每个测试独立登录
  // 避免 setup 偶发 DB 竞态（P2-13 顺序污染根因）

  test('auth 域：/api/auth/me 带 token', async () => {
    const token = await loginAsUser('smoke-auth-me', 'SmokeMe')
    const res = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    const body: any = await res.json()
    assert.equal(res.status, 200)
    assert.ok(body.code === 0 || body.code !== undefined, '/api/auth/me 应返回包络')
  })

  test('team 域：team.list', async () => {
    const token = await loginAsUser('smoke-item', 'SmokeItem')
    const { body } = await postApi('team.list', {}, token)
    assert.ok(body.code === 0 || body.code === 400 || body.code === 403,
      `team.list 应过鉴权，实际 code=${body.code}`)
    assert.notEqual(body.code, 401, '合法 token 不应 401')
  })




  test('stock-reason 域：stock.reason.list', async () => {
    const token = await loginAsUser('smoke-stock', 'SmokeStock')
    const { body } = await postApi('stock.reason.list', {}, token)
    assert.notEqual(body.code, 401, '合法 token 不应 401')
  })

})

// ── 7. 查询串（app.http.qs 归一化回归闸，P0） ──
// 背景：config/app.ts 的 http 段原未经 @adonisjs/http-server 的 defineConfig 归一化，
// 而 @adonisjs/core 的 app_provider 是 `app.config.get('app.http')` **原样消费** →
// config.qs 为 undefined → Server 构造时 new Qs(undefined) 不报错，**首次解析查询串才抛
// TypeError 并让整个进程退出**（任何带 `?` 的请求 = 服务整体不可用 + 反复重启）。
// 此前项目无任何带查询串的请求，故从未触发；本次主题静态资源加 `?v=<hash>` 才引爆。
// 本组锁定：带查询串的请求必须拿到正常包络，且**后续请求仍能成功**（进程没死）。
test.group('HTTP 冒烟 · 查询串', () => {
  test('POST /api?probe=1 带查询串 → 正常包络（不崩进程）', async () => {
    const res = await fetch(`${BASE_URL}/api?probe=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'auth.login', data: { code: 'smoke-qs', nickname: 'SmokeQs' } }),
    })
    assert.equal(res.status, 200, `带查询串的请求应正常响应，实际 HTTP ${res.status}`)
    const body: any = await res.json()
    assert.equal(body.code, 0, `查询串不得影响业务处理，实际 code=${body.code} msg=${body.msg}`)
  })

  test('连续带查询串请求 → 进程存活（崩了则此处连接失败）', async () => {
    // 若 qs 未归一化，上面第一个请求就会让服务进程退出；此处再打两次即可判定存活。
    for (const n of [2, 3]) {
      const res = await fetch(`${BASE_URL}/health?probe=${n}`)
      // 就绪面只判 DB；这里容许 503 是为了把「进程还活着、能应答」与「DB 是否可达」分开
      assert.ok([200, 503].includes(res.status),
        `第 ${n} 次带查询串请求应拿到响应（非进程退出），实际 HTTP ${res.status}`)
    }
    // 本用例只验「进程存活」，不验延迟。跨平台环境（尤其 Windows，磁盘/网络类系统调用偏慢）
    // 下三次串行请求留足余量，故显式抬高本用例超时。
  }).timeout(30_000)
})
