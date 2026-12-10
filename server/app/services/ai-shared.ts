// server/app/services/ai-shared.ts
// AI 调用共享工具：DashScope（阿里通义）兼容模式 HTTP 客户端
// 图片入参在本模块出口归一（toAiImageInput）：识别服务是外部服务，只认公网绝对 URL 与 Data URL
// 凭据来源（ConfigService，DB → env fallback → canon 默认）：
//   QWEN_API_KEY / QWEN_HOST / QWEN_VL_MODEL / QWEN_TURBO_MODEL 均可后台覆盖
//   超时上限 ai.qwen_timeout_ms 另无 env fallback（DB → canon），见 ConfigService.aiQwenTimeoutMs 注释

import { aiQwenApiKey, aiQwenHost, aiQwenVlModel, aiQwenTurboModel, aiQwenTimeoutMs } from './ConfigService.js'
import { readUpload, stripUploadsPrefix } from './upload.js'
import { recordServerException } from './lib/error-log-record.js'
import logger from '@adonisjs/core/services/logger'

/** 默认常量（向后兼容导出，实际内部函数会 ConfigService 动态读取）。 */
export const QWEN_VL_MODEL = 'qwen-vl-plus'
export const QWEN_TURBO_MODEL = 'qwen-turbo'

/** 动态读取 API Key（DB → env fallback）。 */
export async function getQwenApiKey(): Promise<string> {
  return aiQwenApiKey()
}
/** 动态读取 Host。 */
export async function getQwenHost(): Promise<string> {
  return aiQwenHost()
}
/** 动态读取 VL 模型名。 */
export async function getQwenVlModel(): Promise<string> {
  return aiQwenVlModel()
}
/** 动态读取 Turbo 模型名。 */
export async function getQwenTurboModel(): Promise<string> {
  return aiQwenTurboModel()
}

/**
 * 带超时 fetch。上限由调用方给出（单源＝canon `ai.qwen_timeout_ms`，后台可覆盖），
 * 此处不留第二份字面量默认值——铁律 2.6。
 */
async function fetchWithTimeout(url: string, init: RequestInit, timeoutMs: number): Promise<Response> {
  const ctrl = new AbortController()
  let timedOut = false
  const t = setTimeout(() => {
    timedOut = true
    ctrl.abort()
  }, timeoutMs)
  let resp: Response
  try {
    resp = await fetch(url, { ...init, signal: ctrl.signal })
  } catch (e: unknown) {
    // 超时单独成句：留痕里「超时」与「连接被拒/DNS 失败」是两类处置（前者该调 ai.qwen_timeout_ms 或做异步化）
    if (timedOut) {
      // name 钉成 TimeoutError＝让 classifyAiCallFailure（按 `${name} ${message}` 归类）判得出 timeout：
      // 中文句里不含 ASCII "timeout"，不钉名则真超时会被降级归成 call_failed，两条留痕口径就分叉了。
      const err = new Error(`AI 外呼超时 >${timeoutMs}ms`)
      err.name = 'TimeoutError'
      throw err
    }
    throw e
  } finally {
    clearTimeout(t)
  }
  return resp
}

/** 多模态 content 数组段（OpenAI 兼容格式子集，只声明本文件读取的字段）。 */
type ChatContentPart = { type?: string; text?: string }
/** chat/completions 应答的最小形态声明（第三方应答只声明本文件读取的字段）。 */
type ChatCompletionJson = {
  choices?: Array<{ message?: { content?: string | ChatContentPart[] } }>
  output?: {
    choices?: Array<{ message?: { content?: string | ChatContentPart[] } }>
    text?: string
  }
}

/**
 * 向 DashScope 兼容模式 /chat/completions 发请求。
 * @param body 符合 OpenAI chat.completions 格式的 body
 * @returns choices[0].message.content（纯文本）
 */
async function chatCompletions(body: Record<string, unknown>): Promise<string> {
  const apiKey = await getQwenApiKey()
  if (!apiKey) throw new Error('QWEN_API_KEY 未配置')

  const host = await getQwenHost()
  const url = `${host.replace(/\/+$/, '')}/chat/completions`
  const resp = await fetchWithTimeout(
    url,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(body),
    },
    await aiQwenTimeoutMs(),
  )

  const text = await resp.text()
  if (!resp.ok) {
    // 状态码与服务商错误码一并进消息：留痕（classifyAiCallFailure 取 `${name} ${message}`）与端上短码同源，
    // 缺错误码时账号闸（Arrearage）与限流（Throttling）在日志里长得一样
    const code = providerErrorCode(text)
    throw new Error(`AI 请求失败 HTTP ${resp.status}${code ? ` ${code}` : ''}: ${text.slice(0, 300)}`)
  }

  let data: ChatCompletionJson
  try {
    data = JSON.parse(text)
  } catch {
    throw new Error(`AI 响应解析失败: ${text.slice(0, 200)}`)
  }

  // 兼容模式 OpenAI 格式：choices[0].message.content
  const content = data?.choices?.[0]?.message?.content
  if (typeof content === 'string') return content
  // 多模态时 content 可能是数组（OpenAI 兼容格式），取 text 部分
  if (Array.isArray(content)) {
    return content.map((c) => (c && c.type === 'text' ? c.text : '')).join('')
  }
  // 兜底：兼容旧 DashScope 非兼容响应（output.choices[0].message.content）
  const legacy = data?.output?.choices?.[0]?.message?.content
  if (typeof legacy === 'string') return legacy
  if (typeof data?.output?.text === 'string') return data.output.text

  return ''
}

/**
 * qwen-turbo 文本生成。
 * @param prompt 用户提示词（单轮）
 * @param system 可选 system 指令
 */
export async function qwenTurbo(prompt: string, system?: string): Promise<string> {
  const model = await getQwenTurboModel()
  const messages: Array<{ role: string; content: string }> = []
  if (system) messages.push({ role: 'system', content: system })
  messages.push({ role: 'user', content: prompt })
  return chatCompletions({ model, messages })
}

/**
 * qwen-vl-plus 多模态视觉理解（兼容模式）。
 * @param imageUrl 图片输入：公网可访问的绝对 URL，或 `data:image/{jpeg|png|webp};base64,` Data URL
 *                  （DashScope 兼容模式两种形态都解析；站内相对路径两者都不是，须先经 toAiImageInput 归一）
 * @param prompt 文字提示词
 */
export async function qwenVl(imageUrl: string, prompt: string): Promise<string> {
  const model = await getQwenVlModel()
  const content = [
    { type: 'image_url', image_url: { url: imageUrl } },
    { type: 'text', text: prompt },
  ]
  return chatCompletions({
    model,
    messages: [{ role: 'user', content }],
  })
}

/**
 * 从 AI 返回文本中提取 JSON 对象（兼容 ```json 围栏与前后杂讯）。
 * （BE-03：解析失败返回带标记对象，调用方据此显式降级）
 */
export function parseStructured(text: string): Record<string, unknown> {
  let jsonText = String(text || '')
  // 去掉 markdown 围栏
  const fence = jsonText.match(/```(?:json)?\s*([\s\S]*?)```/)
  if (fence) jsonText = fence[1] ?? ''
  // 截取第一个 { 到最后一个 }
  const start = jsonText.indexOf('{')
  const end = jsonText.lastIndexOf('}')
  if (start >= 0 && end > start) jsonText = jsonText.slice(start, end + 1)
  try {
    return JSON.parse(jsonText)
  } catch {
    return { __ai_parse_failed: true }
  }
}

/**
 * 外部识别服务支持的图片扩展名 → Data URL MIME（DashScope 兼容模式 MIME 白名单）。
 * 名单外的扩展名（gif/heic/bmp 等）不猜 MIME：宁可降级人工，也不送形态未定义的输入。
 */
const AI_IMAGE_MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

/** 单图 Data URL 预算（Base64 **编码后**字节，DashScope 单图上限按 10MB 量级）；越线本地即收口，省一趟必拒请求。 */
const AI_IMAGE_DATA_URL_MAX_LEN = 10 * 1024 * 1024

/** 取路径尾段的小写扩展名（无点返回空串）。 */
function imageExt(path: string): string {
  const seg = path.slice(path.lastIndexOf('/') + 1)
  const dot = seg.lastIndexOf('.')
  return dot > 0 ? seg.slice(dot + 1).toLowerCase() : ''
}

/**
 * 归一「喂给外部识别服务的图片入参」到其可解析形态。
 * 识别服务只认公网绝对 URL 与 Data URL；站内相对路径（`/uploads/<rel>` 落库形态）两者都不是。
 * service 层不吃 HttpContext（分层规矩：只有 controller 碰 HTTP），故在此单点按字节转 Data URL，
 * 而非去猜公网 base。
 * @param raw 落库形态的图片路径
 * @returns 可解析形态（绝对 URL 原样透传 / Data URL）；
 *          读不到字节、扩展名不在支持集、或编码后超预算 → null（调用方按现行语义降级人工）
 */
export async function toAiImageInput(raw: string): Promise<string | null> {
  const s = String(raw ?? '').trim()
  if (!s) return null
  if (/^https?:\/\//i.test(s)) return s // 外链绝对 URL 优先透传，不拉回本地盘
  const rel = stripUploadsPrefix(s)
  const mime = AI_IMAGE_MIME_BY_EXT[imageExt(rel)]
  if (!mime) return null
  let buf: Buffer | null
  try {
    buf = await readUpload(rel)
  } catch {
    buf = null // 读取异常按「拿不到字节」处理：核验面不得把提交炸成 500
  }
  if (!buf || buf.length === 0) return null
  const base64 = buf.toString('base64')
  if (base64.length > AI_IMAGE_DATA_URL_MAX_LEN) return null
  return `data:${mime};base64,${base64}`
}

/** AI 核验调用归属（service 层无 HttpContext，故由调用方给出，只用于留痕）。 */
export type AiInspectTrace = {
  teamId?: number | null
  userId?: number | null
  /** 被核验的表单字段名——留痕 action 拼成 `ai.check.<field>`，后台按前缀筛 */
  field?: string
}

/**
 * AI 核验的退路原因（单源）：每条降级出口各占一枚，供服务端留痕与排障分类。
 * 前台文案仍读 `msg`；禁在前端按 `msg` 反推原因（措辞改一次分类就漂一次）。
 */
export type AiCheckFallbackReason =
  | 'unconfigured'
  | 'image_unreadable'
  | 'parse_failed'
  | 'timeout'
  | 'call_failed'

/** 服务商错误应答体（OpenAI 风格 error.code / error.type 两种落点，只声明本文件读取的字段）。 */
type ProviderErrorJson = { error?: { code?: unknown; type?: unknown }; code?: unknown; type?: unknown }

/** 从服务商应答体提取错误码（兼容 OpenAI 风格 `error.code` 与 `error.type` 两种落点）；解析不出即空串。 */
function providerErrorCode(text: string): string {
  try {
    const parsed = JSON.parse(text) as ProviderErrorJson
    const e = parsed?.error ?? parsed
    return String(e?.code ?? e?.type ?? '').slice(0, 40)
  } catch {
    return ''
  }
}

/**
 * 日志安全的图片引用：站内相对路径／外链原样（只是路径，不含字节），Data URL 只记长度。
 * 红线＝日志里永不出现 base64 图片载荷（单图可达 MB 级，会淹掉日志通道）。
 */
function imageRefForLog(raw: string): string {
  const s = String(raw ?? '')
  if (s.startsWith('data:')) return `data-url(len=${s.length})`
  return s.slice(0, 200)
}

/**
 * 「等不到结论」这一类降级透给员工的短原因（单源字面量）：socket 级超时与整请求预算截断共用，
 * 禁在调用方另抄一份话术（措辞改一次，端上回显与既有用例的断言就漂一次）。
 */
const TIMEOUT_STAFF_REASON = '响应超时'

/**
 * 整请求预算（canon `ai.inspect_request_budget_ms`）到点、该字段仍未收口时的降级载荷工厂：
 * 形状与 `inspectImages` 的四条降级支路逐字一致，调用方拿它归约即可，禁在 service 侧手搓第二份。
 * 归类沿用 `AiCheckFallbackReason` 五值里的 `timeout`——预算截断与外呼超时同族（都是等不到结论），
 * **刻意不开第六枚原因值**：五值单源是 `ai_check_degrade_trace` 在册判据，扩一枚就得动对端在管的归类面。
 */
export function aiBudgetTruncatedFallback(): {
  ok: false
  fallback: true
  score: number
  passed: false
  issues: Array<{ desc: string; suggestion: string }>
  summary: string
  msg: string
  reason: AiCheckFallbackReason
} {
  return {
    ok: false, fallback: true, score: 0, passed: false, issues: [], summary: '',
    msg: `AI 核验失败（${TIMEOUT_STAFF_REASON}），请人工核验`, reason: 'timeout',
  }
}

/**
 * 透给员工的短原因（「原因透给员工」）：只由状态码／错误码／超时形态拼出，
 * 绝不含服务商应答原文、密钥或图片字节。归类与 `classifyAiCallFailure` 同源，禁另起一套判据。
 */
function staffReasonForFailure(e: unknown): string {
  const text = e instanceof Error ? `${e.name} ${e.message}` : String(e)
  const http = text.match(/HTTP (\d{3})(?: ([A-Za-z.][\w.-]*))?/)
  if (http) return `HTTP ${http[1]}${http[2] ? ` ${http[2]}` : ''}`
  if (/TimeoutError|AbortError|aborted|超时/i.test(text)) return TIMEOUT_STAFF_REASON
  return '服务异常'
}

/** 超时判定：`fetchWithTimeout` 用 AbortController 掐表，被掐时 fetch 抛 AbortError。 */
function classifyAiCallFailure(e: unknown): { reason: AiCheckFallbackReason; detail: string } {
  const text = e instanceof Error ? `${e.name} ${e.message}` : String(e)
  return {
    reason: /AbortError|aborted|timeout/i.test(text) ? 'timeout' : 'call_failed',
    detail: text.slice(0, 300),
  }
}

/** AI 核验返回的 issues 数组元素（模型自述 JSON 子集，只声明本文件读取的字段）。 */
type AiIssueJson = { desc?: unknown; suggestion?: unknown }

/**
 * 拍照 AI 核验（单图）：按规则自然语言判定（qwen-vl-plus）。
 * 返回 { ok, fallback, score, passed, issues, summary }；fallback=true 表示降级人工核验。
 * 降级四条支路各自留痕（对外 msg 不变）：外呼失败＝error 级日志 + error_log 行（含真因），
 * 未配置／图片不可读／结果不可解析＝warn 级日志（属配置与本地形态问题，入库会把表淹没）。
 * 四条支路同时挂 `reason`（单源＝`AiCheckFallbackReason`）供调用方与后台区分真因，不进任何出网载荷。
 * @param imageUrl 落库形态的图片路径（站内相对路径 / 绝对 URL 均可），出站前在本地归一为可解析形态
 */
export async function inspectImages(
  imageUrl: string,
  ruleText: string,
  threshold: number,
  trace?: AiInspectTrace,
): Promise<{
  ok: boolean
  fallback: boolean
  score: number
  passed: boolean
  issues: Array<{ desc: string; suggestion: string }>
  summary: string
  msg?: string
  reason?: AiCheckFallbackReason
  /** 仅服务端留痕用（外呼失败的具体错因）；禁进任何出网载荷——前台文案单源是 `msg`。 */
  detail?: string
}> {
  const logCtx = { teamId: trace?.teamId ?? null, userId: trace?.userId ?? null, field: trace?.field ?? '' }
  if (!(await getQwenApiKey())) {
    logger.warn({ ...logCtx, reason: 'unconfigured' }, '[ai.check] 降级人工：AI 服务未配置（QWEN_API_KEY 空）')
    return { ok: false, fallback: true, score: 0, passed: false, issues: [], summary: '', msg: 'AI 服务未配置，请人工核验', reason: 'unconfigured' }
  }
  const rule = ruleText || '场景整洁、无杂物、无明显污渍'
  const prompt =
    '你是连锁团队质检员。请根据下面的「检查规则」审查照片中的场景。\n\n' +
    `检查规则：\n${rule}\n\n` +
    '请逐条核对规则，输出严格 JSON（不要解释，不要 markdown）：\n' +
    '{"score": 0到100的整数, "passed": 布尔, "issues": [{"desc": "不符合规则的具体问题描述", "suggestion": "整改建议"}], "summary": "一句话结论"}'
  try {
    const imageInput = await toAiImageInput(imageUrl)
    if (!imageInput) {
      logger.warn({ ...logCtx, reason: 'image_unreadable', image: imageRefForLog(imageUrl) }, '[ai.check] 降级人工：图片不可读（扩展名不支持／读不到字节／超 Data URL 预算）')
      return { ok: false, fallback: true, score: 0, passed: false, issues: [], summary: '', msg: '图片不可读，AI 无法核验，请人工核验', reason: 'image_unreadable' }
    }
    const rawText = await qwenVl(imageInput, prompt)
    const structured = parseStructured(rawText)
    if (structured.__ai_parse_failed) {
      logger.warn({ ...logCtx, reason: 'parse_failed' }, '[ai.check] 降级人工：模型返回无法解析为 JSON')
      return { ok: false, fallback: true, score: 0, passed: false, issues: [], summary: '', msg: 'AI 质检结果无法解析，请人工核验', reason: 'parse_failed' }
    }
    const score = Number.isFinite(Number(structured.score)) ? Number(structured.score) : 0
    const issues = Array.isArray(structured.issues)
      ? structured.issues
          .filter((i: AiIssueJson) => i && typeof i.desc === 'string')
          .map((i: AiIssueJson) => ({
            desc: String(i.desc).slice(0, 200),
            suggestion: i.suggestion ? String(i.suggestion).slice(0, 200) : '',
          }))
          .slice(0, 10)
      : []
    return {
      ok: true,
      fallback: false,
      score,
      passed: typeof structured.passed === 'boolean' ? structured.passed : score >= (threshold || 80),
      issues,
      summary: typeof structured.summary === 'string' ? structured.summary.slice(0, 200) : '',
    }
  } catch (e: unknown) {
    // 真因（HTTP 状态／超时／网络错）必须留痕：对外只说「请人工核验」，服务端不得两头空。
    // reason/detail 的归类单源＝classifyAiCallFailure（与调用方读到的同一个枚举），此处不再判一次超时。
    const failure = classifyAiCallFailure(e)
    logger.error({ ...logCtx, reason: failure.reason, cause: failure.detail }, '[ai.check] AI 外呼失败，已降级人工')
    recordServerException({
      action: `ai.check.${trace?.field ?? 'unknown'}`,
      error: e,
      teamId: trace?.teamId ?? null,
      userId: trace?.userId ?? null,
    })
    // msg 带短原因＝员工能分清「服务侧故障」与「照片没过」；reason/detail 只进日志，不进出网载荷
    return { ok: false, fallback: true, score: 0, passed: false, issues: [], summary: '', msg: `AI 核验失败（${staffReasonForFailure(e)}），请人工核验`, ...failure }
  }
}

/** 可选业务领域（与 classifyIntent prompt 保持一致）。 */
export const DOMAIN_KEYS = ['task', 'approval', 'other'] as const // 2026-10-22：aftersale／points 键随各自域删除；2026-10-26：stock／shopping／warranty／lending 键随库存域删除；2026-11-04：schedule／leave／expense／member／handover／swap／report 七键随团队组＋排班组删除
export type DomainKey = (typeof DOMAIN_KEYS)[number]

/**
 * 意图分类：判断用户问题属于哪个业务领域（失败降级 other）。
 */
export async function classifyIntent(question: string): Promise<DomainKey> {
  const prompt = [
    '你是意图分类器。判断用户问题属于哪个业务领域，只输出 JSON，格式 {"domain":"..."}，不要解释。',
    '可选领域及含义：',
    'task=任务待办（今天任务/我的任务/逾期/谁负责）',
    'approval=审批待审（待我审批/申请审核）',
    'other=其他或闲聊',
    `\n用户问题：${question}`,
  ].join('\n')
  try {
    const raw = await qwenTurbo(prompt)
    const parsed = parseStructured(raw)
    const d = typeof parsed.domain === 'string' ? parsed.domain.trim().toLowerCase() : ''
    return (DOMAIN_KEYS.includes(d as DomainKey) ? d : 'other') as DomainKey
  } catch {
    return 'other'
  }
}

/**
 * 从领域上下文中提取可点击实体（前端据此把回答里的实体名渲染成跳转链接）。
 * @param domain 领域 key
 * @param contextJson 领域上下文 JSON 字符串
 * @returns [{type, id, name}] 去重后最多 20 个
 */
/** collectEntities 消费的领域上下文行（各列表元素只声明取 id/name/title 等跳转所需字段）。 */
type EntityRow = Record<string, unknown>
/** collectEntities 消费的领域上下文 JSON 形状（只声明本文件读取的字段）。 */
type EntityContext = EntityRow & {
  teams?: Array<{ data?: EntityContext; team_id?: unknown }>
  tasks?: EntityRow[]
  items?: EntityRow[]
}

export function collectEntities(domain: string, contextJson: string | null | undefined): Array<{ type: string; id: string; name: string }> {
  if (!contextJson) return []
  let obj: EntityContext
  try {
    obj = JSON.parse(contextJson)
  } catch {
    return []
  }
  const out: Array<{ type: string; id: string; name: string }> = []
  const push = (type: string, id: unknown, name: unknown, teamId: string | null = null) => {
    if (typeof id === 'string' && id && typeof name === 'string' && name) {
      out.push({ type, id: teamId ? `${teamId}::${id}` : id, name })
    } else if (typeof id === 'number' && typeof name === 'string' && name) {
      out.push({ type, id: teamId ? `${teamId}::${id}` : String(id), name })
    }
  }

  const collectOne = (o: EntityContext, teamId: string | null) => {
    switch (domain) {
      case 'task':
        for (const t of o.tasks || []) push('task', t.id, t.name, teamId)
        break
      case 'approval':
        break
    }
  }

  if (Array.isArray(obj.teams)) {
    for (const s of obj.teams) {
      if (s && s.data != null) collectOne(s.data, s.team_id ? String(s.team_id) : null)
    }
  } else {
    collectOne(obj, null)
  }

  const seen = new Set<string>()
  return out.filter((e) => {
    const k = `${e.type}:${e.id}`
    if (seen.has(k)) return false
    seen.add(k)
    return true
  }).slice(0, 20)
}
