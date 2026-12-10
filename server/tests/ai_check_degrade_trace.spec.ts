// server/tests/ai_check_degrade_trace.spec.ts
// 待办 docs/system/待办.md「表单 image 字段 AI 核验同步 await 阻塞提交」服务端两面 a/b（老板「处理」）
//
// 【缺陷 a】外呼超时是字面量：同文件凭据四项（QWEN_API_KEY／HOST／VL_MODEL／TURBO_MODEL）已收
//   ConfigService（DB → env → canon，后台可覆盖），唯独超时不能调 ⇒ 员工侧最坏等待只能改代码发版。
//   现口径：单源＝canon `ai.qwen_timeout_ms`，**刻意不配 env fallback**（读侧走 _numClamped 而非
//   _configOrEnv，登记进 CONFIG_KEY_TO_ENV 会让后台谎报 source='env'、运行时从不读它）。
// 【缺陷 b】inspectImages 的 catch 吞掉真因后只把「请人工核验」写进 by_field，服务端零留痕
//   ⇒ 外呼失败（HTTP 4xx/5xx/超时）与「未配置」「图片不可读」在日志与 error_log 里不可区分。
//   现口径：外呼失败＝logger.error + error_log 行（含真因与归属）；未配置／图片不可读／结果不可解析
//   ＝logger.warn、**不入库**（否则每次提交都写一行，把表淹没——同 error-log-record「只记意外错误」纪律）。
// 【红线】把超时改回字面量 → ①②③ 变红；去掉入库或改回吞异常 → ④⑥ 变红；
//   行形状若漂出第二份词表 → ⑦ 与 tests/test_error_log_kind_alignment.py 双双变红。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import { COPY_RE } from './fixtures/error-copy.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const FormSchemas = (await import('../app/models/FormSchemas.js')).default
const FormSchemaVersions = (await import('../app/models/FormSchemaVersions.js')).default
const FormMounts = (await import('../app/models/FormMounts.js')).default
const FormSubmissions = (await import('../app/models/FormSubmissions.js')).default
const GlobalConfig = (await import('../app/models/GlobalConfig.js')).default
const { default: ErrorLog } = await import('../app/models/ErrorLog.js')
const { saveUploadBuffer } = await import('../app/services/upload.js')
const { aiQwenTimeoutMs, configSet, clearConfigCache } = await import('../app/services/ConfigService.js')
const { serverExceptionRow, serverErrorLogRow } = await import('../app/services/lib/error-log-record.js')
const { inspectImages } = await import('../app/services/ai-shared.js')
const { default: logger } = await import('@adonisjs/core/services/logger')

const nowISO = () => new Date().toISOString()
const TIMEOUT_KEY = 'ai.qwen_timeout_ms'
const QWEN_KEY_ID = 'ai.qwen_api_key'
const QWEN_ENV = 'QWEN_API_KEY' // 环境变量名与 canon 键名不同：_configOrEnv 先查 DB 键、再查本 env

/** 1×1 baseline JPEG：核验出口读得到字节才会真发请求（假路径在出口收口＝探针永不触发＝用例假绿）。 */
const JPEG_BYTES = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
  'base64',
)

/** 最小 ctx 桩：只为与 ctx 版行形状对账（本档不跑 HTTP 入口）。 */
const stubCtx = () =>
  ({
    request: { body: () => ({}), method: () => 'POST', url: () => '/api' },
    state: {},
    auth_user: null,
  }) as any

async function login(code: string, nickname = '') {
  const r = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname }),
  })
  return (await r.json()) as { data: { user_id: number } }
}

/** 入库是 fire-and-forget ⇒ 只能按条件等（禁定长 sleep）。 */
async function waitForRow(action: string, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    const row = await ErrorLog.query().where('action', action).first()
    if (row) return row
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error(`error_log 未在 ${timeoutMs}ms 内出现 action=${JSON.stringify(action)} 的行`)
}

interface AiStubMode {
  /** 永不返回（等 AbortController 掐）——验超时上限真被外呼腿读走 */
  hang?: boolean
  /** 外部服务拒绝形态 */
  status?: number
}
let aiCalls: string[] = []

function installAiStub(mode: AiStubMode): () => void {
  const orig = globalThis.fetch
  aiCalls = []
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input)
    if (!url.includes('/chat/completions')) return orig(input as any, init)
    let body: any = {}
    try {
      body = JSON.parse(String(init?.body || '{}'))
    } catch {
      /* 非 JSON 请求体：不计入 calls */
    }
    const parts = body?.messages?.[0]?.content
    const hit = Array.isArray(parts) ? parts.find((c: any) => c?.type === 'image_url') : null
    aiCalls.push(String(hit?.image_url?.url ?? ''))
    if (mode.hang) {
      // 真 fetch 在 signal 触发时以 AbortError 拒绝，桩必须复刻这一形态，否则超时永远等不到
      return new Promise((_resolve, reject) => {
        const signal = init?.signal as AbortSignal | undefined
        signal?.addEventListener('abort', () => {
          reject(Object.assign(new Error('This operation was aborted'), { name: 'AbortError' }))
        })
      })
    }
    if (mode.status && mode.status >= 400) {
      return new Response('{"error":{"message":"InvalidParameter"}}', { status: mode.status })
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ score: 90, passed: true, issues: [], summary: '现场合格' }) } }],
      }),
      { status: 200 },
    )
  }) as any
  return () => {
    globalThis.fetch = orig
  }
}

/** 临时把某配置键置为给定值（null＝删行回落 canon），跑完必还原。 */
async function withConfig<T>(key: string, value: string | null, run: () => Promise<T>): Promise<T> {
  const prior = await GlobalConfig.query().where('key', key).first()
  const priorValue = prior?.value ?? null
  try {
    if (value === null) {
      if (prior) await prior.delete()
      clearConfigCache()
    } else {
      await configSet(key, value, null)
    }
    return await run()
  } finally {
    if (priorValue === null) await GlobalConfig.query().where('key', key).delete()
    else await GlobalConfig.query().where('key', key).update({ value: priorValue })
    clearConfigCache()
  }
}

// ───────────────────────────── 面 a：超时上限单源 ─────────────────────────────
test.group('AI 外呼超时上限 · canon 单源（缺陷 a）', (group) => {
  let restoreFetch = () => {}
  let sceneRel = ''

  group.setup(async () => {
    process.env[QWEN_ENV] = process.env[QWEN_ENV] || 'spec-ai-trace-key'
    sceneRel = await saveUploadBuffer(JPEG_BYTES, 'photos', '.jpg')
  })
  group.each.setup(() => {
    restoreFetch = installAiStub({})
  })
  group.each.teardown(() => restoreFetch())

  test('① canon 默认即收编前的 30000；后台覆盖生效；越界／非法步长在写入侧即拒', async () => {
    await withConfig(TIMEOUT_KEY, null, async () => {
      assert.equal(
        await aiQwenTimeoutMs(),
        30000,
        '缺省值须等于收编前的字面量 30000（改默认＝改员工最坏等待，须重新报批）',
      )
    })
    await withConfig(TIMEOUT_KEY, '2000', async () => {
      assert.equal(await aiQwenTimeoutMs(), 2000)
    })
    // 范围/步长字面量只存在于 canon：下面三条（低于 min／高于 max／非 500 的整数倍）必须被拒
    for (const bad of ['500', '150000', '2300']) {
      let thrown = ''
      try {
        await configSet(TIMEOUT_KEY, bad, null)
      } catch (e: unknown) {
        thrown = e instanceof Error ? e.message : String(e)
      }
      assert.match(thrown, /ai\.qwen_timeout_ms/, `值 ${bad} 应被 canon 约束挡回，实测「${thrown}」`)
    }
  })

  test('② 本键刻意无 env fallback：设 QWEN_TIMEOUT_MS 也不改运行时取值', async () => {
    const saved = process.env.QWEN_TIMEOUT_MS
    process.env.QWEN_TIMEOUT_MS = '7000'
    try {
      await withConfig(TIMEOUT_KEY, null, async () => {
        assert.equal(
          await aiQwenTimeoutMs(),
          30000,
          '超时键读侧是 _numClamped（DB → canon）；登记 env 只会让后台谎报 source=env',
        )
      })
    } finally {
      if (saved === undefined) delete process.env.QWEN_TIMEOUT_MS
      else process.env.QWEN_TIMEOUT_MS = saved
    }
  })

  test('③ 超时上限真被外呼腿读走：到点即掐、留痕里是「超时」而非连接错误', async () => {
    const field = `hang${Date.now()}`
    const action = `ai.check.${field}`
    // 换成永不返回的桩：只有配置值真传给了 AbortController，本调用才会收口（否则 200 秒回＝假绿）
    restoreFetch()
    restoreFetch = installAiStub({ hang: true })
    try {
      await withConfig(TIMEOUT_KEY, '1500', async () => {
        const started = Date.now()
        const r = await inspectImages(`/uploads/${sceneRel}`, '照片须为团队现场', 0.5, { field })
        const elapsed = Date.now() - started
        assert.ok(elapsed >= 1000 && elapsed < 6000, `耗时 ${elapsed}ms ⇒ 超时上限没被读走（仍按字面量等）`)
        assert.equal(r.fallback, true)
        // 文案随本批裁定演进（「原因透给员工」）：口径仍是「转人工」，但带短原因段
        assert.match(String(r.msg), COPY_RE.ai_fallback_to_human_tail, `超时对外仍是现行「转人工」语义；实测「${r.msg}」`)
        assert.match(String(r.msg), /响应超时/, `原因段须能区分超时与外呼被拒；实测「${r.msg}」`)
      })
      const row = await waitForRow(action)
      assert.match(String(row.message), /^AI 外呼超时 >1500ms$/, `真因须点名超时与生效值，实测「${row.message}」`)
    } finally {
      await ErrorLog.query().where('action', action).delete()
    }
  })
})

// ───────────────────────── 面 b：降级留痕与归属 ─────────────────────────
test.group('AI 核验降级服务端留痕 · 外呼失败可区分（缺陷 b）', (group) => {
  let ownerId = 0
  let teamId = 0
  let restoreFetch = () => {}
  let sceneRel = ''
  const mountIds: number[] = []
  const schemaIds: number[] = []
  /** 本档写过的 error_log 归属动作名，teardown 逐件清（禁留脏行给并行门禁）。 */
  const actions = new Set<string>(['ai.check.scene'])

  async function runInspect(content: Record<string, unknown>) {
    const { inspect } = await import('../app/services/FormSubmissionService.js')
    return await inspect({
      teamId, slot: 'task_complete', refType: 'task_instance', content, submittedBy: ownerId,
    })
  }

  group.setup(async () => {
    process.env[QWEN_ENV] = process.env[QWEN_ENV] || 'spec-ai-trace-key'
    sceneRel = await saveUploadBuffer(JPEG_BYTES, 'photos', '.jpg')
    const tag = `${process.pid}-${Date.now()}`
    ownerId = (await login(`ait-${tag}`, 'AI留痕探针老板')).data.user_id
    const st = await Teams.create({
      name: `AI留痕探针店-${tag}`, address: '测试路11号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = st.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
    const now = nowISO()
    const rules = JSON.stringify([
      {
        field: 'scene', title: '现场照片', type: 'image', required: false, maxCount: 3,
        aiCheck: { enabled: true, ruleText: '照片须为团队现场', threshold: 0.5 },
      },
    ])
    const schema = await FormSchemas.create({
      name: `AI留痕核验-${tag}`, description: null, form_rules: rules,
      status: 'published', current_version: 1,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    schemaIds.push(schema.id)
    await FormSchemaVersions.create({
      schema_id: schema.id, version: 1, name: schema.name, form_rules: rules,
      created_by: ownerId, created_at: now,
    })
    const mount = await FormMounts.create({
      slot: 'task_complete', ref_type: 'store', ref_id: teamId, ordinal: 0,
      schema_id: schema.id, version: 1, enabled: true,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    mountIds.push(mount.id)
  })

  group.each.setup(() => {
    restoreFetch = installAiStub({})
  })
  group.each.teardown(() => restoreFetch())

  group.teardown(async () => {
    await ErrorLog.query().whereIn('action', [...actions]).delete()
    await FormSubmissions.query().where('team_id', teamId).delete()
    for (const id of mountIds) await FormMounts.query().where('id', id).delete()
    for (const id of schemaIds) {
      await FormSchemaVersions.query().where('schema_id', id).delete()
      await FormSchemas.query().where('id', id).delete()
    }
    await Members.query().where('team_id', teamId).delete()
// error_log 留痕走 fire-and-forget 落库（recordServerException 不 await），4 片合跑高负载下
    // 那笔 INSERT 可能晚于上面那次清理 ⇒ 删店被 error_log_team_id_foreign 挡（Japa「全过却 rc=1」竞态）。删店前再清一次。
    await ErrorLog.query().whereIn('action', [...actions]).delete()
    await Teams.query().where('id', teamId).delete()
  })

  test('④ 外呼被服务商拒（HTTP 400）→ 行含真因与归属，后台按读侧词表筛得回', async () => {
    restoreFetch()
    restoreFetch = installAiStub({ status: 400 })
    const action = 'ai.check.scene'
    await ErrorLog.query().where('action', action).delete()

    const prep = await runInspect({ scene: [`/uploads/${sceneRel}`] })
    assert.equal(aiCalls.length, 1, '核验必须真的出站（否则本例判的是没跑起来的东西）')
    assert.equal(prep.aiStatus, 'skipped', '补留痕不得改变现行「降级人工」语义')

    const row = await waitForRow(action)
    assert.equal(row.source, 'server')
    assert.equal(row.kind, 'exception')
    assert.equal(row.team_id, teamId, '归属缺 team 即后台按店筛不到')
    assert.equal(row.user_id, ownerId)
    assert.match(String(row.message), COPY_RE.ai_http_failed_400, `真因须带状态码，实测「${row.message}」`)
    const found = await ErrorLog.query().where('source', 'server').where('kind', 'exception')
      .where('action', action).first()
    assert.ok(found, '表里有行而后台按词表筛不到＝OD-01 症状② 复发')
  })

  test('⑤「未配置」不入库（每次提交都写一行会把表淹没）', async () => {
    const savedKey = process.env[QWEN_ENV]
    const priorRow = await GlobalConfig.query().where('key', QWEN_KEY_ID).first()
    const priorValue = priorRow?.value ?? null
    const action = 'ai.check.never'
    actions.add(action)
    try {
      if (priorRow) await priorRow.delete()
      delete process.env[QWEN_ENV]
      clearConfigCache()
      const r = await inspectImages(`/uploads/${sceneRel}`, '照片须为团队现场', 0.5, { field: 'never' })
      assert.equal(r.msg, 'AI 服务未配置，请人工核验')
      assert.equal(r.fallback, true)
      assert.equal(aiCalls.length, 0)
      // 与 ④ 的区分判据：未配置既不出站也不入库
      await new Promise((res) => setTimeout(res, 300))
      assert.equal(await ErrorLog.query().where('action', action).first(), null,
        '「未配置」写进 error_log ⇒ 服务端异常表被配置问题淹没')
    } finally {
      if (savedKey !== undefined) process.env[QWEN_ENV] = savedKey
      if (priorValue !== null) await GlobalConfig.query().where('key', QWEN_KEY_ID).update({ value: priorValue })
      clearConfigCache()
    }
  })

  test('⑥ 图片不可读只 warn 不入库；外呼失败同时落 logger.error 与库', async () => {
    const errorLines: unknown[] = []
    const originalError = logger.error
    logger.error = ((...args: unknown[]) => {
      errorLines.push(args)
    }) as typeof logger.error
    try {
      const missing = await inspectImages('/uploads/ait-probe-missing.jpg', '规则', 0.5, { field: 'gone' })
      assert.equal(missing.msg, '图片不可读，AI 无法核验，请人工核验')
      assert.equal(aiCalls.length, 0, '读不到字节即在出口前收口，不该把不可解析形态发给外部服务')
      assert.equal(errorLines.length, 0, '本地形态问题不该冒名成服务端异常')
      assert.equal(await ErrorLog.query().where('action', 'ai.check.gone').first(), null)

      restoreFetch()
      restoreFetch = installAiStub({ status: 503 })
      const action = 'ai.check.scene'
      await ErrorLog.query().where('action', action).delete()
      await inspectImages(`/uploads/${sceneRel}`, '规则', 0.5, { field: 'scene' })
      assert.equal(errorLines.length, 1, '外呼失败无 logger.error ⇒ 进程日志仍空，只剩一行库记录')
      assert.match(JSON.stringify(errorLines[0]), COPY_RE.ai_http_failed_503)
      assert.match(JSON.stringify(errorLines[0]), /"field":"scene"/, '留痕须带字段名，否则多字段核验分不清哪条规则失败')
      await waitForRow(action)
    } finally {
      logger.error = originalError
    }
  })

  test('⑦ 行形状与 ctx 版同源：无 HTTP 上下文的支路不得漂出第二份词表', () => {
    const bare = serverExceptionRow({ action: 'ai.check.scene', error: new Error('probe-⑦') }) as Record<string, unknown>
    const viaCtx = serverErrorLogRow(stubCtx(), new Error('probe-⑦')) as Record<string, unknown>
    assert.deepEqual(Object.keys(bare).sort(), Object.keys(viaCtx).sort())
    assert.equal(bare.source, 'server')
    assert.equal(bare.kind, 'exception')
    assert.equal(bare.client_source, null)
    assert.equal(bare.page, null)
    assert.equal(bare.team_id, null, '归属字段可由调用方省略，但列必须在（缺列即写入报错）')
  })
})
