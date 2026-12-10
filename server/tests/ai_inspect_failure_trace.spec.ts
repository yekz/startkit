// server/tests/ai_inspect_failure_trace.spec.ts
// 待办 docs/system/待办.md「表单 image 字段 AI 核验同步 await」行 · 残余 b 的**透因面**——
//   AI 外呼失败的真因必须一路透到员工眼前，且日志与落库面永不出现图片字节。
//
// 与同族规格 ai_check_degrade_trace.spec.ts 的分工（禁重复登记）：
//   · 对端先入库那份管「归类与留痕」＝`AiCheckFallbackReason` 五值单源、error_log 行形状、
//     超时上限被外呼腿真读走（①②③④⑤⑥⑦）；
//   · 本规格只管追加裁定的另一半＝**原因透给员工**：
//     降级文案从通用一句演进为带短原因段（`HTTP 400 Arrearage`／`响应超时`／`服务异常`），
//     并由 `FormSubmissionService` 写进 `ai_result.by_field.<字段>.msg` 与顶层 `summary`，端上据此回显；
//     ＋一条红线＝日志面与落库面永不出现 base64 图片载荷（单图 MB 级会淹掉日志通道）。
// 取证姿势：globalThis.fetch 桩按形态回放服务商真实应答，logger.error/warn 收集入数组后逐条断言；
//   桩不得「静默成功」——缺陷形态下（通用文案/日志带字节）用例必红。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import logger from '@adonisjs/core/services/logger'
import { BASE_URL } from './bootstrap.js'
import { COPY_RE } from './fixtures/error-copy.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用（ConfigService 读 global_config 要连库）
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const FormSchemas = (await import('../app/models/FormSchemas.js')).default
const FormSchemaVersions = (await import('../app/models/FormSchemaVersions.js')).default
const FormMounts = (await import('../app/models/FormMounts.js')).default
const FormSubmissions = (await import('../app/models/FormSubmissions.js')).default
const ErrorLog = (await import('../app/models/ErrorLog.js')).default
const { saveUploadBuffer } = await import('../app/services/upload.js')

const nowISO = () => new Date().toISOString()

/** 1×1 baseline JPEG：真图字节，保证 toAiImageInput 真产 Data URL（否则测不到「日志里不得出现 base64」）。 */
const JPEG_BYTES = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
  'base64',
)

const AI_RULES = JSON.stringify([
  { field: 'note', title: '备注', type: 'text', required: false },
  {
    field: 'scene', title: '现场照片', type: 'image', required: false, maxCount: 3,
    aiCheck: { enabled: true, ruleText: '照片须为团队现场', threshold: 0.5 },
  },
])

async function login(code: string, nickname = '') {
  const r = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname }),
  })
  return (await r.json()) as { data: { user_id: number } }
}

interface LogLine {
  level: 'error' | 'warn'
  obj: unknown
  msg: string
}

/**
 * logger 桩：收集 error/warn 两段。
 * @adonisjs/core/services/logger 是单例对象，属性替换即生效（同 wechat_auth_degrade.spec.ts）；
 * 断言完必须还原，否则污染同进程后续用例。
 */
function installLoggerSpy(): { lines: LogLine[]; restore: () => void } {
  const lines: LogLine[] = []
  const origError = logger.error
  const origWarn = logger.warn
  logger.error = ((obj: unknown, msg?: string) => {
    lines.push({ level: 'error', obj, msg: String(msg ?? '') })
  }) as typeof logger.error
  logger.warn = ((obj: unknown, msg?: string) => {
    lines.push({ level: 'warn', obj, msg: String(msg ?? '') })
  }) as typeof logger.warn
  return {
    lines,
    restore: () => {
      logger.error = origError
      logger.warn = origWarn
    },
  }
}

/** fetch 桩：按给定 handler 回放服务商反应；handler 缺省＝抛网络异常（DNS/连接失败形态）。 */
function installFetchStub(handler?: (body: any, init: any) => Promise<Response>): {
  bodies: any[]
  restore: () => void
} {
  const orig = globalThis.fetch
  const bodies: any[] = []
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input)
    if (!url.includes('/chat/completions')) {
      return orig(input as any, init) // 登录等非 AI 请求放行
    }
    let body: any = {}
    try { body = JSON.parse(String(init?.body || '{}')) } catch { /* 桩只服务本规格，非 JSON 即视为未命中 */ }
    bodies.push(body)
    if (!handler) throw Object.assign(new TypeError('fetch failed'), { cause: new Error('connect ECONNREFUSED') })
    return handler(body, init)
  }) as any
  return { bodies, restore: () => { globalThis.fetch = orig } }
}

/** 日志面全量序列化（含对象与文案），用于「不得出现 base64」这条红线。 */
function logsToString(lines: LogLine[]): string {
  return lines.map((l) => `${l.msg}|${JSON.stringify(l.obj)}`).join('\n')
}

/** 日志红线两条，逐条复用：前缀与长段都要挡（只挡前缀则裸 base64 漏网，只挡长段则 `data:image` 头漏网）。 */
function assertNoImageBytes(dump: string): void {
  assert.ok(!dump.includes('data:image'), '日志禁出现 Data URL 前缀')
  assert.ok(!/base64,[A-Za-z0-9+/]{64,}/.test(dump), '日志禁出现 base64 图片载荷（≥64 字符连续段）')
}

test.group('AI 外呼失败 · 原因透给员工与日志红线（待办残余 b 透因面）', (group) => {
  let ownerId = 0
  let teamId = 0
  let realRel = ''
  const mountIds: number[] = []
  const schemaIds: number[] = []

  group.setup(async () => {
    // 无 key 则 inspectImages 本地降级、fetch 桩永不触发 ⇒ 用例假绿（同族坑见 attach_ai 规格注释）
    process.env.QWEN_API_KEY = process.env.QWEN_API_KEY || 'spec-aift-key'
    realRel = await saveUploadBuffer(JPEG_BYTES, 'photos', '.jpg')
    const tag = `${process.pid}-${Date.now()}`
    ownerId = (await login(`aift-owner-${tag}`, '透因探针老板')).data.user_id
    const st = await Teams.create({
      name: `AI透因探针店-${tag}`, address: '测试路28号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = st.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
    const now = nowISO()
    const schema = await FormSchemas.create({
      name: `AI透因-${tag}`, description: null, form_rules: AI_RULES,
      status: 'published', current_version: 1,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    schemaIds.push(schema.id)
    await FormSchemaVersions.create({
      schema_id: schema.id, version: 1, name: schema.name, form_rules: AI_RULES,
      created_by: ownerId, created_at: now,
    })
    const mount = await FormMounts.create({
      slot: 'task_complete', ref_type: 'store', ref_id: teamId, ordinal: 0,
      schema_id: schema.id, version: 1, enabled: true,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    mountIds.push(mount.id)
  })

  group.teardown(async () => {
    // 留痕行按 FK 先删：`inspect()` 那两例带 teamId 走 recordServerException，error_log.team_id 指向本店
    await ErrorLog.query().where('team_id', teamId).delete()
    await FormSubmissions.query().where('team_id', teamId).delete()
    for (const id of mountIds) await FormMounts.query().where('id', id).delete()
    for (const id of schemaIds) {
      await FormSchemaVersions.query().where('schema_id', id).delete()
      await FormSchemas.query().where('id', id).delete()
    }
    await Members.query().where('team_id', teamId).delete()
// error_log 留痕走 fire-and-forget 落库（recordServerException 不 await），4 片合跑高负载下
    // 那笔 INSERT 可能晚于上面那次清理 ⇒ 删店被 error_log_team_id_foreign 挡（Japa「全过却 rc=1」竞态）。删店前再清一次。
    await ErrorLog.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
  })

  async function inspectScene() {
    const { inspect } = await import('../app/services/FormSubmissionService.js')
    return await inspect({
      teamId, slot: 'task_complete', refType: 'task_instance',
      content: { note: '杯口破损', scene: [`/uploads/${realRel}`] }, submittedBy: ownerId,
    })
  }

  test('服务商 400（账号欠费 Arrearage）→ 文案带短原因段并仍落「转人工」口径，日志零 base64', async () => {
    //  真连实证形态：兼容模式把账号闸以 HTTP 400 + error.type=Arrearage 挡回
    const fetchStub = installFetchStub(async () =>
      new Response(
        JSON.stringify({ error: { message: 'You have exceeded your quota. Please top up your account.', type: 'Arrearage' } }),
        { status: 400 },
      ))
    const spy = installLoggerSpy()
    try {
      const { inspectImages } = await import('../app/services/ai-shared.js')
      const r = await inspectImages(`/uploads/${realRel}`, '照片须为团队现场', 0.5)

      assert.equal(r.fallback, true, '外呼失败必须降级人工')
      assert.match(String(r.msg), /HTTP 400 Arrearage/, `降级文案须带可判别原因段；实测「${r.msg}」`)
      assert.match(String(r.msg), COPY_RE.ai_fallback_to_human_tail, `仍须落在现行「转人工」口径；实测「${r.msg}」`)

      const errs = spy.lines.filter((l) => l.level === 'error')
      assert.equal(errs.length, 1, `失败必须恰好落一条 error（零留痕是缺陷、双写是噪音）；实测 ${JSON.stringify(spy.lines)}`)
      const obj = errs[0]!.obj as Record<string, unknown>
      assert.equal(obj.reason, 'call_failed', `账号闸属外呼被拒，非超时；实测 ${JSON.stringify(obj)}`)
      assert.match(String(obj.cause), /HTTP 400 Arrearage/, `日志真因须带状态码与错误码；实测 ${JSON.stringify(obj)}`)

      assertNoImageBytes(logsToString(spy.lines))
      // 桩侧自证：请求体里确实带了 base64（否则上面的断言是空转）
      const sentUrl = String(fetchStub.bodies[0]?.messages?.[0]?.content?.[0]?.image_url?.url ?? '')
      assert.ok(sentUrl.startsWith('data:image/jpeg;base64,'), `用例前提是「真发 Data URL 被拒」；实测「${sentUrl.slice(0, 40)}」`)
    } finally {
      spy.restore()
      fetchStub.restore()
    }
  })

  test('超时（后台覆盖 ai.qwen_timeout_ms 生效）→ 文案标「响应超时」，与「外呼被拒」区分开', async () => {
    const { configSet, configDelete, clearConfigCache } = await import('../app/services/ConfigService.js')
    // 桩必须尊重 AbortSignal：不响应 abort 的桩让 fetchWithTimeout 永挂，超时支路反而测不到
    const fetchStub = installFetchStub((_body: any, init: any) =>
      new Promise<Response>((_resolve, reject) => {
        const sig = init?.signal as AbortSignal | undefined
        const fire = () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))
        if (sig?.aborted) fire()
        else sig?.addEventListener('abort', fire)
      }))
    const spy = installLoggerSpy()
    await configSet('ai.qwen_timeout_ms', '1000', null)
    clearConfigCache()
    try {
      const { inspectImages } = await import('../app/services/ai-shared.js')
      const startedAt = Date.now()
      const r = await inspectImages(`/uploads/${realRel}`, '照片须为团队现场', 0.5)
      const elapsed = Date.now() - startedAt

      assert.equal(r.fallback, true)
      assert.match(String(r.msg), /响应超时/, `超时须与「外呼被拒」区分开；实测「${r.msg}」`)
      const errs = spy.lines.filter((l) => l.level === 'error')
      assert.equal(errs.length, 1, `超时恰好落一条 error；实测 ${JSON.stringify(spy.lines)}`)
      const obj = errs[0]!.obj as Record<string, unknown>
      assert.equal(obj.reason, 'timeout')
      // 后台把上限调到 1000ms 就必须真的按 1000ms 掐；跑到 30000 说明读的是字面量而非配置中心（残余 a 的原缺陷形态）
      assert.ok(elapsed < 5000, `超时须取配置中心覆盖值（1000ms）；实测 ${elapsed}ms`)
      assert.match(String(obj.cause), />1000ms/, `留痕须点名生效值；实测 ${JSON.stringify(obj)}`)
      assertNoImageBytes(logsToString(spy.lines))
    } finally {
      spy.restore()
      fetchStub.restore()
      await configDelete('ai.qwen_timeout_ms', 0)
      clearConfigCache()
    }
  })

  test('网络异常（连接层失败）→ 文案标「服务异常」，日志仍落 error', async () => {
    const fetchStub = installFetchStub() // 缺省 handler＝throw TypeError('fetch failed')
    const spy = installLoggerSpy()
    try {
      const { inspectImages } = await import('../app/services/ai-shared.js')
      const r = await inspectImages(`/uploads/${realRel}`, '照片须为团队现场', 0.5)

      assert.equal(r.fallback, true)
      assert.match(String(r.msg), /服务异常/, `网络层失败须标成「服务异常」而非静默通用文案；实测「${r.msg}」`)
      const errs = spy.lines.filter((l) => l.level === 'error')
      assert.equal(errs.length, 1, `网络失败必须留痕；实测 ${JSON.stringify(spy.lines)}`)
      assert.equal((errs[0]!.obj as Record<string, unknown>).reason, 'call_failed')
    } finally {
      spy.restore()
      fetchStub.restore()
    }
  })

  test('短原因词表单源：错误码两种落点（code／type）同形，无码应答只写状态码', async () => {
    const cases: Array<{ body: string; status: number; expect: string }> = [
      // DashScope 兼容模式走 error.type，阿里云原生 REST 走顶层 code——两处都得认，否则同一账号闸在两端文案不同
      { body: JSON.stringify({ error: { message: 'm', type: 'Throttling' } }), status: 429, expect: 'HTTP 429 Throttling' },
      { body: JSON.stringify({ code: 'InternalError', message: 'm' }), status: 500, expect: 'HTTP 500 InternalError' },
      // 非 JSON 应答体（网关 HTML 错误页形态）不得把原文透给员工，只落状态码
      { body: '<html>502 Bad Gateway</html>', status: 502, expect: 'HTTP 502' },
    ]
    const spy = installLoggerSpy()
    try {
      const { inspectImages } = await import('../app/services/ai-shared.js')
      for (const c of cases) {
        const fetchStub = installFetchStub(async () => new Response(c.body, { status: c.status }))
        try {
          const r = await inspectImages(`/uploads/${realRel}`, '照片须为团队现场', 0.5)
          assert.equal(r.fallback, true)
          assert.ok(String(r.msg).includes(c.expect), `期望原因段「${c.expect}」；实测「${r.msg}」`)
          assert.ok(!String(r.msg).includes('<html>'), `应答原文禁透给员工；实测「${r.msg}」`)
        } finally {
          fetchStub.restore()
        }
      }
      assertNoImageBytes(logsToString(spy.lines))
    } finally {
      spy.restore()
    }
  })

  test('inspect() 落库面：by_field 带原因段、顶层 summary 顶上、ai_status=skipped', async () => {
    const fetchStub = installFetchStub(async () =>
      new Response(JSON.stringify({ error: { message: 'overdue-payment', code: 'Arrearage' } }), { status: 400 }))
    const spy = installLoggerSpy()
    try {
      const prep = await inspectScene()
      const parsed = JSON.parse(String(prep.aiResult)) as {
        by_field: Record<string, { summary?: string; msg?: string; fallback?: boolean }>
        summary: string
        fallback: boolean
      }

      assert.equal(prep.aiStatus, 'skipped', '外呼失败仍按现行语义转人工')
      assert.equal(parsed.fallback, true)
      assert.equal(parsed.by_field.scene!.fallback, true)
      assert.match(String(parsed.by_field.scene!.msg), /HTTP 400 Arrearage/,
        `原因段须随字段落库（端上据此回显）；实测 ${JSON.stringify(parsed.by_field.scene)}`)
      assert.match(String(parsed.summary), /HTTP 400 Arrearage/,
        `字段无 summary 时顶层 summary 须用原因段顶上；实测「${parsed.summary}」`)
      assert.ok(!String(prep.aiResult).includes('base64,'), '落库面同样禁出现图片字节')
    } finally {
      spy.restore()
      fetchStub.restore()
    }
  })

  test('成功核验路径不得新增留痕噪音，且 msg 恒空串（不给员工看无意义的原因段）', async () => {
    const fetchStub = installFetchStub(async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ score: 95, passed: true, issues: [], summary: '现场合格' }) } }] }),
        { status: 200 },
      ))
    const spy = installLoggerSpy()
    try {
      const { inspectImages } = await import('../app/services/ai-shared.js')
      const r = await inspectImages(`/uploads/${realRel}`, '照片须为团队现场', 0.5)
      assert.equal(r.ok, true)
      assert.equal(r.fallback, false)
      assert.equal(r.msg, undefined, '非降级不挂原因段')
      assert.deepEqual(spy.lines, [], `成功路径不该产生任何 AI 日志；实测 ${JSON.stringify(spy.lines)}`)
    } finally {
      spy.restore()
      fetchStub.restore()
    }
  })

  test('非降级字段落库 msg 恒空串（原因段只在降级时随行）', async () => {
    const fetchStub = installFetchStub(async () =>
      new Response(
        JSON.stringify({ choices: [{ message: { content: JSON.stringify({ score: 95, passed: true, issues: [], summary: '现场合格' }) } }] }),
        { status: 200 },
      ))
    const spy = installLoggerSpy()
    try {
      const prep = await inspectScene()
      const parsed = JSON.parse(String(prep.aiResult)) as {
        by_field: Record<string, { msg?: string; summary?: string }>
      }
      assert.equal(prep.aiStatus, 'passed')
      assert.equal(parsed.by_field.scene!.msg, '', `成功字段不得带原因段；实测「${parsed.by_field.scene!.msg}」`)
      assert.equal(parsed.by_field.scene!.summary, '现场合格')
    } finally {
      spy.restore()
      fetchStub.restore()
    }
  })
})
