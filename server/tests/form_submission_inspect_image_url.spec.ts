// server/tests/form_submission_inspect_image_url.spec.ts
// 待办 docs/system/待办.md L89 —— 外部识别服务的图片入参形态归一（AI 出口单点）
//
// 事实面：表单 content 的 image 字段落库即站内相对路径 `/uploads/…`（端上形态自证见
//   `miniprogram/utils/upload.ts` 上传回写相对路径；服务侧校验单源＝FormSchemaValidator 的
//   inspect 的 aiCheck 支路把它交给 inspectImages → qwenVl → DashScope（外部服务）。
//   外部服务只认两种形态：公网可访问的绝对 URL、或 `data:image/{jpeg|png|webp};base64,` Data URL；
//   站内相对路径两者都不是 ⇒ 必被拒 → inspectImages catch → fallback:true → ai_status='skipped'，
//   界面只见「请人工核验」（静默降级，核验面形同虚设）。
// 本规格锁定的红线：「喂给识别服务的必须是绝对 URL 或 Data URL」——
//   不写死域名（base 来源不属本层，写死字面量违反铁律 3.1）；service 层不吃 HttpContext，
//   故形态归一在 AI 出口完成：能读到字节的站内图 → Data URL，读不到/不支持/超预算 → 维持降级人工语义。
// 取证姿势（同 attach_ai_outside_transaction.spec.ts）：globalThis.fetch 桩拦 /chat/completions，
//   记录实际下发的 image_url；对**既非绝对 URL 又非 Data URL** 的回包模拟真实外部服务行为 = 400
//   （复刻降级链路，禁让桩「宽容接受」相对路径 → 缺陷形态下照样假绿）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { BASE_URL } from './bootstrap.js'
import { COPY_RE, COPY_TEXT } from './fixtures/error-copy.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const FormSchemas = (await import('../app/models/FormSchemas.js')).default
const FormSchemaVersions = (await import('../app/models/FormSchemaVersions.js')).default
const FormMounts = (await import('../app/models/FormMounts.js')).default
const FormSubmissions = (await import('../app/models/FormSubmissions.js')).default
const { saveUploadBuffer, uploadDir } = await import('../app/services/upload.js')

const nowISO = () => new Date().toISOString()

/**
 * 真图字节：1×1 baseline JPEG（JFIF，`file` / macOS ImageIO 均可解码），非随机噪声——
 * 断言链要判「MIME 与字节一致 + Data URL 可解码」，噪声字节会让形态判定失真。
 */
const JPEG_BYTES = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
  'base64',
)

/**
 * 挂载规则：text 备注（非必）+ image 现场照片（非必、开 aiCheck）。
 * image 设为非必填是刻意为之——「无图不炸」这条兼容红线需要 content 缺省该字段也能进 inspect，
 * 必填形态下 validateContent 会先 400，根本走不到核验调用点。
 */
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

// ── AI 出口桩：拦 chat/completions，记录 image_url；非绝对 URL 且非 Data URL → 400（真实外部服务反应）──
interface AiCall { imageUrl: string }
let calls: AiCall[] = []

const ABS_URL_RE = /^https?:\/\//i
const DATA_URL_RE = /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/

function extractImageUrl(body: any): string {
  const parts = body?.messages?.[0]?.content
  if (!Array.isArray(parts)) return ''
  const hit = parts.find((c: any) => c?.type === 'image_url')
  return String(hit?.image_url?.url ?? '')
}

function installAiStub(): () => void {
  const orig = globalThis.fetch
  calls = []
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input)
    if (!url.includes('/chat/completions')) {
      return orig(input as any, init)
    }
    let body: any = {}
    try { body = JSON.parse(String(init?.body || '{}')) } catch { /* 非 JSON 请求体：按不可解析形态同等对待 */ }
    const imageUrl = extractImageUrl(body)
    calls.push({ imageUrl })
    if (!ABS_URL_RE.test(imageUrl) && !DATA_URL_RE.test(imageUrl)) {
      // 复刻 DashScope 对不可解析地址的真实反应（400 InvalidParameter），驱动降级链路
      return new Response('{"error":{"message":"Invalid image URL: cannot fetch relative path"}}', { status: 400 })
    }
    return new Response(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ score: 90, passed: true, issues: [], summary: '现场合格' }) } }],
      }),
      { status: 200 },
    )
  }) as any
  return () => { globalThis.fetch = orig }
}

/** Data URL → 图片字节（MIME 前缀 + base64 载荷两段都要过判定）。 */
function dataUrlBytes(dataUrl: string): Buffer {
  assert.match(dataUrl, DATA_URL_RE, `必须是 jpeg/png/webp 的 Data URL；实测「${dataUrl.slice(0, 60)}…」`)
  return Buffer.from(dataUrl.replace(/^data:image\/[a-z]+;base64,/, ''), 'base64')
}

test.group('inspect 出口形态：站内相对图 → Data URL（待办 L89）', (group) => {
  let ownerId = 0
  let teamId = 0
  let restoreFetch = () => {}
  const mountIds: number[] = []
  const schemaIds: number[] = []
  /** 真实落盘的图（相对 key），供正例引用。 */
  let realRel = ''
  /** 磁盘上不存在的相对 key。 */
  const MISSING_REL = 'photos/l89-spec-missing.jpg'
  /** 字节存在但扩展名不在支持集的相对 key。 */
  const BAD_EXT_REL = 'photos/l89-spec-note.heic'

  async function putRaw(rel: string, bytes: Buffer): Promise<void> {
    const abs = join(uploadDir(), rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, bytes)
  }

  group.setup(async () => {
    // inspectImages 无 key 即本地降级（不发请求）→ 桩永不触发、用例假绿（同族坑见 attach_ai 规格注释）
    process.env.QWEN_API_KEY = process.env.QWEN_API_KEY || 'spec-fsi-inspect-key'
    restoreFetch = installAiStub()
    //  fixture 现场造：走 saveUploadBuffer（与读取侧同一后端/同一根目录），拿到真实相对 key
    realRel = await saveUploadBuffer(JPEG_BYTES, 'photos', '.jpg')
    await putRaw(BAD_EXT_REL, JPEG_BYTES)
    const tag = `${process.pid}-${Date.now()}`
    ownerId = (await login(`fsi-owner-${tag}`, 'L89探针老板')).data.user_id
    const st = await Teams.create({
      name: `L89核验URL探针店-${tag}`, address: '测试路89号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = st.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
    // 店级挂载（team 层级高于 global，不污染其它用例店的全局挂载）
    const now = nowISO()
    const schema = await FormSchemas.create({
      name: `L89-AI核验-${tag}`, description: null, form_rules: AI_RULES,
      status: 'published', current_version: 1,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    schemaIds.push(schema.id)
    await FormSchemaVersions.create({
      schema_id: schema.id, version: 1, name: schema.name, form_rules: AI_RULES,
      created_by: ownerId, created_at: now,
    })
    const mount = await FormMounts.create({
      slot: 'task_complete', ref_type: 'store', ref_id: teamId, ordinal: 0, // 〔2026-10-22 平台化〕原 aftersale_create→defect_create 两槽先后随域删除，挂载面改借现役 task_complete（店级层仍最高）
      schema_id: schema.id, version: 1, enabled: true,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    mountIds.push(mount.id)
  })

  group.teardown(async () => {
    restoreFetch()
    await FormSubmissions.query().where('team_id', teamId).delete()
    for (const id of mountIds) await FormMounts.query().where('id', id).delete()
    for (const id of schemaIds) {
      await FormSchemaVersions.query().where('schema_id', id).delete()
      await FormSchemas.query().where('id', id).delete()
    }
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
    for (const rel of [realRel, BAD_EXT_REL]) {
      const abs = join(uploadDir(), rel)
      if (existsSync(abs)) rmSync(abs)
    }
  })

  async function runInspect(content: Record<string, unknown>) {
    const { inspect } = await import('../app/services/FormSubmissionService.js')
    return await inspect({
      teamId, slot: 'task_complete', refType: 'task_instance', content, submittedBy: ownerId, // 〔2026-10-22 平台化〕原 aftersale_* / defect_* 两族槽位随域删除
    })
  }

  test('正例：/uploads/… 相对路径 → 出口必须是 jpeg Data URL，核验落 passed', async () => {
    calls = []
    const prep = await runInspect({ note: '杯口破损', scene: [`/uploads/${realRel}`] })

    assert.equal(calls.length, 1, `AI 核验必须真的发出请求（桩未被触发=用例无效，别把「没调 AI」当「调对了」）`)
    const sent = calls[0]!.imageUrl
    assert.ok(sent.startsWith('data:image/jpeg;base64,'), `扩展名 .jpg 须映射为 image/jpeg；实测「${sent.slice(0, 60)}…」`)
    assert.equal(dataUrlBytes(sent).toString('base64'), JPEG_BYTES.toString('base64'), 'Data URL 载荷须是原图字节（不重编码、不截断）')
    assert.equal(prep.aiStatus, 'passed', `可读图不得再静默降级人工；实测 ${JSON.stringify(prep.aiResult)}`)
    assert.equal(JSON.parse(String(prep.aiResult)).by_field.scene.fallback, false)
  })

  test('多图取首图：首图可读即 Data URL，逐字段口径一致', async () => {
    calls = []
    const prep = await runInspect({ scene: [`/uploads/${realRel}`, `/uploads/${MISSING_REL}`] })
    assert.equal(calls.length, 1, 'image 字段核验只喂首图（现行口径），但形态红线同样适用')
    assert.ok(calls[0]!.imageUrl.startsWith('data:image/jpeg;base64,'), `实测「${calls[0]!.imageUrl.slice(0, 60)}…」`)
    assert.equal(prep.aiStatus, 'passed', '首图可读即合格，不得因第二张未读取而升级成降级')
  })

  test('负例①：图不存在 → 维持降级人工语义，不发请求、不抛异常', async () => {
    calls = []
    const prep = await runInspect({ scene: [`/uploads/${MISSING_REL}`] })
    assert.equal(calls.length, 0, '读不到字节即在出口前收口，不该把不可解析形态发给外部服务')
    assert.equal(prep.aiStatus, 'skipped', `不可读图仍按「AI 失败即转人工」处理；实测 ${JSON.stringify(prep.aiResult)}`)
    const result = JSON.parse(String(prep.aiResult))
    assert.equal(result.fallback, true)
    assert.equal(result.by_field.scene.passed, false)
  })

  test('负例②：字节存在但扩展名不在支持集 → 同样降级人工，不猜 MIME', async () => {
    calls = []
    const prep = await runInspect({ scene: [`/uploads/${BAD_EXT_REL}`] })
    assert.equal(calls.length, 0, '支持集外的扩展名不得拼 Data URL 出站')
    assert.equal(prep.aiStatus, 'skipped', `实测 ${JSON.stringify(prep.aiResult)}`)
  })

  test('兼容红线：无图片字段不得炸、不得发 AI 请求（空值语义保持）', async () => {
    calls = []
    const prep = await runInspect({ note: '仅文字备注' })
    assert.equal(calls.length, 0, '无图不应向识别服务发任何请求（现行「无图片」口径不变）')
    assert.equal(prep.aiStatus, 'passed', '无图 = 不拦截（现行语义），不得被出口归一改炸成异常')
    const byField = JSON.parse(String(prep.aiResult)).by_field
    assert.equal(byField.scene.summary, COPY_TEXT.inspect_no_image_summary)
  })
})

test.group('AI 出口归一形态：绝对 URL 透传 / 超预算收口', (group) => {
  let restoreFetch = () => {}
  const OVER_LIMIT_REL = 'photos/l89-spec-oversize.jpg'

  group.each.setup(async () => {
    // inspectImages 无 key 即本地降级（不发请求）→ 桩永不触发、用例假绿
    process.env.QWEN_API_KEY = process.env.QWEN_API_KEY || 'spec-fsi-inspect-key'
    restoreFetch = installAiStub()
    calls = []
  })
  group.each.teardown(() => restoreFetch())

  test('兼容：已是 https 外链 → 原样透传（绝不拉回本地盘）', async () => {
    const outer = 'https://cdn.example.com/l89/outer.jpg'
    const { inspectImages } = await import('../app/services/ai-shared.js')
    const r = await inspectImages(outer, '照片须为团队现场', 0.5)
    assert.equal(calls.length, 1)
    assert.equal(calls[0]!.imageUrl, outer, '外链须逐字透传；改读本地盘会让公网图凭空变不可读')
    assert.equal(r.ok, true)
    assert.equal(r.fallback, false)
  })

  test('超预算：Base64 编码后体积越线 → 出口收口降级人工，不发请求', async () => {
    // 真 JPEG 字节 + EOI 之后填充（解码器忽略尾随数据），使「编码后」体积越过 10MB 预算
    const abs = join(uploadDir(), OVER_LIMIT_REL)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, Buffer.concat([JPEG_BYTES, Buffer.alloc(11 * 1024 * 1024, 0)]))
    try {
      const { inspectImages } = await import('../app/services/ai-shared.js')
      const r = await inspectImages(`/uploads/${OVER_LIMIT_REL}`, '照片须为团队现场', 0.5)
      assert.equal(calls.length, 0, `超预算须在出口收口；实测下发 ${JSON.stringify(calls.map((c) => c.imageUrl.slice(0, 40)))}`)
      assert.equal(r.ok, false)
      assert.equal(r.fallback, true)
      assert.match(String(r.msg), COPY_RE.ai_fallback_to_human_tail, `降级文案须落在现行「转人工」口径；实测「${r.msg}」`)
      assert.equal(r.reason, 'image_unreadable', '出口收口的退路须分类为不可读，禁与外呼失败混成一枚')
    } finally {
      if (existsSync(abs)) rmSync(abs)
    }
  })
})

/**
 * 退路分类单源（待办 P2「表单 image AI 核验」b 项：catch 零留痕＝外呼失败与未配置不可区分）。
 * 本组只锁 `inspectImages` 的 `reason`/`detail` 出口形状；落日志那一步在
 * FormSubmissionService（其日志行消费这两个键）。
 */
test.group('AI 核验退路分类：reason 单源', (group) => {
  const OUTER = 'https://cdn.example.com/l89-reason/outer.jpg'
  let restoreFetch = () => {}
  let restoreKey = ''

  /** 换成受控桩：按传入的 Response / 抛错工厂决定外呼反应。 */
  function stub(handler: () => Promise<Response>) {
    const orig = globalThis.fetch
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === 'string' ? input : String(input?.url ?? input)
      if (!url.includes('/chat/completions')) return orig(input as any)
      return handler()
    }) as any
    restoreFetch = () => { globalThis.fetch = orig }
  }

  group.each.setup(() => {
    // 无 key 时 inspectImages 在出口前就返回未配置，桩永不触发 → 用例假绿（同族坑见本档头注）
    process.env.QWEN_API_KEY = process.env.QWEN_API_KEY || 'spec-fsi-reason-key'
    restoreKey = process.env.QWEN_API_KEY
  })
  group.each.teardown(() => {
    restoreFetch()
    process.env.QWEN_API_KEY = restoreKey
  })

  async function inspect() {
    const { inspectImages } = await import('../app/services/ai-shared.js')
    return inspectImages(OUTER, '照片须为团队现场', 0.5)
  }

  test('HTTP 非 2xx → call_failed，且 detail 带上游状态码（日志侧据此分得开外呼失败与未配置）', async () => {
    stub(async () => new Response('{"error":{"message":"Throttling.RateQuota"}}', { status: 429 }))
    const r = await inspect()
    assert.equal(r.fallback, true)
    assert.equal(r.reason, 'call_failed', `实测「${r.reason}」/ detail「${r.detail}」`)
    assert.match(String(r.detail), /HTTP 429/, `detail 须含上游状态码；实测「${r.detail}」`)
    assert.match(String(r.msg), COPY_RE.ai_fallback_to_human_tail, '端上文案仍走现行「转人工」口径，不因内部错因改变')
  })

  test('外呼被掐表（AbortError）→ timeout，与一般外呼失败分列', async () => {
    stub(async () => {
      const err = new Error('This operation was aborted')
      err.name = 'AbortError'
      throw err
    })
    const r = await inspect()
    assert.equal(r.fallback, true)
    assert.equal(r.reason, 'timeout', `30s 掐表须单独成类；实测「${r.reason}」/ detail「${r.detail}」`)
  })

  test('网络层直接抛错 → call_failed（不得静默归进 timeout）', async () => {
    stub(async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:443') })
    const r = await inspect()
    assert.equal(r.reason, 'call_failed', `实测「${r.reason}」/ detail「${r.detail}」`)
    assert.match(String(r.detail), /ECONNREFUSED/)
  })

  test('200 但内容非判定 JSON → parse_failed', async () => {
    stub(async () => new Response(JSON.stringify({ choices: [{ message: { content: '这张照片看起来不错' } }] }), { status: 200 }))
    const r = await inspect()
    assert.equal(r.fallback, true)
    assert.equal(r.reason, 'parse_failed', `实测「${r.reason}」`)
  })

  test('合格路径不带内部错因：reason/detail 皆缺省（detail 仅服务端留痕，禁随载荷出网）', async () => {
    stub(async () => new Response(
      JSON.stringify({ choices: [{ message: { content: JSON.stringify({ score: 90, passed: true, issues: [], summary: '现场合格' }) } }] }),
      { status: 200 },
    ))
    const r = await inspect()
    assert.equal(r.ok, true)
    assert.equal(r.fallback, false)
    assert.equal(r.reason, undefined)
    assert.equal(r.detail, undefined)
  })
})
