// server/app/services/wxSubscription.ts — 微信用工关系「(人 × 模板) 订阅真值」存储层
// 方案 docs/方案/-微信用工关系订阅真值收归服务端方案.md
//
// 为什么需要这张表：微信用工关系全域只有 5 个接口，**没有任何订阅态查询 API**，
// 服务端要知道「这个人这条模板到底订没订」只有两条路——自己发一次看 errcode，或让客户端订阅成功后上报。
// 真值不可放在小程序本机 storage：同一份 map 既当授权条显隐判据又当发起集合入参，
// 记错一条即「永不再发起 + 条永不消失」，换机/清缓存即全丢。
//
// 两写入点各只写自己擅长的方向（冲突不互打的根据）：
//   · source='send'            —— 可写已订也可写未订，是**唯一能证伪**的来源（真发的否定优先）
//   · source='subscribe_report' —— 只写已订（微信要求发起集合须为未订阅状态 ⇒ success 即整集合转已订），
//                                   永不写未订，故也不需要解析 errMsg 去逐条判（候选 A 已因此否决）
//
// 依赖方向：本文件**不得** import wechat.ts（wechat.ts 依赖本文件，成环会让顶层 const 落入 TDZ）。
import logger from '@adonisjs/core/services/logger'
import { createRequire } from 'node:module'
import { configGet } from './ConfigService.js'
import { tplConfigured } from './lib/wxTpl.js'
import { now } from './util.js'
import WxSubs from '../models/WxEmployeeSubscriptions.js'

const require = createRequire(import.meta.url)
/** 用工关系模板登记（canon 生成物，单源同 wechat.ts；此处只取「键 ↔ 配置键」两列）。 */
const { WX_EMPLOYEE_TEMPLATES } = require('./lib/canon-notify.generated.js') as {
  WX_EMPLOYEE_TEMPLATES: Array<{ key: string; configKey: string }>
}

export type WxTruthSource = 'send' | 'subscribe_report'

/** errcode → 订阅真值。只列「能定论」的三个码，其余（43104/-1/网络异常）与订阅态无关 → 不写伪证。 */
const TRUTH_BY_ERRCODE: Record<number, boolean> = {
  0: true,
  50001: false, // user unauthorized：该模板未订阅（线上差分实验坐实发送侧逐条校验）
  40256: false, // 未绑定用工关系：订阅整体作废
}

/** 已登记且已配真实 ID 的模板（canon 登记顺序）→ { key, templateId }。 */
export async function configuredWxTemplates(): Promise<Array<{ key: string; templateId: string }>> {
  const out: Array<{ key: string; templateId: string }> = []
  for (const def of WX_EMPLOYEE_TEMPLATES) {
    const id = String((await configGet(def.configKey)) ?? '')
    if (tplConfigured(id)) out.push({ key: def.key, templateId: id })
  }
  return out
}

/** 模板 ID → canon 键；未登记（含拼错/已换 ID）→ null，调用方忽略。 */
export async function wxTemplateKeyOfId(templateId: string): Promise<string | null> {
  const hit = (await configuredWxTemplates()).find((t) => t.templateId === String(templateId))
  return hit ? hit.key : null
}

/** 真值行 upsert：有行则改，无行则插（唯一索引 (user_id, template_key) 兜底并发）。 */
async function upsertTruth(
  userId: number,
  templateKey: string,
  patch: { subscribed: boolean; last_errcode: number | null; last_reason: string | null; source: WxTruthSource },
): Promise<void> {
  const cols = {
    subscribed: patch.subscribed,
    last_errcode: patch.last_errcode,
    last_reason: patch.last_reason,
    source: patch.source,
    updated_at: now(),
  }
  const changed = await WxSubs.query().where('user_id', userId).where('template_key', templateKey).update(cols)
  if (Number(changed ?? 0) > 0) return
  try {
    await WxSubs.create({ user_id: userId, template_key: templateKey, created_at: now(), ...cols })
  } catch (e) {
    // 并发下唯一索引撞车＝对方刚写了同一 (user, 模板) 的真值，本次写入语义已被覆盖，无需重试
    logger.debug({ err: e, userId, templateKey }, '[wxSubscription] 真值 upsert 撞唯一索引，丢弃本次写入')
  }
}

/**
 * 真发结果落真值（wechat.ts 发送后调用）。
 * userId 缺失（进程内直调、无收件人上下文）或 errcode 不能定论 → 静默不写。
 */
export async function recordSendTruth(p: {
  userId?: number | null
  templateKey: string
  errcode: number
  reason?: string | null
}): Promise<void> {
  if (!p.userId) return
  const subscribed = TRUTH_BY_ERRCODE[p.errcode]
  if (subscribed === undefined) return
  await upsertTruth(p.userId, p.templateKey, {
    subscribed,
    last_errcode: p.errcode,
    last_reason: p.reason ? String(p.reason).slice(0, 255) : null,
    source: 'send',
  })
}

/**
 * 客户端订阅/绑定成功上报：把本次发起的模板 ID 集合记为已订，返回命中的 canon 键。
 * 未知 ID 忽略（不凭空造行）——真值只挂 canon 键，模板 ID 换号即失配，不落库第二份 ID。
 */
export async function markSubscribedByTplIds(
  userId: number,
  tplIds: string[],
  source: WxTruthSource = 'subscribe_report',
  reason: string | null = null,
): Promise<string[]> {
  const keys: string[] = []
  for (const id of tplIds || []) {
    const key = await wxTemplateKeyOfId(String(id))
    if (!key) {
      logger.warn({ userId, tplId: String(id).slice(0, 8) }, '[wxSubscription] 上报的模板 ID 未在 canon 登记，忽略')
      continue
    }
    if (keys.includes(key)) continue
    keys.push(key)
    await upsertTruth(userId, key, { subscribed: true, last_errcode: null, last_reason: reason, source })
  }
  return keys
}

/**
  * fail 证据签名集（自愈补丁）：
 * 对已订条重复发起时微信回调走 fail（入参须为未订条），success 上报永不到达 ⇒ 真值与微信侧卡死。
 * errMsg 命中本集 ⇒ 该发起集合是「已订阅被拒」⇒ 整集合转已订（弱肯定，真发 50001 照样能证伪翻回）。
 * 文案非契约：未命中一律零落库、只留日志（PM2 grep 取真文案迭代签名集）。
 */
const SUBSCRIBED_SIG_PATTERNS: RegExp[] = [
  /已订阅/,
  /has\s+accepted/i,
  /already\s+(?:subscrib|accept)/i,
  /no\s+template\s+message\s+can\s+be\s+shown/i, //  老板真机 PM2 实采：发起集合无可展示订阅项＝全已订
]

/** fail 证据上报：命中签名才转已订（reason 记 fail: 前缀留痕），未命中零落库。 */
export async function markSubscribedByFailReport(
  userId: number,
  tplIds: string[],
  failErrmsg: string,
): Promise<string[]> {
  const msg = String(failErrmsg ?? '')
  if (!SUBSCRIBED_SIG_PATTERNS.some((re) => re.test(msg))) {
    logger.warn({ userId, failErrmsg: msg.slice(0, 500) }, '[wxSubscription] 订阅fail证据未命中已订阅签名，零落库')
    return []
  }
  logger.info({ userId, failErrmsg: msg.slice(0, 500) }, '[wxSubscription] 订阅fail证据命中已订阅签名，集合转已订')
  return markSubscribedByTplIds(userId, tplIds, 'subscribe_report', `fail:${msg.slice(0, 240)}`)
}

/** 该用户尚未订阅的模板 ID（授权条显隐与「发起哪些条」的唯一判据；顺序按 canon 登记）。 */
export async function pendingTemplateIds(userId: number): Promise<string[]> {
  const rows = await WxSubs.query().where('user_id', userId).where('subscribed', 1).select('template_key')
  const subscribedSet = new Set(rows.map((r) => String(r.template_key)))
  return (await configuredWxTemplates()).filter((t) => !subscribedSet.has(t.key)).map((t) => t.templateId)
}
