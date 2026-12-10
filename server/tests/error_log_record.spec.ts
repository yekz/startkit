// tests/error_log_record.spec.ts — 服务端异常入库单源（第四期债务 OD-01 症状① 红线）
//
// 【缺陷】`error_log` 的服务端行近乎 0，且表里有的行后台也筛不到：
//   ① 业务主通道 `POST /api` 的兜底 catch（controllers/ApiController.ts）为收敛对外文案而吞掉异常、
//      不再向上冒泡 ⇒ exceptions/handler.ts 的 report() 对主流量**永不触发**，详情既不入库也不报错；
//   ② 唯一入库点内联 source='adonis-exception-handler'、kind='unexpected'，而后台读取侧词表是
//      source ∈ {server, client}、kind ∈ {exception, defense, js, warn} ⇒ 按任何 UI 组合筛都恒零命中。
// 【修复】入库行形状与取值收为单源 services/lib/error-log-record.ts，由两条触发路径共同调用；
//        取值改为读侧词表内的 source='server' / kind='exception'。
// 【红线】本档 ①② 改取值 → 用例 ①② 变红；ApiController/handler 改回自行拼行 →
//        tests/test_error_log_kind_alignment.py::test_server_write_side_is_single_source 变红。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { COPY_TEXT } from './fixtures/error-copy.js'
import './factory_helper.js'

const { serverErrorLogRow, recordServerError } = await import('../app/services/lib/error-log-record.js')
const { metricDomainOf, incExceptionRecorded, incExceptionWriteFailed } = await import(
  '../app/services/lib/server-metrics.js'
)
const { default: ErrorLog } = await import('../app/models/ErrorLog.js')
// ⑤⑥⑦ 走真入口：直调 POST /api 的 handle()，故连带 import 注册表与 logger
const { handle: apiHandle } = await import('../app/controllers/ApiController.js')
const registry = await import('../app/api/registry.js')
const { err, ERROR_CODES } = await import('../app/services/util.js')
const { default: logger } = await import('@adonisjs/core/services/logger')

/** 最小 ctx 桩：只覆盖 error-log-record 实际读取的面 */
const stubCtx = (overrides: Record<string, unknown> = {}) => ({
  request: {
    body: () => overrides.body ?? {},
    method: () => overrides.method ?? 'POST',
    url: () => overrides.url ?? '/api',
  },
  state: overrides.state ?? {},
  auth_user: overrides.auth_user ?? null,
}) as any

/** 轮等待 fire-and-forget 落库（不 await 是设计前提，故只能按条件等） */
async function waitForRow(message: string, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const row = await ErrorLog.query().where('message', message).first()
    if (row) return row
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`error_log 未在 ${timeoutMs}ms 内出现 message=${JSON.stringify(message)} 的行`)
}

test.group('服务端异常入库 · OD-01 红线', () => {
  test('① 行形状取读侧词表：source=server、kind=exception、client 三列恒 null', () => {
    const row = serverErrorLogRow(stubCtx(), new Error('probe-①')) as Record<string, unknown>
    assert.equal(row.source, 'server', 'source 必须是后台筛选值')
    assert.equal(row.kind, 'exception', 'kind 必须在后台 kind 白名单内')
    assert.equal(row.client_source, null)
    assert.equal(row.client_type, null)
    assert.equal(row.page, null)
    assert.equal(row.message, 'probe-①')
    assert.equal(row.action, 'POST /api', 'action 缺省为 `${method} ${url}`')
    assert.match(String(row.created_at), /\+08:00$/, 'created_at 为东八区 ISO 串')
  })

  test('② team_id / user_id / openid 从 ctx 取，action 可由调用方覆盖为业务动作名', () => {
    const ctx = stubCtx({ state: { teamId: 7 }, auth_user: { id: 31, openid: 'o_probe' } })
    const row = serverErrorLogRow(ctx, new Error('probe-②'), { action: 'item.create' }) as Record<string, unknown>
    assert.equal(row.action, 'item.create', 'ApiController 路径落的是 action 名（后台按前缀 LIKE 筛）')
    assert.equal(row.team_id, 7)
    assert.equal(row.user_id, 31)
    assert.equal(row.openid, 'o_probe')

    // body.team_id 兜底：ctx.state 无 teamId 时回落请求体
    const byBody = serverErrorLogRow(stubCtx({ body: { team_id: '9' } }), new Error('probe-②b')) as Record<string, unknown>
    assert.equal(byBody.team_id, 9)
  })

  test('③ recordServerError 真落库且按后台筛选口径可查回（fire-and-forget）', async () => {
    const message = `probe-③-${Date.now()}`
    recordServerError(stubCtx({ state: { teamId: 1 } }), new Error(message), { action: 'probe.action' })
    const row = await waitForRow(message)
    assert.equal(row.source, 'server')
    assert.equal(row.kind, 'exception')
    assert.equal(row.action, 'probe.action')
    assert.ok(String(row.stack).length > 0, 'stack 应随 Error 入库存证')
    // 后台读取侧的筛选组合（source=server + kind=exception）必须命中本行——症状② 的判据
    const found = await ErrorLog.query().where('source', 'server').where('kind', 'exception')
      .where('action', 'probe.action').where('message', message).first()
    assert.ok(found, '后台按 source/kind 筛不到刚写入的服务端异常行＝症状② 复发')
    await ErrorLog.query().where('message', message).delete()
  })

  test('④ 非 Error 入参不炸库：message 回落 String(error)，stack 为 null', async () => {
    const row = serverErrorLogRow(stubCtx(), '裸字符串异常') as Record<string, unknown>
    assert.equal(row.message, '裸字符串异常')
    assert.equal(row.stack, null)
  })
})

// 【红线 ⑤~⑨】POST /api 兜底 catch 的三条静默面（一批收口）：
//   · ApiError 分支曾无条件直接 return ⇒ 5xx 的 ApiError（`err.server()`、registry 鉴权元数据缺项）
//     既不 logger 也不入库，且异常被吞后全局 handler.report() 不触发——服务端 5xx 详情两头空；
//   · 数字 code ≥500 分支曾只 fire-and-forget 入库（无 logger.error），error_log 写失败即彻底无痕；
//   · 数字 code <500 分支既不 log 也不入库，且把 `e.message` 原样回显给前端 = U-P1-19 掩码的漏口。
// 现口径：ApiError **对外文案不收敛**（原文回显，排障价值优先）；
//   非 ApiError 的意外错误对外一律 publicErrorText（生产固定文案、dev 保留原文）；
//   4xx（含 ApiError 4xx 与第三方 4xx）不入 error_log，否则认证/校验失败把表淹没。
const PROBE_PREFIX = 'probeOd01'

/**
 * 临时登记探针 action 走真入口 `handle()`，捕获响应信封与 logger 调用。
 * @param nodeEnv 需要验生产掩码时临时改写 NODE_ENV（publicErrorText 的唯一分支依据），跑完必还原
 */
async function probeThroughApiCatch(
  method: string,
  meta: { auth: string[]; perms?: string },
  thrown: unknown,
  nodeEnv?: string,
): Promise<{ envelope: Record<string, unknown>; errorLines: unknown[]; warnLines: unknown[] }> {
  const action = `${PROBE_PREFIX}.${method}`
  ;(registry.ACTION_TO_MODULE as Record<string, unknown>)[PROBE_PREFIX] = {
    [method]: async () => {
      throw thrown
    },
  }
  ;(registry.ACTION_META as Record<string, unknown>)[action] = meta

  const errorLines: unknown[] = []
  const warnLines: unknown[] = []
  const originalError = logger.error
  const originalWarn = logger.warn
  logger.error = ((...args: unknown[]) => {
    errorLines.push(args)
  }) as typeof logger.error
  logger.warn = ((...args: unknown[]) => {
    warnLines.push(args)
  }) as typeof logger.warn

  const savedEnv = process.env.NODE_ENV
  if (nodeEnv !== undefined) process.env.NODE_ENV = nodeEnv

  let envelope: Record<string, unknown> = {}
  const ctx = {
    ...stubCtx({ method: 'POST', url: '/api' }),
    request: {
      body: () => ({ action }),
      body_: { action },
      _body: { action },
      method: () => 'POST',
      url: () => '/api',
    },
    params: {},
    response: {
      status: () => ({
        send: (payload: Record<string, unknown>) => {
          envelope = payload
        },
      }),
    },
  } as any

  try {
    await apiHandle(ctx)
  } finally {
    logger.error = originalError
    logger.warn = originalWarn
    if (nodeEnv !== undefined) {
      if (savedEnv === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = savedEnv
    }
    delete (registry.ACTION_TO_MODULE as Record<string, unknown>)[PROBE_PREFIX]
    delete (registry.ACTION_META as Record<string, unknown>)[action]
  }
  return { envelope, errorLines, warnLines }
}

test.group('POST /api 兜底 catch · 意外错误留痕', () => {
  test('⑤ ApiError 5xx → logger.error + error_log 双留痕，对外 msg 保持原文', async () => {
    const message = `probe-⑤-${Date.now()}`
    const { envelope, errorLines } = await probeThroughApiCatch(
      'boom500',
      { auth: [] },
      err.server(message),
    )

    assert.equal(envelope.code, 500)
    assert.equal(envelope.msg, message, '对外文案不收敛是本批裁定，改成兜底文案须重新报批')
    assert.equal(errorLines.length, 1, 'ApiError 5xx 未落 logger.error ⇒ 服务端 5xx 重新静默')

    const row = await waitForRow(message)
    assert.equal(row.action, `${PROBE_PREFIX}.boom500`, 'action 列须是本批 action 名，供后台按前缀筛')
    assert.equal(row.kind, 'exception')
    await ErrorLog.query().where('message', message).delete()
  })

  test('⑥ ApiError 4xx → 不入库、不打错误日志（认证/校验失败不得淹没 error_log）', async () => {
    const message = `probe-⑥-${Date.now()}`
    const { envelope, errorLines, warnLines } = await probeThroughApiCatch(
      'boom403',
      { auth: [], perms: 'x.y' },
      err.forbidden(message),
    )

    assert.equal(envelope.code, 403)
    assert.equal(errorLines.length, 0, '业务 4xx 落错误日志 = 表被认证失败淹没')
    assert.equal(warnLines.length, 0)
    const row = await ErrorLog.query().where('message', message).first()
    assert.equal(row, null, '4xx 不应入库')
  })

  test('⑦ 鉴权元数据缺项（perm 无 perms）抛的 ApiError 500 同样留痕', async () => {
    // 真实成因复现：auth 链含 'perm' 但漏登记 perms → registry 抛 500「缺 perms 元数据」，
    // 属配置 bug，修复前在工作台外完全静默（表里、日志里都找不到）。
    // action 名带时间戳使 registry 那句 message 本身可唯一定位。
    const method = `missingPerms${Date.now()}`
    const action = `${PROBE_PREFIX}.${method}`
    const { envelope, errorLines } = await probeThroughApiCatch(method, { auth: ['perm'] }, new Error('不该被调用'))

    assert.equal(envelope.code, 500)
    assert.equal(envelope.msg, `action ${action} ${COPY_TEXT.registry_missing_perms_meta}`)
    assert.equal(errorLines.length, 1)

    const row = await waitForRow(envelope.msg as string)
    assert.equal(row.action, action)
    await ErrorLog.query().where('message', envelope.msg as string).delete()
  })

  test('⑧ 非 ApiError 的数字 code ≥500 → logger.error 与入库同时成立（DB 挂了也得有文本痕）', async () => {
    const message = `probe-⑧-${Date.now()}`
    const { envelope, errorLines, warnLines } = await probeThroughApiCatch(
      'plain503',
      { auth: [] },
      Object.assign(new Error(message), { code: 503 }),
    )

    assert.equal(envelope.code, 503, '第三方异常的自身码仍作信封 code')
    assert.equal(errorLines.length, 1, '曾只 fire-and-forget 入库、无 logger.error ⇒ error_log 写失败即无痕')
    assert.equal(warnLines.length, 0)
    // dev/test 保留原文（publicErrorText 的环境口径），生产见用例 ⑨
    assert.equal(envelope.msg, message)

    const row = await waitForRow(message)
    assert.equal(row.action, `${PROBE_PREFIX}.plain503`)
    await ErrorLog.query().where('message', message).delete()
  })

  test('⑨ 数字 code 分支对外掩码 + <500 只 warn 不入库（U-P1-19 漏口收口）', async () => {
    // 两个子场景各用独立 message：入库是 fire-and-forget，共用 message 会让「4xx 不入库」
    // 判到 5xx 那条迟到的行（合并树门禁实测红过一次，非代码缺陷、是用例取证缺陷）。
    const prodMessage = `probe-⑨-prod-${Date.now()}`
    const fourMessage = `probe-⑨-4xx-${Date.now()}`

    // 生产：非 ApiError 的意外错误不得把 e.message 原样吐给前端
    const prod = await probeThroughApiCatch(
      'maskProd',
      { auth: [] },
      Object.assign(new Error(prodMessage), { code: 500 }),
      'production',
    )
    assert.equal(prod.envelope.code, ERROR_CODES.server)
    assert.equal(prod.envelope.msg, COPY_TEXT.server_internal_error, '生产回显原文 = U-P1-19 泄漏面复发')
    assert.equal(prod.errorLines.length, 1, '生产掩码后必须自己落详情日志')
    // 掩码不丢详情：库里那条仍是原文
    const prodRow = await waitForRow(prodMessage)
    assert.equal(prodRow.action, `${PROBE_PREFIX}.maskProd`)
    await ErrorLog.query().where('message', prodMessage).delete()

    // 4xx：只留痕不入库，避免上游 4xx 噪音淹没 error_log
    const four = await probeThroughApiCatch(
      'plain429',
      { auth: [] },
      Object.assign(new Error(fourMessage), { code: 429 }),
    )
    assert.equal(four.envelope.code, 429)
    assert.equal(four.warnLines.length, 1, '第三方 4xx 完全无痕')
    assert.equal(four.errorLines.length, 0)
    const row = await ErrorLog.query().where('message', fourMessage).first()
    assert.equal(row, null, '4xx 不应入库')
  })
})

// 【红线 ⑩⑪】指标这条腿（OD-01 症状③「全仓零指标出口」，「甲」＝复用树内
//   已接线的 OpenTelemetry，不新增指标库、不开 /metrics 路由）：
//   表回答「出了什么错」，计数回答「错得多不多」，两者互斥覆盖同一条链——
//   error_log 写库失败时表里没有行，异常只能靠 server.exception.write_failed 发现。
//   名字与取 meter 的位置单源在 app/services/lib/server-metrics.ts，
//   散到业务代码由 tests/test_server_metrics_outlet.py 拦下。
test.group('服务端异常指标 · OD-01 症状③', () => {
  test('⑩ 动作名归一成低基数维度（时间序列条数不随动作数膨胀）', () => {
    assert.equal(metricDomainOf('item.create'), 'item')
    assert.equal(metricDomainOf('admin.configList'), 'admin')
    assert.equal(metricDomainOf('x.y.z'), 'x', '多段动作名只取第一段')
    assert.equal(metricDomainOf('POST /api'), 'api', '无 HTTP 上下文之外的兜底 action 形态')
    assert.equal(metricDomainOf(''), 'other')
    assert.doesNotMatch(metricDomainOf('item.create'), /\./, '维度值不得含点（collector 侧按点分层）')
  })

  test('⑪ 未配 collector 时打点退化为 no-op，既不抛也不影响入库', async () => {
    // Japa 跑测环境 NODE_ENV=test ⇒ otel 不启 SDK，走的是全局 no-op meter 这条路径
    incExceptionRecorded('probe.action')
    incExceptionRecorded('')
    incExceptionWriteFailed()
    const message = `probe-⑪-${Date.now()}`
    recordServerError(stubCtx({ state: { teamId: 1 } }), new Error(message), { action: 'probe.metric' })
    const row = await waitForRow(message)
    assert.equal(row.kind, 'exception', '打点异常不得影响 error_log 这条腿')
    await ErrorLog.query().where('message', message).delete()
  })
})
