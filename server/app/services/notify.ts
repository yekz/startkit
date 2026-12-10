// app/services/notify.ts — 飞书自建应用通知网关（aud-03  升级）
//
// 双通道优先级：
//   ① 自建应用 API（users.feishu_open_id + tenant_access_token）— 定向发送 + mini_program_url 跳转
//   ② 群 Webhook（notify_channels.webhook_url）— fallback，群发无跳转
//
// 收件面另有两条：sendToOne＝按站内用户投递（走上面双通道）；sendCardToChat＝按飞书群 chat_id 直投
//   （自建应用机器人须在群内，无 webhook 兜底）。
//
// 凭证来源：ConfigService（DB → env fallback → canon 默认）
//   wechat.app_id / wechat.app_secret  — 微信小程序凭证
//   feishu.app_id / feishu.app_secret  — 飞书自建应用凭证
//   飞书 token 有效期 2 小时，带进程内缓存（首次拉取，过期自动刷新）
//
// 安全约束（经验 1385554）：
//   - webhook_url / app_secret 绝不打印到日志
//   - 通知失败绝不阻塞主链路

import logger from '@adonisjs/core/services/logger'
import Users from '../models/Users.js'
import Members from '../models/Members.js'
import NotifyChannels from '../models/NotifyChannels.js'
import { maskId } from './lib/mask.js'
import { now } from './util.js'
import {
  feishuAppId, feishuAppSecret, wechatAppId, wechatAppSecret,
  onConfigUpdate,
} from './ConfigService.js'

const FEISHU_BASE = 'https://open.feishu.cn/open-apis'
const WX_API = 'https://api.weixin.qq.com'

/**
 * 飞书开放平台基址。`FEISHU_API_BASE` 是**测试缝**（定向测试档把整条腿指向 127.0.0.1 假服务，零出网口径），
 * 生产与 dev 均禁设——设了等于把外发目的地交给环境变量。
 */
function feishuBase(): string {
  return process.env.FEISHU_API_BASE || FEISHU_BASE
}

// 第三方开放 API（飞书/微信）的 JSON 响应形态＝不可信外部数据，字段全部可选，
// 只在读取处按本文件实际消费的键收窄（替代原散落的 (body as any)）。
interface ExtApiResponse {
  code?: number
  msg?: string
  errcode?: number
  errmsg?: string
  tenant_access_token?: string
  expire?: number
  access_token?: string
  expires_in?: number
  url_link?: string
  data?: { user_list?: Array<{ user_id?: string | null }> | null } | null
}

// buildCard 产出与 sendAppMessage/sendWebhook 消费的卡片契约（本文件内部形状，
// 参数签名放宽为 Record<string, unknown> 后在读取处收窄回此形状）。
interface FeishuCardPayload {
  card: { header: unknown; elements: unknown[] }
}

// 飞书 token 缓存
let _tenantToken: { token: string; expiresAt: number } | null = null
// 微信 access_token 缓存
let _wxAccessToken: { token: string; expiresAt: number } | null = null

/** 外部清除缓存的入口（ConfigService onConfigUpdate 订阅时调用）。 */
export function resetNotifyCaches(): void {
  _tenantToken = null
  _wxAccessToken = null
}

// ── 飞书 tenant_access_token ───────────────────────────

/** 获取 tenant_access_token（带缓存 + 自动刷新） */
async function getTenantToken(): Promise<string | null> {
  if (_tenantToken && _tenantToken.expiresAt > Date.now() + 60_000) {
    return _tenantToken.token // 还剩 1min 以上有效期
  }
  const appId = await feishuAppId()
  const appSecret = await feishuAppSecret()
  if (!appId || !appSecret) {
    logger.warn('[notify] feishu.app_id/secret 未配置，自建应用通道不可用')
    return null
  }
  try {
    const resp = await fetch(`${feishuBase()}/auth/v3/tenant_access_token/internal`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
      signal: AbortSignal.timeout(10_000),
    })
    const body = (await resp.json().catch(() => ({}))) as ExtApiResponse // 飞书开放 API JSON＝第三方边界，按本文件消费键收窄
    if (body.code !== 0) {
      logger.error('[notify] tenant_access_token 获取失败: code=%s msg=%s', body.code, body.msg)
      return null
    }
    _tenantToken = {
      token: body.tenant_access_token as string, // code===0 契约保证字段存在，仅类型收窄不动运行时
      expiresAt: Date.now() + (body.expire || 7200) * 1000,
    }
    return _tenantToken.token
  } catch (e) {
    logger.error('[notify] tenant_access_token 异常:', e)
    return null
  }
}

// ── 微信小程序 URL Link 生成 ────────────────────────────

/** 获取微信小程序 access_token（带缓存 + 自动刷新，7200s 有效）。
 *  唯一缓存单源：wechat.ts 的用工关系消息发送复用本函数，禁止各自再建缓存（双缓存互顶）。 */
export async function getWxAccessToken(): Promise<string | null> {
  if (_wxAccessToken && _wxAccessToken.expiresAt > Date.now() + 60_000) {
    return _wxAccessToken.token
  }
  const appId = await wechatAppId()
  const appSecret = await wechatAppSecret()
  if (!appId || !appSecret) {
    return null // 未配置 → 跳过，notify 网关降级为 open_url
  }
  try {
    const resp = await fetch(`${WX_API}/cgi-bin/token?grant_type=client_credential&appid=${appId}&secret=${appSecret}`, {
      signal: AbortSignal.timeout(10_000),
    })
    const body = (await resp.json().catch(() => ({}))) as ExtApiResponse // 微信开放 API JSON＝第三方边界，按本文件消费键收窄
    if (body.errcode) {
      logger.error('[notify] 微信 access_token 获取失败: errcode=%s errmsg=%s', body.errcode, body.errmsg)
      return null
    }
    _wxAccessToken = {
      token: body.access_token as string, // errcode 为空契约保证字段存在，仅类型收窄不动运行时
      expiresAt: Date.now() + (body.expires_in || 7200) * 1000,
    }
    return _wxAccessToken.token
  } catch (e) {
    // 安全（探针发现）：**禁**直接打整个异常对象——
    // 本函数的请求 URL 内嵌 appid+secret，fetch 失败时 undici 会把 URL 挂在 err.cause 上，
    // 直接 `logger.error(msg, e)` 即把 AppSecret 落进 PM2 日志。只留 name+message（cause 丢弃）。
    logger.error('[notify] 微信 access_token 异常: %s', e instanceof Error ? `${e.name}: ${e.message}` : String(e))
    return null
  }
}

/**
 * 生成微信小程序 URL Link（飞书卡片 button 用 open_url 打开）
 * @param page 页面路径，如 pages/task-detail/index?instance_id=1&team_id=2 → 提取 path="pages/task-detail/index", query="instance_id=1&team_id=2"
 * @param expireDays 有效期天数（最长 30 天，微信限制）
 * @returns URL Link（https://wxaurl.cn/xxx）或 null（失败时降级）
 */
async function genMiniProgramUrlLink(page: string, expireDays = 30): Promise<string | null> {
  const token = await getWxAccessToken()
  if (!token) return null
  try {
    // 解析 page 为 path + query
    const [rawPath = '', rawQuery = ''] = page.split('?')
    const path = rawPath.startsWith('pages/') ? rawPath : `pages/${rawPath}`
    // 默认首页 fallback（飞书传空 page 时用）— 与 miniprogram/app.json 首页保持同步
    const finalPath = rawPath && rawPath !== 'pages/' ? path : 'pages/splash/splash'

    const resp = await fetch(`${WX_API}/wxa/generate_urllink?access_token=${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json; charset=utf-8' },
      body: JSON.stringify({
        path: finalPath,
        query: rawQuery,
        is_expire: true,
        expire_type: 1, // 1=按天过期
        expire_interval: Math.min(expireDays, 30), // 微信限制最长 30 天
      }),
      signal: AbortSignal.timeout(10_000),
    })
    const body = (await resp.json().catch(() => ({}))) as ExtApiResponse // 微信开放 API JSON＝第三方边界，按本文件消费键收窄
    if (body.errcode !== 0) {
      logger.error('[notify] 微信 generate_urllink 失败: errcode=%s errmsg=%s', body.errcode, body.errmsg)
      return null
    }
    // 微信实际响应为顶层 url_link（实测 {"errcode":0,"errmsg":"ok","url_link":"https://wxmpurl.cn/..."}）；
    // 旧代码误读 data.link（永 undefined）→ errcode=0 校验通过后静默返回 null → 恒降级 open_url（生产实锤）
    return body.url_link || null
  } catch (e) {
    logger.error('[notify] 微信 generate_urllink 异常:', e)
    return null
  }
}

// ── URL 脱敏 ─────────────────────────────────────────

function maskUrl(url: string): string {
  const idx = url.lastIndexOf('/')
  if (idx < 0) return '***redacted***'
  return url.slice(0, idx + 1) + '***redacted***'
}

// ── 模板门控 ──────────────────────────────────────────

/** 是否有飞书通道（自建应用或群 webhook 任一可用） */
export async function tplConfigured(_templateId: string | null | undefined): Promise<boolean> {
  const [appId, appSecret] = await Promise.all([feishuAppId(), feishuAppSecret()])
  if (appId && appSecret) return true
  const ch = await NotifyChannels.query().where('channel_type', 'feishu').where('status', 'active').first()
  return !!ch
}

// ── 用户 ID 解析 ──────────────────────────────────────

async function resolveUserId(touser: string | number): Promise<number | null> {
  if (touser == null) return null
  const num = typeof touser === 'number' ? touser : parseInt(touser, 10)
  if (!isNaN(num) && num > 0) return num
  const u = await Users.query().where('openid', touser as string).first()
  return u?.id ?? null
}

// ── 飞书 open_id 解析 ─────────────────────────────────
// `feishu_open_id` 长在成员身份行上（一行＝一个微信在一个租户里的身份），故取值按 openid 走。
// 同一微信跨租户多行时取首个非空值；回写刷本人全部身份行，保证任一租户读到的值一致。
async function feishuOpenIdByOpenid(openid: string | null): Promise<string | null> {
  if (!openid) return null
  const row = await Members.query().where('openid', openid).whereNotNull('feishu_open_id').first()
  return row?.feishu_open_id ?? null
}

async function persistFeishuOpenIdByOpenid(openid: string | null, feishuOpenId: string): Promise<void> {
  if (!openid) return
  await Members.query().where('openid', openid).update({ feishu_open_id: feishuOpenId })
}

// ── 自建应用：定向发送（POST /im/v1/messages） ────────

/** 收件面类型＝飞书 `receive_id_type` 的两枚取值：个人 open_id ／ 群 chat_id。 */
type ReceiveIdType = 'open_id' | 'chat_id'

async function sendAppMessage(
  receiveId: string,
  card: Record<string, unknown>,
  page: string,
  receiveIdType: ReceiveIdType = 'open_id',
): Promise<boolean> {
  const token = await getTenantToken()
  if (!token) return false
  try {
    // 处理跳转按钮：page 存在 → 优先生成微信小程序 URL Link，失败降级为普通 open_url
    let jumpUrl: string | null = null
    if (page) {
      jumpUrl = await genMiniProgramUrlLink(page)
      if (!jumpUrl) {
        logger.warn('[notify] 微信 URL Link 生成失败，降级为 open_url page=%s', page)
        jumpUrl = page
      }
    }
    // 飞书应用消息卡片加跳转按钮
    const elements: unknown[] = [...(card as unknown as FeishuCardPayload).card.elements]
    if (jumpUrl) {
      elements.push({
        tag: 'action',
        actions: [
          {
            tag: 'button',
            text: { tag: 'plain_text', content: '前往处理' },
            type: 'primary',
            url: jumpUrl,
          },
        ],
      })
    }
    const body = {
      receive_id: receiveId,
      msg_type: 'interactive',
      content: JSON.stringify({
        header: (card as unknown as FeishuCardPayload).card.header,
        elements,
      }),
    }
    const resp = await fetch(`${feishuBase()}/im/v1/messages?receive_id_type=${receiveIdType}`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    })
    const respBody = (await resp.json().catch(() => ({}))) as ExtApiResponse // 飞书开放 API JSON＝第三方边界，按本文件消费键收窄
    if (respBody.code !== 0) {
      logger.error('[notify][feishu-app] 发送失败: code=%s msg=%s %s=%s', respBody.code, respBody.msg, receiveIdType, maskId(receiveId))
      return false
    }
    return true
  } catch (e) {
    logger.error('[notify][feishu-app] 异常:', e)
    return false
  }
}

/**
 * 群卡片投递（自建应用 → `chat_id`）。机器人必须在群内，否则飞书回 `code≠0`。
 *
 * 与 `sendToOne` 的区别＝收件面：本函数不查 `users`、不碰 `notify_channels`，失败没有 webhook 兜底，
 *   直接把 false 交回调用方自行决定后续动作。`page` 恒空＝不给跳转按钮。
 */
export async function sendCardToChat(
  chatId: string,
  eventKey: string,
  data: Record<string, { value: string }>,
): Promise<boolean> {
  const id = String(chatId ?? '').trim()
  if (!id) return false
  try {
    return await sendAppMessage(id, buildCard(eventKey, data), '', 'chat_id')
  } catch (e) {
    logger.error('[notify] sendCardToChat 异常:', e)
    return false
  }
}

// ── 群 Webhook：fallback（POST 到群） ─────────────────

async function sendWebhook(webhookUrl: string, card: Record<string, unknown>): Promise<boolean> {
  try {
    const resp = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ msg_type: 'interactive', card: (card as unknown as FeishuCardPayload).card }),
      signal: AbortSignal.timeout(10_000),
    })
    if (!resp.ok) {
      logger.error('[notify][feishu-webhook] HTTP %d url=%s', resp.status, maskUrl(webhookUrl))
      return false
    }
    const body = (await resp.json().catch(() => ({}))) as ExtApiResponse // 飞书 webhook JSON＝第三方边界，按本文件消费键收窄
    if (body.code !== 0) {
      logger.error('[notify][feishu-webhook] API error code=%s msg=%s', body.code, body.msg)
      return false
    }
    return true
  } catch (e) {
    logger.error('[notify][feishu-webhook] 异常:', e)
    return false
  }
}

// ── 通讯录自动匹配（contact:user.id:readonly 权限） ────

/** 通过手机号查飞书 open_id（权限由 load-secrets.py 自动开通） */
async function lookupOpenIdByPhone(phone: string): Promise<string | null> {
  const token = await getTenantToken()
  if (!token) return null
  try {
    const resp = await fetch(`${feishuBase()}/contact/v3/users/batch_get_id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ mobiles: [phone], user_id_type: 'open_id' }),
      signal: AbortSignal.timeout(10_000),
    })
    const body = (await resp.json().catch(() => ({}))) as ExtApiResponse // 飞书通讯录 API JSON＝第三方边界，按本文件消费键收窄
    if (body.code !== 0) return null
    return (body.data?.user_list?.[0]?.user_id) || null
  } catch {
    return null
  }
}

// ── 主发送入口 ────────────────────────────────────────

/**
 * 取「这位收件人」的身份行资料（openid / feishu_open_id / phone）。
 *
 * 取值域：人员列一律是 **members.id**（canon：`notify_channels.user_id` / `notifications.user_id`
 * 都是 belongsTo members），且 `feishu_open_id` 自 SaaS 身份腿起只长在成员行上（`users` 表已无该列）。
 * 只查 `Users` 会在主键错位时把「有通道」判成「没通道」→ 该发的通知被静默 skipped。
 * `users` 腿保留为历史载荷兜底（platform_admin 等无席位者传 users.id 过来时不至于全灭）。
 */
async function identityOf(userId: number): Promise<{ openid: string | null; feishuOpenId: string | null; phone: string | null } | null> {
  const Members = (await import('../models/Members.js')).default
  const m = await Members.find(userId)
  if (m) return { openid: m.openid ?? null, feishuOpenId: m.feishu_open_id ?? null, phone: m.phone ?? null }
  const u = await Users.find(userId)
  if (u) return { openid: u.openid ?? null, feishuOpenId: null, phone: u.phone ?? null }
  return null
}

/**
 * 解析用户的首选飞书 webhook 通道（is_primary 优先，否则取最早的 active 通道）。
 * 抽为独立函数：sendToOne 与 hasFeishuChannel 共用同一判定口径（避免两处漂移）。
 */
async function resolveFeishuChannel(userId: number) {
  return await NotifyChannels.query()
    .where('user_id', userId)
    .where('channel_type', 'feishu')
    .where('status', 'active')
    .where('is_primary', true)
    .first()
    .catch(() => null)
    || (await NotifyChannels.query()
      .where('user_id', userId)
      .where('channel_type', 'feishu')
      .where('status', 'active')
      .orderBy('id', 'asc')
      .first()
      .catch(() => null))
}

/**
 * 用户是否存在「可发的飞书通道」——自建应用（身份行的 feishu_open_id，或 phone 可匹配）∪ webhook 通道。
 *
 * 用途（P1-6）：通知状态机据此把「用户根本没配飞书」判为 skipped（不计失败、不重试），
 *   而非 failed（可重试 → 每轮重试会重新外发已成功的微信通道，造成重复骚扰 + 状态假失败）。
 * 返回 false = 该用户没有任何飞书投递路径 → 该通道应 skipped。
 */
export async function hasFeishuChannel(userId: number): Promise<boolean> {
  try {
    const who = await identityOf(userId)
    if (!who) return false
    if (who.feishuOpenId) return true
    if (await feishuOpenIdByOpenid(who.openid)) return true
    if (who.phone && (await lookupOpenIdByPhone(who.phone))) return true
    return !!(await resolveFeishuChannel(userId))?.webhook_url
  } catch (e) {
    // 判定失败不阻断外发：按「有通道」处理（走正常发送路径，失败再计 failed）
    logger.warn({ err: e, userId }, '[notify] hasFeishuChannel 判定异常，按有通道处理')
    return true
  }
}

export async function sendToOne(
  touser: string | number,
  eventKey: string,
  page: string,
  data: Record<string, { value: string }>,
): Promise<boolean> {
  try {
    const userId = await resolveUserId(touser)
    if (!userId) return false
    const who = await identityOf(userId)
    if (!who) return false
    const card = buildCard(eventKey, data)

    // ── 路径 ①：飞书自建应用定向发送 ──
    // 1a) 身份行的 feishu_open_id 已填 → 直接用
    // 1b) 没填但有 phone → 调通讯录 API 自动匹配（带本地缓存回写）
    let feishuOpenId = who.feishuOpenId ?? await feishuOpenIdByOpenid(who.openid)
    if (!feishuOpenId && who.phone) {
      feishuOpenId = await lookupOpenIdByPhone(who.phone)
      if (feishuOpenId) {
        try {
          await persistFeishuOpenIdByOpenid(who.openid, feishuOpenId)
          logger.info('[notify] 自动匹配 open_id userId=%d phone=%s→%s', userId, maskId(who.phone, 3), maskId(feishuOpenId))
        } catch (e) { logger.warn({ err: e, userId }, '[notify] feishu_open_id 回写失败（匹配结果未缓存，下次重查）') }
      }
    }

    if (feishuOpenId) {
      const ok = await sendAppMessage(feishuOpenId, card, page ?? '')
      if (ok) {
        logger.info('[notify] OK app userId=%d event=%s', userId, eventKey)
        return true
      }
      logger.warn('[notify] 自建应用发送失败，尝试群 webhook fallback userId=%d', userId)
    }

    // 路径 ②：fallback → notify_channels.webhook_url 群发
    const ch = await resolveFeishuChannel(userId)

    if (ch?.webhook_url) {
      const ok = await sendWebhook(ch.webhook_url, card)
      if (ok) {
        // last_sent_at 经 query builder 直写 datetime 列（不经 Lucid prepare 归一化），
        // 必须 util.now() 东八区形态——'Z' 后缀严格模式报 1292（PITFALLS  同类）。
        // 不吞错：静默 catch 会把「发送成功但时间戳未落」变成无信号的数据丢失。
        try {
          await NotifyChannels.query().where('id', ch.id).update({ last_sent_at: now() })
        } catch (e) {
          logger.warn('[notify] last_sent_at 更新失败（发送本身已成功）userId=%d event=%s %s', userId, eventKey, e instanceof Error ? e.message : String(e))
        }
        logger.info('[notify] OK webhook userId=%d event=%s', userId, eventKey)
        return true
      }
    }

    return false // 用户未配任何飞书通道 → 静默跳过
  } catch (e) {
    logger.error('[notify] sendToOne 异常:', e)
    return false
  }
}

/** 批量发送 */
export async function sendToMembers(
  members: Array<{ user_id?: number | string | null }>,
  eventKey: string,
  page: string,
  data: Record<string, { value: string }>,
): Promise<number> {
  let sent = 0
  for (const m of members) {
    if (!m.user_id) continue
    const ok = await sendToOne(m.user_id, eventKey, page, data)
    if (ok) sent++
  }
  return sent
}

// ── 配置变更副作用订阅（本文件自注册，避免 ConfigService 循环依赖）──
// 飞书/微信凭证变更 → 立即清 token 缓存（下次调用会用新凭证拉 token）
onConfigUpdate(
  ['feishu.app_id', 'feishu.app_secret', 'wechat.app_id', 'wechat.app_secret'],
  () => {
    resetNotifyCaches()
    logger.info('[notify] 凭证变更 → 已清 token 缓存')
  },
)

// ── eventKey → 卡片构建 ───────────────────────────────

const EVENT_HEADERS: Record<string, { title: string; template: string }> = {
  leave_result: { title: '请假审批结果', template: 'blue' },
  expense_result: { title: '报销审批结果', template: 'green' },
  swap_result: { title: '换班审批结果', template: 'orange' },
  task_escalate: { title: '任务升级通知', template: 'red' },
  task_remind: { title: '任务提醒', template: 'blue' },
  task_pending_verify: { title: '待核验提醒', template: 'turquoise' },
  schedule_remind: { title: '排班提醒', template: 'purple' },
  approval_remind: { title: '审批催办', template: 'orange' },
  approval_pending: { title: '待审批提醒', template: 'turquoise' },
  // 单据关注扇出两点（关注列表方案）。外发默认关（迁移 157 落 external=0 配置行），
  // 但卡片头仍必须配齐——守卫要求 canon 枚举通知点与本表键集一一对应。
  comment_added: { title: '新评论', template: 'wathet' },
  entity_progress: { title: '进度更新', template: 'turquoise' },
}

/** 未知 eventKey 的通用兜底头（fallback 只兜「未进 canon 枚举的新通知点」，禁指冒充既有标题） */
const FALLBACK_HEADER = { title: '通知', template: 'blue' }

const KEY_LABELS: Record<string, string> = {
  thing1: '主题',
  thing2: '结果',
  thing3: '单号',
  thing4: '备注',
  date3: '时间',
  amount3: '金额',
  time3: '截止',
  staff: '申请人',
  leave_type: '假类型',
  // 换班上下文（通知文案审计方案一：swap_result / approval_remind / approval_pending 共用）
  shift: '班次',
  // 抄送副本标注（抄送不能原样，须标注原收件人是谁）
  orig_to: '原收件人',
  // 待审批提醒卡片（approval_pending，待审批通知方案）
  biz: '单据',
  node: '当前节点',
  submitter: '提交人',
  // 单据关注扇出两点（comment_added / entity_progress，关注列表方案）
  actor: '操作人',
  note: '详情',
  // 主单当前态中文（微信「单据关注动态提醒」接入）：与微信 phrase1 槽同键，
  // 取值腿 = services/lib/follow-status-phrase.ts::statusPhrase。
  status_phrase: '单据状态',
}

/** 同名字段在特定事件下的专属标签（覆盖 KEY_LABELS 全局默认，未命中回落全局表）。
 *  推广到 swap（值形如「张三 → 李四」）后单一全局标签语义不精确，按事件覆写。 */
const KEY_LABELS_BY_EVENT: Record<string, Record<string, string>> = {
  approval_pending: { staff: '换班双方' },
  swap_result: { staff: '换班双方' },
  // schedule_remind 的 time3 是上下班时刻区间，非截止点
  schedule_remind: { time3: '时段' },
}

function buildCard(eventKey: string, data: Record<string, { value: string }>): Record<string, unknown> {
  const header = EVENT_HEADERS[eventKey] ?? FALLBACK_HEADER
  const eventLabels = KEY_LABELS_BY_EVENT[eventKey]
  const lines: string[] = []
  for (const [key, val] of Object.entries(data)) {
    if (!val?.value) continue
    const label = eventLabels?.[key] ?? KEY_LABELS[key] ?? key
    lines.push(`**${label}**：${val.value}`)
  }
  return {
    card: {
      header: {
        title: { tag: 'plain_text', content: header.title },
        template: header.template,
      },
      elements: [
        { tag: 'div', text: { tag: 'lark_md', content: lines.join('\n') || '（详情见小程序）' } },
        { tag: 'note', elements: [{ tag: 'plain_text', content: '—— 来自系统通知' }] },
      ],
    },
  }
}
