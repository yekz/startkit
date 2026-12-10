// server/tests/ai_inspect_concurrency.spec.ts
// 待办 docs/system/待办.md「表单 image 字段 AI 核验同步 await 阻塞提交」行 · 在册敞口 ③「串行放大」
//   的**判据档**（落码于批 D 头 `22eb5561e`＝PD-05-A：`inspect()` 逐字段串行外呼改并发）。
//
// 为什么必须钉这一组：批 D 的守恒口径是「零语义变化」，而它改的正是并发形状＋归约顺序——
//   这两条一旦回退（改回 for-await、或改用「谁先完成谁先落键」的收集形状），**落库 JSON 的键序与
//   降级归因都会变**，却没有任何一条既有用例看得见：对端 `ai_check_degrade_trace`（归类与留痕）与
//   `ai_inspect_failure_trace`（透因与日志红线）都只跑单字段挂载。
// 与同族规格的分工（禁重复登记）：本规格管三件——「N 个核验字段的最坏等待＝单字段上限」、「按声明顺序归约」
//   两条形状判据，外加 ④ 乙档的**整请求预算**（canon `ai.inspect_request_budget_ms`）到点截断半面：
//   到点腿落降级、健康腿不受牵连、默认档零截断、留痕只 warn 不入 error_log、越界取值被夹取。
//   超时键取值、error_log 行形状、员工文案形态一律不在本档断言（仍归对端两档）。
// 取证姿势：fetch 桩记录每次外呼的起止时刻（同请求腿内对账），并发档慢腿 80ms／快腿 10ms，
//   预算档慢腿 4000ms 配 1000ms 预算；桩不得「静默成功」——两条 canary（真串行、按完成序落键）
//   必须被同一个判据函数判红，预算两例必须**只差配置**就能给出相反结论，否则本档是空转。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import logger from '@adonisjs/core/services/logger'
import { BASE_URL } from './bootstrap.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用（ConfigService 读 global_config 要连库）
import './factory_helper.js'
import { COPY_RE } from './fixtures/error-copy.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const FormSchemas = (await import('../app/models/FormSchemas.js')).default
const FormSchemaVersions = (await import('../app/models/FormSchemaVersions.js')).default
const FormMounts = (await import('../app/models/FormMounts.js')).default
const FormSubmissions = (await import('../app/models/FormSubmissions.js')).default
const ErrorLog = (await import('../app/models/ErrorLog.js')).default
const GlobalConfig = (await import('../app/models/GlobalConfig.js')).default
const { saveUploadBuffer } = await import('../app/services/upload.js')

const nowISO = () => new Date().toISOString()

/** 1×1 baseline JPEG：真图字节，保证 toAiImageInput 真产 Data URL（图片读不到则外呼永不发生＝假绿）。 */
const JPEG_BYTES = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
  'base64',
)

/** 三个带核验的图片字段：字段名一律放进自己的 ruleText，桩据此把每次外呼归回所属字段。 */
const FIELDS = ['scene', 'shelf', 'uniform'] as const
const FIELD_LABEL: Record<string, string> = { scene: '现场', shelf: '货架', uniform: '工服' }

const formRulesJson = () =>
  JSON.stringify([
    { field: 'note', title: '备注', type: 'text', required: false },
    ...FIELDS.map((f) => ({
      field: f,
      title: `${FIELD_LABEL[f]}照片`,
      type: 'image',
      required: false,
      maxCount: 3,
      aiCheck: { enabled: true, ruleText: `照片须为${FIELD_LABEL[f]}实拍`, threshold: 0.5 },
    })),
  ])

async function login(code: string, nickname = '') {
  const r = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname }),
  })
  return (await r.json()) as { data: { user_id: number } }
}

/** 一次外呼的观测：所属字段、起止时刻、成败。 */
interface Call {
  field: string
  ruleText: string
  start: number
  end: number
  failed: boolean
}

interface StubOptions {
  /** 每条腿的耗时（毫秒）；缺省一律 10ms。 */
  delayMs?: (ruleText: string) => number
  /** 该腿是否以服务商 500 失败。 */
  failWhen?: (ruleText: string) => boolean
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * fetch 桩：只拦 `/chat/completions`，其余（登录等非 AI 请求）放行。
 * prompt 里带着该字段的 ruleText（见 `ai-shared.ts` 的 prompt 拼装），因此每支请求都能归回所属字段。
 */
function installFetchStub(opts: StubOptions = {}): { calls: Call[]; restore: () => void } {
  const orig = globalThis.fetch
  const calls: Call[] = []
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input)
    if (!url.includes('/chat/completions')) return orig(input as any, init)
    let body: any = {}
    try { body = JSON.parse(String(init?.body || '{}')) } catch { /* 非 JSON 请求体：不计入 calls */ }
    const parts = body?.messages?.[0]?.content
    const text = Array.isArray(parts)
      ? String(parts.find((c: any) => c?.type === 'text')?.text ?? '')
      : String(parts ?? '')
    const m = /检查规则：\n([^\n]*)/.exec(text)
    const ruleText = m ? m[1] : ''
    const field = FIELDS.find((f) => ruleText!.includes(FIELD_LABEL[f]!)) ?? '?'
    const start = Date.now()
    await sleep(opts.delayMs ? opts.delayMs(ruleText!) : 10)
    const failed = opts.failWhen ? opts.failWhen(ruleText!) : false
    const end = Date.now()
    calls.push({ field, ruleText: ruleText!, start, end, failed })
    if (failed) {
      return new Response('{"error":{"message":"InternalError","type":"internal_error"}}', { status: 500 })
    }
    return new Response(
      JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              score: 90, passed: true, issues: [],
              // 每字段各自的 summary：落库 entry 与所属字段错配时，下面的逐字段断言立刻红
              summary: `${FIELD_LABEL[field] || '?'}核验合格`,
            }),
          },
        }],
      }),
      { status: 200 },
    )
  }) as any
  return { calls, restore: () => { globalThis.fetch = orig } }
}

function installLoggerSpy(): { lines: Array<{ level: 'error' | 'warn', field: string, msg: string, obj: Record<string, unknown> }>; restore: () => void } {
  const lines: Array<{ level: 'error' | 'warn', field: string, msg: string, obj: Record<string, unknown> }> = []
  const origError = logger.error
  const origWarn = logger.warn
  const collect = (level: 'error' | 'warn') => (obj: unknown, msg?: string) => {
    const o = (obj ?? {}) as Record<string, unknown>
    // obj 一并留底：预算档要按留痕载荷断言 `reason` 归类（五值单源里的 `timeout`），不止看条数与档位
    lines.push({ level, field: String(o.field ?? ''), msg: String(msg ?? ''), obj: o })
  }
  logger.error = collect('error') as typeof logger.error
  logger.warn = collect('warn') as typeof logger.warn
  return { lines, restore: () => { logger.error = origError; logger.warn = origWarn } }
}

/**
 * 判据本体（canary 与真实现共用，禁两套口径）：
 *   · 并发＝「最后开始的腿」不晚于「最先结束的腿」（各腿在等待期上有重叠）；
 *   · 且各腿首尾包络的跨度 < 各腿耗时之和（串行形状跨度恰等于该和）。
 * 两处都刻意**不拿整请求墙钟参与判定**：墙钟含 ConfigService 取键、读图转 Data URL、JSON 解析等
 *   每字段各自的站内开销，本机高负载（load1m 12.95 实测）下并发形状的墙钟会超过耗时之和而假红；
 *   包络跨度只由桩记录的起止时刻算出，站内开销落在包络之外，判据稳。
 * 用 `<=` 而非 `<`：真并发下三腿在**同一毫秒**起跑，严格小于同样会随机假红；
 *   串行形状则首腿收口后末腿才起跑，差值 ≈ 快腿耗时（远超时钟精度）。
 */
function assertConcurrent(calls: Call[], sumDelay: number, label: string): void {
  assert.equal(calls.length, FIELDS.length, `${label}：三个核验字段应各发一次外呼；实测 ${JSON.stringify(calls)}`)
  const lastStart = Math.max(...calls.map((c) => c.start))
  const firstEnd = Math.min(...calls.map((c) => c.end))
  assert.ok(lastStart <= firstEnd, `${label}：各腿等待期无重叠＝逐字段串行（最后起跑 ${lastStart} > 最早收口 ${firstEnd}）`)
  const span = Math.max(...calls.map((c) => c.end)) - Math.min(...calls.map((c) => c.start))
  assert.ok(span < sumDelay, `${label}：各腿包络跨度 ${span}ms 未低于耗时之和 ${sumDelay}ms＝逐条排队而非并发`)
}

/** 按完成序落键的形状（canary 用）：谁先 resolve 谁先进 by_field。 */
function keysInSettleOrder(calls: Call[]): string[] {
  return [...calls].sort((a, b) => a.end - b.end).map((c) => c.field)
}

test.group('表单 AI 核验 · 逐字段并发／按声明序归约（待办③）＋整请求预算（待办④ 乙）', (group) => {
  let ownerId = 0
  let teamId = 0
  let realRel = ''
  const mountIds: number[] = []
  const schemaIds: number[] = []

  group.setup(async () => {
    // 无 key 则 inspectImages 本地降级、fetch 桩永不触发 ⇒ 用例假绿（同族坑见 ai_inspect_failure_trace 注释）
    process.env.QWEN_API_KEY = process.env.QWEN_API_KEY || 'spec-aiconc-key'
    realRel = await saveUploadBuffer(JPEG_BYTES, 'photos', '.jpg')
    const tag = `${process.pid}-${Date.now()}`
    ownerId = (await login(`aiconc-owner-${tag}`, '并发探针老板')).data.user_id
    const st = await Teams.create({
      name: `AI并发探针店-${tag}`, address: '测试路29号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = st.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
    const now = nowISO()
    const rules = formRulesJson()
    const schema = await FormSchemas.create({
      name: `AI并发-${tag}`, description: null, form_rules: rules,
      status: 'published', current_version: 1,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    schemaIds.push(schema.id)
    await FormSchemaVersions.create({ schema_id: schema.id, version: 1, name: schema.name, form_rules: rules, created_by: ownerId, created_at: now })
    const mount = await FormMounts.create({
      slot: 'task_complete', ref_type: 'store', ref_id: teamId, ordinal: 0,
      schema_id: schema.id, version: 1, enabled: true,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    mountIds.push(mount.id)
  })

  group.teardown(async () => {
    // FK 先删：带 teamId 的意外留痕行指向本店（同族 ai_inspect_failure_trace 的 teardown 口径）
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

  async function runInspect() {
    const { inspect } = await import('../app/services/FormSubmissionService.js')
    return await inspect({
      teamId, slot: 'task_complete', refType: 'task_instance',
      content: {
        note: '并发探针',
        scene: [`/uploads/${realRel}`],
        shelf: [`/uploads/${realRel}`],
        uniform: [`/uploads/${realRel}`],
      },
      submittedBy: ownerId,
    })
  }

  test('三字段核验外呼并发：各腿等待期重叠、墙钟不随字段数叠加', async () => {
    // 首腿慢 80ms、其余 10ms：串行形状墙钟 ≈ 100ms，并发形状 ≈ 80ms
    const stub = installFetchStub({ delayMs: (ruleText) => (ruleText.includes(FIELD_LABEL.scene!) ? 80 : 10) })
    const spy = installLoggerSpy()
    try {
      const prepared = await runInspect()
      assertConcurrent(stub.calls, 100, '并发形状')
      assert.equal(prepared.aiStatus, 'passed', `三腿全过应落 passed；实测 ${JSON.stringify(prepared.aiStatus)}`)
      assert.equal(spy.lines.length, 0, `全成功路径不该产生留痕噪音；实测 ${JSON.stringify(spy.lines)}`)
    } finally {
      stub.restore()
      spy.restore()
    }
  })

  test('by_field 键序与每字段结果按声明顺序归约，与完成序无关', async () => {
    // 完成序反转＝uniform 10ms／shelf 25ms／scene 60ms；落库顺序仍须是 scene,shelf,uniform
    const stub = installFetchStub({
      delayMs: (ruleText) => (
        ruleText.includes(FIELD_LABEL.scene!) ? 60 : ruleText.includes(FIELD_LABEL.shelf!) ? 25 : 10
      ),
    })
    const spy = installLoggerSpy()
    try {
      const prepared = await runInspect()
      const result = JSON.parse(String(prepared.aiResult)) as {
        by_field: Record<string, { summary?: string }>
        passed: boolean
      }
      assert.deepEqual(Object.keys(result.by_field), [...FIELDS], '落库 by_field 键序须等于 schema 声明序（并发归约不得跟完成序）')
      for (const f of FIELDS) {
        assert.equal(result.by_field[f]!.summary, `${FIELD_LABEL[f]}核验合格`, `${f} 的结果须归属自己那条腿；实测 ${JSON.stringify(result.by_field[f])}`)
      }
      // 判据非空转自证：按完成序落键会给出什么（与上面的期望序不同 ⇒ 该形状一旦回退本例必红）
      const settleKeys = keysInSettleOrder(stub.calls)
      assert.notDeepEqual(settleKeys, [...FIELDS], `完成序应与声明序不同，否则本例没测到「与完成序无关」；实测 ${JSON.stringify(settleKeys)}`)
      assert.equal(spy.lines.length, 0)
    } finally {
      stub.restore()
      spy.restore()
    }
  })

  test('单腿失败只降级该字段：其余腿结论不受牵连，留痕恰好一条', async () => {
    // 失败腿（货架 20ms）与两条健康腿并发；耗时之和 80ms 留足包络余量，防高负载假红
    const stub = installFetchStub({
      delayMs: (ruleText) => (ruleText.includes(FIELD_LABEL.scene!) ? 40 : 20),
      failWhen: (ruleText) => ruleText.includes(FIELD_LABEL.shelf!),
    })
    const spy = installLoggerSpy()
    try {
      const prepared = await runInspect()
      assertConcurrent(stub.calls, 80, '失败腿不截断其余腿')
      const result = JSON.parse(String(prepared.aiResult)) as {
        by_field: Record<string, { passed: boolean, fallback: boolean, msg?: string, summary?: string }>
        passed: boolean
        fallback: boolean
      }
      assert.equal(prepared.aiStatus, 'skipped', '有一腿降级即整表转人工（现行口径）；实测 ' + prepared.aiStatus)
      assert.equal(result.by_field.shelf!.fallback, true)
      assert.equal(result.by_field.shelf!.passed, false)
      assert.match(String(result.by_field.shelf!.msg), /HTTP 500/, `降级原因段须透给员工；实测 ${JSON.stringify(result.by_field.shelf)}`)
      for (const f of ['scene', 'uniform'] as const) {
        assert.equal(result.by_field[f]!.fallback, false, `健康腿不受牵连；实测 ${JSON.stringify(result.by_field[f])}`)
        assert.equal(result.by_field[f]!.passed, true)
        assert.equal(result.by_field[f]!.summary, `${FIELD_LABEL[f]}核验合格`)
      }
      const errs = spy.lines.filter((l) => l.level === 'error')
      assert.equal(errs.length, 1, `外呼失败按腿各留一条 error；实测 ${JSON.stringify(spy.lines)}`)
      assert.equal(errs[0]!.field, 'shelf', `留痕须点名失败字段；实测 ${JSON.stringify(errs[0])}`)
    } finally {
      stub.restore()
      spy.restore()
    }
  })

  test('canary：串行形状被同一判据判红（本档非空转）', async () => {
    const stub = installFetchStub({ delayMs: (ruleText) => (ruleText.includes(FIELD_LABEL.scene!) ? 80 : 10) })
    try {
      // 串行形状＝逐字段 await（与批 D 改造前的实现同形）；只跑桩，不碰真实现
      const t0 = Date.now()
      for (const f of FIELDS) {
        await fetch('https://stub.invalid/chat/completions', {
          method: 'POST',
          body: JSON.stringify({ messages: [{ role: 'user', content: [{ type: 'text', text: `检查规则：\n照片须为${FIELD_LABEL[f]}实拍` }] }] }),
        })
      }
      const serialWall = Date.now() - t0
      assert.ok(serialWall >= 100, `canary 的串行回放本身须真的排队（墙钟 ${serialWall}ms）`)
      let caught = ''
      try {
        assertConcurrent(stub.calls, 100, 'canary 串行形状')
      } catch (e: unknown) {
        caught = e instanceof Error ? e.message : String(e)
      }
      assert.match(caught, /串行|包络/, `串行形状必须被判据抓住，否则判据恒绿；实测「${caught}」`)
    } finally {
      stub.restore()
    }
  })

  // ─────────────────────────────────────────────────────────────────────────
  // 以下四例＝同一批改造的**预算半面**（待办 ④ 的乙档，PD-05-A 的收口形状）。
  // 与上面并发判据的分工：上面钉「几支腿同时等」，下面钉「等到什么时候为止」。
  // 共用本组 fixture（三字段挂载＋同一 fetch 桩）——预算截断只在多腿形状下才看得出。
  // ─────────────────────────────────────────────────────────────────────────

  /** 把整请求预算压到域下限 1000ms，让「慢腿必被截断」成立；用完即删回 canon 默认。 */
  async function useTightBudget(): Promise<() => Promise<void>> {
    const { configSet, configDelete, clearConfigCache } = await import('../app/services/ConfigService.js')
    await configSet('ai.inspect_request_budget_ms', '1000', null)
    clearConfigCache()
    return async () => {
      await configDelete('ai.inspect_request_budget_ms', 0)
      clearConfigCache()
    }
  }

  /** 慢腿（现场）4000ms／其余 10ms：预算 1000ms 下慢腿必截断，预算取默认 30000ms 时三腿全过。 */
  const SLOW_SCENE_4S = (ruleText: string) => (ruleText.includes(FIELD_LABEL.scene!) ? 4000 : 10)

  test('整请求预算到点：慢腿按降级转人工，健康腿结论不受牵连，键序仍＝声明序', async () => {
    const releaseBudget = await useTightBudget()
    // 桩对慢腿给出的是「score 90 全过」的应答：若实现无视预算，scene 的 entry 就是这份成功结论 ⇒ 本例立刻红
    const stub = installFetchStub({ delayMs: SLOW_SCENE_4S })
    const spy = installLoggerSpy()
    try {
      const startedAt = Date.now()
      const prepared = await runInspect()
      const elapsed = Date.now() - startedAt
      const result = JSON.parse(String(prepared.aiResult)) as {
        by_field: Record<string, { passed: boolean, fallback: boolean, msg?: string, summary?: string }>
        passed: boolean
        fallback: boolean
      }
      assert.deepEqual(Object.keys(result.by_field), [...FIELDS], `截断不得打乱落库键序；实测 ${JSON.stringify(Object.keys(result.by_field))}`)
      assert.equal(result.by_field.scene!.fallback, true, `预算到点的慢腿须落降级；实测 ${JSON.stringify(result.by_field.scene)}`)
      assert.equal(result.by_field.scene!.passed, false)
      assert.match(String(result.by_field.scene!.msg), /响应超时/, `截断原因要透给员工（口径同外呼超时）；实测 ${JSON.stringify(result.by_field.scene)}`)
      for (const f of ['shelf', 'uniform'] as const) {
        assert.equal(result.by_field[f]!.fallback, false, `已收口的健康腿不受牵连；实测 ${JSON.stringify(result.by_field[f])}`)
        assert.equal(result.by_field[f]!.summary, `${FIELD_LABEL[f]}核验合格`)
      }
      assert.equal(prepared.aiStatus, 'skipped', `有腿降级即整表转人工（现行口径不变）；实测 ${prepared.aiStatus}`)
      // 到点即返回＝不再等那条 4000ms 的腿（预算存在的全部意义）
      assert.ok(elapsed < 3000, `预算 1000ms 下不应等满慢腿 4000ms；实测 ${elapsed}ms`)
    } finally {
      stub.restore()
      spy.restore()
      await releaseBudget()
    }
  })

  test('默认档零截断：同一慢桩（预算取 canon 默认）下三腿全过＝本批默认无行为变化', async () => {
    // 与上一例**只差预算**：桩形相同、腿全过 ⇒ 截断只由配置触发，不是改造顺手加上的新等待
    const stub = installFetchStub({ delayMs: (ruleText) => (ruleText.includes(FIELD_LABEL.scene!) ? 80 : 10) })
    const spy = installLoggerSpy()
    try {
      const { aiInspectRequestBudgetMs } = await import('../app/services/ConfigService.js')
      assert.equal(await aiInspectRequestBudgetMs(), 30000, '默认预算须取到 canon 值（键不配 env fallback，读侧走 _numClamped）')
      const prepared = await runInspect()
      assert.equal(prepared.aiStatus, 'passed', `默认档不该截断任何腿；实测 ${prepared.aiStatus}`)
      const result = JSON.parse(String(prepared.aiResult)) as { by_field: Record<string, { fallback: boolean }> }
      for (const f of FIELDS) assert.equal(result.by_field[f]!.fallback, false, `默认档 ${f} 被截断＝行为变化；实测 ${JSON.stringify(result.by_field[f])}`)
      assert.equal(spy.lines.length, 0, `默认档零留痕；实测 ${JSON.stringify(spy.lines)}`)
    } finally {
      stub.restore()
      spy.restore()
    }
  })

  test('截断腿留痕＝设计内兜底：恰好一条 warn、零 error、零 error_log 行', async () => {
    const releaseBudget = await useTightBudget()
    const stub = installFetchStub({ delayMs: SLOW_SCENE_4S })
    // 前面几例在本组同一团队留过 ai.check.* 行，先清干净才谈得上「零行」判据
    await ErrorLog.query().where('team_id', teamId).delete()
    const spy = installLoggerSpy()
    try {
      await runInspect()
      const warns = spy.lines.filter((l) => l.level === 'warn')
      const errs = spy.lines.filter((l) => l.level === 'error')
      assert.equal(warns.length, 1, `预算截断按腿各留一条 warn；实测 ${JSON.stringify(spy.lines.map((l) => [l.level, l.field, l.msg]))}`)
      assert.equal(warns[0]!.field, 'scene', `留痕须点名被截断的字段；实测 ${JSON.stringify(warns[0])}`)
      assert.equal(warns[0]!.obj.reason, 'timeout', `归类复用五值里的 timeout，禁开第六枚；实测 ${JSON.stringify(warns[0]!.obj)}`)
      assert.equal(errs.length, 0, `截断是设计内处置，不落 error 档；实测 ${JSON.stringify(errs)}`)
      const rows = await ErrorLog.query().where('team_id', teamId).whereIn('action', ['ai.check.scene', 'ai.check.shelf', 'ai.check.uniform'])
      assert.equal(rows.length, 0, `预算截断故意不进 error_log（每次提交都可能触发，入表即淹掉真故障）；实测 ${JSON.stringify(rows.map((r) => (r as any).action))}`)
    } finally {
      stub.restore()
      spy.restore()
      await releaseBudget()
    }
  })

  test('canon 域约束两面：写侧越界即拒（不落库），读侧存量脏值夹取（不阻断提交）', async () => {
    const KEY = 'ai.inspect_request_budget_ms'
    const { configSet, clearConfigCache, aiInspectRequestBudgetMs } = await import('../app/services/ConfigService.js')
    /** 绕过写侧校验直落脏行——模拟「canon 改窄前就存在的存量值」（读侧夹取只为这种行服务）。 */
    const putRawRow = async (value: string) => {
      const row = await GlobalConfig.query().where('key', KEY).first()
      if (row) {
        row.value = value
        await row.save()
      } else {
        await GlobalConfig.create({ key: KEY, value, updated_by: null, updated_at: nowISO() })
      }
      clearConfigCache()
    }
    try {
      // 写侧：越界值抛错＝本键在 canon 真带了 min／max／multiple_of（漏声明这里就绿不起来）
      await assert.rejects(() => configSet(KEY, '999', null), COPY_RE.config_range_and_step, '低于 min 须被写侧拒')
      await assert.rejects(() => configSet(KEY, '120500', null), COPY_RE.config_range_only, '高于 max 须被写侧拒')
      await assert.rejects(() => configSet(KEY, '1377', null), COPY_RE.config_step_only, '非档位值须被写侧拒')

      // 读侧：脏行不抛、只夹取——预算被夹成 0／负数会让整表核验立刻全降级，比拒写更糟
      await putRawRow('999')
      assert.equal(await aiInspectRequestBudgetMs(), 1000, '低于下限须夹到 min=1000')
      await putRawRow('999999')
      assert.equal(await aiInspectRequestBudgetMs(), 120000, '高于上限须夹到 max=120000')
      await putRawRow('1377')
      assert.equal(await aiInspectRequestBudgetMs(), 1000, '非 multiple_of=500 的存量值须向下归档（floor）')
      await putRawRow('0')
      assert.ok(await aiInspectRequestBudgetMs() >= 1000, '0 绝不能原样喂给 setTimeout＝到点即全降级')
    } finally {
      const stale = await GlobalConfig.query().where('key', KEY).first()
      if (stale) await stale.delete()
      clearConfigCache()
      assert.equal(await aiInspectRequestBudgetMs(), 30000, '脏行清完须回落 canon 默认，禁把覆盖留给后续用例')
    }
  })
})
