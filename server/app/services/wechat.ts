// server/app/services/wechat.ts
// 微信外发通道：用工关系消息（open-ability/laboruse）。
// - 链路：createNotification → notify_dispatch cron → notification.ts defaultSender('wechat')
//   → sendEmployeeRelationMsg（本文件）→ POST /cgi-bin/message/wxopen/employeerelationmsg/send
// - token 复用 notify.ts 的 getWxAccessToken（唯一缓存单源，禁另建缓存互顶）。
// - 模板登记单一事实源 = canon.d/data.wx_employee_templates.yaml（经 canon 生成 canon-notify.generated.js）。
// - 通道可用性判定收归 wechatNotifyReady（= 已登记模板 且 配置了真实模板 ID），触发点只问结果。
import logger from '@adonisjs/core/services/logger'
import { createRequire } from 'node:module'
import { configGet, wechatAppId } from './ConfigService.js'
import { getWxAccessToken } from './notify.js'
import { maskId } from './lib/mask.js'
import { tplConfigured } from './lib/wxTpl.js'
import { configuredWxTemplates, pendingTemplateIds, recordSendTruth } from './wxSubscription.js'
import { now } from './util.js'

/** 微信订阅消息 data 槽位形态（每槽 { value }，thing 类另有 20 字截断约束）。 */
export interface SubscribeData {
  [k: string]: { value: string }
}

// ══════════════════════════════════════════════════════
// 微信用工关系消息（laboruse）
// ══════════════════════════════════════════════════════

const WX_API = 'https://api.weixin.qq.com'

const require = createRequire(import.meta.url)
/** 用工关系模板登记（canon 生成物；消费范式同 wechat-auth.ts / admin-backup.ts）。 */
const { WX_EMPLOYEE_TEMPLATES } = require('./lib/canon-notify.generated.js') as {
  WX_EMPLOYEE_TEMPLATES: WxEmployeeTemplate[]
}

export interface WxEmployeeTemplate {
  key: string
  title: string
  /** 模板 ID 的 canon 配置键（如 wechat.tpl_approval_progress，空串 = 未登记） */
  configKey: string
  /** 该模板覆盖的通知点（notification_point_configs.notify_type 取值） */
  notifyTypes: string[]
  /**
   * mp 平台侧为该模板申报的日额度（维度＝收件人 × 模板 × 东八区自然日）。
   * 单源 = canon.d/data.wx_employee_templates.yaml 的 declared_daily_quota，经 gen_notify_js.py 渲染；
   * 缺省（canon 未登记 / 生成物未重编）回落 DEFAULT_WX_DECLARED_DAILY_QUOTA。
   */
  declaredDailyQuota?: number
  /** 槽位 → 候选取值键（按序回退；@recipient = 收件人昵称，@created_at = 通知落库时刻） */
  fieldMap: Record<string, string[]>
  desc?: string
}

/** 模板日额度的懒默认（canon 未登记 declaredDailyQuota / 生成物未重编时兜底；额度真值单源见
 *  canon.d/data.wx_employee_templates.yaml 的 declared_daily_quota，此处只在登记缺位时顶上，不作第二事实源）。 */
export const DEFAULT_WX_DECLARED_DAILY_QUOTA = 5

/** 发送终态：sent=已发；skipped=不可发（未登记/无 openid/未绑定·未订阅，重试无意义）；failed=可重试失败 */
export type WxSendOutcome = 'sent' | 'skipped' | 'failed'

/** 槽位值硬约束（微信超出直接报错）：thing* ≤20 字 */
const THING_MAX = 20
/** 候选键特殊来源前缀 */
const REF_RECIPIENT = '@recipient'
const REF_CREATED_AT = '@created_at'

/** 未绑定（40256）/ 未订阅（50001）/ touser 不可解析（40257）——重试无意义的终态，判 skipped。 */
const WX_SKIP_ERRCODES = new Set([40256, 50001, 40257])

/** page 为微信必填项，空串直接判 40097 invalid args——无合法落地页时兜底到首页（口径同 notify.ts / utils/share.ts）。 */
const WX_FALLBACK_PAGE = 'pages/splash/splash'

/** 命中通知点的用工关系模板（未登记 / 尚未申请该模板 → null，调用方降级 skipped）。 */
export function templateForNotifyType(notifyType: string): WxEmployeeTemplate | null {
  return WX_EMPLOYEE_TEMPLATES.find((t) => t.notifyTypes.includes(notifyType)) ?? null
}

/** 日额度闸的作用域：一条模板覆盖的通知点全集 + 该模板在 mp 侧申报的日额度。 */
export interface WxQuotaScope {
  /** 计数面＝该模板覆盖的**全部**通知点（平台额度按模板而非按通知点发放） */
  notifyTypes: string[]
  /** 申报日额度；<=0 = 不限（未申报额度） */
  quota: number
}

/**
 * 通知点的日额度作用域（未登记模板 → null：无模板即无申报额度，该点在本文件出口侧本就判 skipped）。
 * 额度值取自 canon 登记的 declaredDailyQuota（经生成物），未登记时回落 DEFAULT_WX_DECLARED_DAILY_QUOTA——
 * 两条路取到同一个数，故生成物是否已重编不影响判定结果。
 */
export function templateQuotaScope(notifyType: string): WxQuotaScope | null {
  const def = templateForNotifyType(notifyType)
  if (!def) return null
  const raw = Number(def.declaredDailyQuota ?? DEFAULT_WX_DECLARED_DAILY_QUOTA)
  return { notifyTypes: def.notifyTypes, quota: Number.isFinite(raw) ? raw : 0 }
}

/**
 * 通知点是否具备可发的微信通道（= 已登记模板 且 该模板已配置真实 ID）。
 * 触发点只问结果，禁在任务/监听器侧自行判模板配置——否则登记了模板也会静默不发。
 */
export async function wechatNotifyReady(notifyType: string): Promise<boolean> {
  const def = templateForNotifyType(notifyType)
  if (!def) return false
  const templateId = String((await configGet(def.configKey)) ?? '')
  return tplConfigured(templateId)
}

/**
 * time* 槽位格式（微信硬约束）：`YYYY年M月D日 HH:mm`，按字符串自带偏移取墙钟，不做时区换算。
 * 纯日期值（如 `2026年9月18日`）转成年月日中文格式；只认「日期+时刻」会透传非法格式给微信。
 * 带时刻的 @created_at 分支行为不变。
 */
function formatTimeValue(raw: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(raw)
  if (!m) return raw
  const date = `${Number(m[1])}年${Number(m[2])}月${Number(m[3])}日`
  return m[4] ? `${date} ${m[4]}:${m[5]}` : date
}

/**
  * 时段区间归一化到微信口径 `09:00~18:00`（波浪号，mp 后台模板示例值即此形态）。
  * 在**通道出口**统一归一：日期串与其它形态一律原样放过（误伤会造成格式非法）。
 */
function normalizeTimeRange(raw: string): string {
  const t = raw.trim()
  return /^\d{2}:\d{2}-\d{2}:\d{2}$/.test(t) ? `${t.slice(0, 5)}~${t.slice(6)}` : raw
}

export interface WxTemplateCtx {
  /** 收件人昵称（@recipient 回退来源） */
  recipientName?: string
  /** 通知落库时刻（@created_at 来源；缺省取 util.now()） */
  createdAt?: string
}

/**
  * number* 槽位合法值：纯数字（可带小数点）。负号不是合法值——业务侧存在负值口径（如积分），
  * 塞入会让整条消息 failed 并白耗重试，故与「候选全空不传键」同口径：非法即不传该槽位（宁缺勿塞）。
 */
const NUMBER_VALUE_RE = /^\d+(?:\.\d+)?$/

/**
 * phrase* 槽位合法值：**纯汉字、1-5 字**（口径「微信是要求 5 个字以内」）。
 * 含非汉字（字母／数字／标点／空格）或超过 5 字，微信直接判 `47003 data.phraseN.value invalid`
 * 并整条 failed，白耗重试。故与 number / 「候选全空」同口径：不合法即**不传该槽位**（宁缺勿塞）。
 * 消费方：`单据关注动态提醒` 的 phrase1（单据状态），取值腿 = `services/lib/follow-status-phrase.ts`。
 */
const PHRASE_VALUE_RE = /^[一-龥]{1,5}$/

/** 按模板 fieldMap 组装发送数据：候选键按序取首个非空值；全空 → 不传该键（传空串微信判非法）。 */
export function buildTemplateData(
  def: WxEmployeeTemplate,
  data: Record<string, { value: string }>,
  ctx: WxTemplateCtx = {},
): SubscribeData {
  const out: SubscribeData = {}
  for (const [slot, candidates] of Object.entries(def.fieldMap)) {
    let value = ''
    for (const key of candidates) {
      if (key === REF_RECIPIENT) value = ctx.recipientName ?? ''
      else if (key === REF_CREATED_AT) value = ctx.createdAt ?? now()
      else value = data[key]?.value ?? ''
      if (value.trim()) break
      value = ''
    }
    if (!value) continue
    const trimmed = value.trim()
    if (slot.startsWith('thing')) out[slot] = { value: trimmed.slice(0, THING_MAX) }
    else if (slot.startsWith('time')) out[slot] = { value: formatTimeValue(normalizeTimeRange(trimmed)) }
    else if (slot.startsWith('number')) {
      if (NUMBER_VALUE_RE.test(trimmed)) out[slot] = { value: trimmed }
    } else if (slot.startsWith('phrase')) {
      if (PHRASE_VALUE_RE.test(trimmed)) out[slot] = { value: trimmed }
    } else out[slot] = { value: trimmed }
  }
  return out
}

export interface WxSendParams {
  notifyType: string
  /** 收件人 openid（users.openid，非 users.id） */
  openid: string | null | undefined
  /** 收件人 users.id：订阅真值的归属键。缺省＝无归属人（进程内直调），此时只发不记（禁落伪证） */
  userId?: number | null
  /** 落地页（relay 转发链接）；空/纯空白兜底首页 WX_FALLBACK_PAGE */
  page: string
  data: Record<string, { value: string }>
  recipientName?: string
  createdAt?: string
}

export interface WxSendResult {
  outcome: WxSendOutcome
  /** 终态原因（skipped 与 failed 都回传，供 notifications.last_error 审计） */
  reason?: string
}

/** 发送一条用工关系消息（失败不抛错，返回三态结果）。 */
export async function sendEmployeeRelationMsg(p: WxSendParams): Promise<WxSendResult> {
  const def = templateForNotifyType(p.notifyType)
  if (!def) return { outcome: 'skipped', reason: `通知点 ${p.notifyType} 未登记微信用工关系模板` }
  if (!p.openid) return { outcome: 'skipped', reason: '收件人无 openid（脏数据，重试无意义）' }

  const templateId = String((await configGet(def.configKey)) ?? '')
  if (!tplConfigured(templateId)) return { outcome: 'skipped', reason: `${def.configKey} 未登记模板 ID` }

  const token = await getWxAccessToken()
  if (!token) return { outcome: 'failed', reason: '微信 access_token 不可用（凭证未配置或拉取失败）' }

  const payload = {
    touser: p.openid,
    template_id: templateId,
    // page 必填：空串/纯空白会被微信判 40097 invalid args（线上实测），兜底首页
    page: p.page?.trim() || WX_FALLBACK_PAGE,
    // 微信官方要求 data 为 JSON 字符串且内嵌一层 data 对象
    data: JSON.stringify({ data: buildTemplateData(def, p.data, { recipientName: p.recipientName, createdAt: p.createdAt }) }),
  }
  try {
    const resp = await fetch(`${WX_API}/cgi-bin/message/wxopen/employeerelationmsg/send?access_token=${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    })
    // 微信回包只有 errcode/errmsg 两枚被读；外呼边界不猜完整形状，按读点定型。
    const body = (await resp.json().catch(() => ({}))) as Record<string, string | number | undefined>
    const errcode = Number(body?.errcode ?? -1)
    const reason = errcode === 0 ? '' : `errcode=${errcode} ${body?.errmsg ?? ''}`.trim()
    // 订阅真值落库（微信无订阅态查询 API ⇒ 发送结果是唯一能证伪的来源）。旁路记录，不改发送语义。
    await recordSendTruth({ userId: p.userId, templateKey: def.key, errcode, reason })
    if (errcode === 0) return { outcome: 'sent' }
    if (WX_SKIP_ERRCODES.has(errcode)) return { outcome: 'skipped', reason }
    // openid 是可定位到自然人的凭据类标识，**禁落明文**。
    // 复用 services/lib/mask.ts 的统一实现。
    logger.error('[wechat] 用工关系消息发送失败: %s notify=%s openid=%s', reason, p.notifyType, maskId(p.openid))
    return { outcome: 'failed', reason }
  } catch (e) {
    logger.error('[wechat] 用工关系消息发送异常: notify=%s err=%s', p.notifyType, String(e))
    return { outcome: 'failed', reason: `发送异常: ${String(e)}` }
  }
}

/**
 * 用工关系授权信息（通知中心顶部授权条）：
 *   enabled        = 是否具备微信凭证（false → 前端整块隐藏）
 *   tpl_ids        = 已登记模板 ID 全量（**未绑定态**的发起入参：未绑定即订阅整体作废，全量才是「未订阅集合」）
 *   pending_tpl_ids= 该用户尚未订阅的模板 ID（**已绑定态**的发起入参 + 授权条显隐判据；无 userId 时退化为全量）
 * 判据单源在服务端真值表（wx_employee_subscriptions），小程序本机 storage 不再参与决定发起集合。
 */
export async function wechatAuthInfo(userId?: number | null): Promise<{
  enabled: boolean
  tpl_ids: string[]
  pending_tpl_ids: string[]
}> {
  const appId = await wechatAppId()
  const tplIds = (await configuredWxTemplates()).map((t) => t.templateId)
  const pending = userId ? await pendingTemplateIds(userId) : tplIds
  return { enabled: !!appId, tpl_ids: tplIds, pending_tpl_ids: pending }
}