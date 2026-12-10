// server/app/services/lib/ApprovalRemind.ts
// 统一审批通知模块：① 催办（approval.remind / leave.remind）
// ② 待审批提醒（approval_pending，待审批通知方案——提交/推进/重建后通知节点审批人）
//
// 本模块为催办唯一实现，`leave.remind` 与 `approval.remind` 两个入口均委托至此。
// 写入面：approval_tasks 的 reminded_at / remind_count；催办痕迹不得写进 comment 列
// （与审批意见同列会互相覆盖）。
//
// 依赖说明（与 FlowEngine 同风格）：表查询一律 rawQuery，规避 4 类业务表与 Lucid Model
// 属性命名策略（snake_case / camelCase）混用带来的 TS 报错。
//
//   `INITIATOR_COL`／`REMIND_LABEL`／`PENDING_LABEL` 空表、三枚上下文加载器
//   限流、落库通知、审计）原样保留 ⇒ 零注册 kind 下 `remindApproval` 一律 400。
//   新 kind 挂入时：① canon `data.capabilities.yaml` 加 domains.{kind}；② 本文件对应表加一枚；③ 补域上下文加载器。
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import ApprovalTasks from '../../models/ApprovalTasks.js'
import Users from '../../models/Users.js'
import { createNotification } from '../notification.js'
import { hasPermission } from '../../auth/rbac.js'
import { err, now, actorNameOf, type Actor } from '../util.js'
import { audit } from '../audit.js'
import { DateTime } from 'luxon'

/** 受支持的业务类型（与 approval_tasks.business_type 同域）；空集＝零注册 kind */
export const BUSINESS_TYPES: readonly string[] = []
export type BusinessType = string

/** 审批管理权限点（与 ApprovalCenterController 的按店按 kind 权限判定同口径） */
const APPROVAL_PERMS = ['approval.view', 'task.manage']

/** 单据类型 → 中文标签；空表（新 kind 挂入时登记） */
const REMIND_LABEL: Record<string, string> = {}

/** `resolveInitiatorId` 里 `SELECT col AS v` 的裸行形状 */
type VRow = { v: number | string | null }

/** 各业务表「发起人列」映射（4 类业务表字段异构，集中收口） */
const INITIATOR_COL: Record<string, [table: string, col: string]> = {}

/** 单据全部在 approval_tasks，不存在只存旧表的单据，故本映射为空。 */

export interface RemindResult {
  reminded: boolean
  notified: number
  remind_count: number
  throttled: boolean
}

/** 单据发起人 users.id */
async function resolveInitiatorId(businessType: string, businessId: number): Promise<number | null> {
  const spec = INITIATOR_COL[businessType]
  if (!spec) return null
  const [rows] = await db.rawQuery(
    `SELECT \`${spec[1]}\` AS v FROM \`${spec[0]}\` WHERE id = ? LIMIT 1`, [businessId],
  )
  const v = (rows as VRow[])[0]?.v
  return v == null ? null : Number(v)
}

/** 催办跳转页（小程序详情页；与 pages/approval onTap 同口径） */
function remindPage(businessType: string, businessId: number, teamId: number): string {
  return `pages/approval/detail?kind=${businessType}&id=${businessId}&team_id=${teamId}`
}

/** 催办权限：发起人 ∪ 审批管理权限 ∪ task.manage（并集，兼容 leave.remind 既有口径） */
async function canRemind(
  businessType: string, businessId: number, teamId: number, actor: Actor,
): Promise<boolean> {
  const initiatorId = await resolveInitiatorId(businessType, businessId)
  if (initiatorId === actor.id) return true
  // id 与 openid 双通道：admin-web 的 admin.me 把 users.id 塞进 user.openid
  const initiator = initiatorId != null ? await Users.find(initiatorId) : null
  if (initiator?.openid && initiator.openid === actor.openid) return true
  const ctxOf = { state: {}, auth_user: { id: actor.id } }
  for (const p of [...APPROVAL_PERMS, 'task.manage']) {
    if (await hasPermission(ctxOf, p, teamId)) return true
  }
  return false
}

// 新 kind 挂入时在此补该域上下文（保持「审批人决策第一信息」口径：谁、哪张单、关键数字）。

/**
 * 统一催办：向当前 pending 节点审批人推订阅消息 + 落库计数。
 * 微信通道未接入（模板 ID 占位）时 sendToOne 跳过推送，但计数照常落库——
 * 站内「已催办 N 次」不依赖微信，通道接通后无需改代码即自动生效。
 */
export async function remindApproval(
  businessType: string,
  businessId: number,
  teamId: number,
  actor: Actor,
  opts?: { auditAction?: string },
): Promise<RemindResult> {
  if (!BUSINESS_TYPES.includes(businessType as BusinessType)) {
    throw err.badRequest(`不支持的业务类型：${businessType}`)
  }
  if (!(await canRemind(businessType, businessId, teamId, actor))) {
    throw err.forbidden('无权催办该申请单')
  }

  const tasks = await ApprovalTasks.query()
    .where('business_type', businessType)
    .where('business_id', businessId)
    .where('team_id', teamId)
    .where('status', 'pending')
    .exec()

  if (!tasks.length) {
    // Phase D：旧表轨道下线后所有审批任务都在 approval_tasks；无 pending 说明单据已终态或不存在
    throw err.badRequest('该申请单无待审批节点')
  }

  const maxCount = () => Math.max(...tasks.map((t) => Number(t.remind_count ?? 0)))

  // 限流：任一 pending task 在 1h 内已催办过 → 不再推送（返回 throttled 而非报错）
  // 注意：reminded_at 由 Model 的 normalizeDateTime prepare 钩子落库为东八区裸串
  // `YYYY-MM-DD HH:mm:ss`（无时区），luxon 的 fromISO 只认 `T` 分隔会解析成 Invalid，
  // 必须用 fromSQL（专收 MySQL 裸串格式，且按本地时区解释与 _fmtEast8 一致）。
  const nowDt = DateTime.now()
  const throttleMs = await (await import('../ConfigService.js')).approvalRemindThrottleMs(teamId)
  let throttled = false
  for (const t of tasks) {
    if (!t.reminded_at) continue
    const last = DateTime.fromSQL(t.reminded_at)
    if (!last.isValid) continue
    if (nowDt.diff(last, 'milliseconds').milliseconds < throttleMs) {
      throttled = true
      break
    }
  }
  if (throttled) {
    return { reminded: false, notified: 0, remind_count: maxCount(), throttled: true }
  }

  // 推送：落库通知中心，由 cron 异步外发（本模块不做同步外发）
  // 催办上下文：leave 按「谁 哪天的什么假」组织通知文案
  const ctxContent = ''
  const ctxData: Record<string, { value: string }> = {}
  let notified = 0
  for (const t of tasks) {
    if (t.approver_id == null) continue
    await createNotification({
      userId: t.approver_id,
      teamId,
      notifyType: 'approval_remind',
      actorUserId: actor.id,
      title: `${REMIND_LABEL[businessType] || '审批'}催办提醒`,
      content: ctxContent
        ? `${ctxContent} · ${t.node_name || '待审批'} · 单号 #${businessId}`
        : `${t.node_name || '待审批'} · 单号 #${businessId}`,
      page: remindPage(businessType, businessId, teamId),
      data: {
        thing1: { value: `${REMIND_LABEL[businessType] || '审批'}催办提醒` },
        ...ctxData,
        thing2: { value: t.node_name || '待审批' },
        thing3: { value: `#${businessId}` },
      },
      channels: ['feishu', 'wechat'],
    })
    notified += 1
  }

  // 落库：催办次数 + 最近催办时间（无论推送是否成功）
  for (const t of tasks) {
    t.remind_count = Number(t.remind_count ?? 0) + 1
    t.reminded_at = nowDt.toISO()
    await t.save()
  }

  const remindCount = maxCount()
  await audit(
    { user_id: actor.id, team_id: teamId },
    opts?.auditAction || 'approval.remind',
    String(businessType), businessId, null,
    { remind_count: remindCount, notified, at: now() },
  )

  return { reminded: true, notified, remind_count: remindCount, throttled: false }
}

// ── ② 待审批提醒（approval_pending，待审批通知方案）────────────────
/** 单据类型 → 中文标签（approval_tasks.business_type 同域） */
/** 单据类型 → 中文标签；空表（新 kind 挂入时登记） */
const PENDING_LABEL: Record<string, string> = {}

/**
 * 通知「当前节点」审批人：有新的待审批任务。
 *
 * ⚠️ 当前节点口径：buildApprovalTasks 建链时**所有节点一次性建成 pending**（FlowEngine
 * 语义：advanceChain 按「首个 pending node_seq」推进），故「当前节点 = pending 任务中
 * node_seq 最小者」——与审批中心 current_node_seq 同口径（ApprovalCenterController 批量补链）。
 * 只通知当前节点：未来节点审批人在轮到自己时（前序节点通过）才被通知，不被建单骚扰。
 *
  * 接线纪律：
 * - **必须在事务 commit 后调用**——本函数按 approval_tasks 落库终态查询，
 *   事务内调用会在回滚时残留幻影通知；
 * - **查询式 + 终态 no-op**：驳回/末节点通过后链上无 pending → 自然零通知，
 *   故调用点可无条件接线（建单/推进/重建三类事件统一）；
 * - 同节点多任务（或签/转交）去重：每名审批人各一份，同一人不重复；
 * - 自身 try/catch 自兜：通知是尽力而为，绝不阻断审批主链路（对齐 NotifyListener 范式）；
 * - channels=['feishu'] 只落 pending 队列，cron notify_dispatch 异步外发（通知中心架构，零同步外发）。
 */
export async function notifyPendingNodes(params: {
  businessType: string; businessId: number; teamId: number;
}): Promise<void> {
  try {
    const tasks = await ApprovalTasks.query()
      .where('business_type', params.businessType)
      .where('business_id', params.businessId)
      .where('team_id', params.teamId)
      .where('status', 'pending')
      .where('kind', 'approval')
      .orderBy('node_seq', 'asc')
      .exec()
    if (!tasks.length) return
    // 当前节点 = 首个 pending 的 node_seq（与审批中心 current_node_seq 同口径）
    const currentSeq = Number(tasks[0]?.node_seq)
    const currentTasks = tasks.filter((t) => Number(t.node_seq) === currentSeq)
    const label = PENDING_LABEL[params.businessType] || '审批单'
    // 空注册面下 content 只带「提交人（若可反查）· 节点名 · 单号」。
    const ctxLine = ''
    const ctxData: Record<string, { value: string }> = {}
    // 提交人展示名（单据发起人反查；ctx 已覆盖时仅作 actorUserId 来源，不再拼 content）
    let submitterName = ''
    const initiatorId = await resolveInitiatorId(params.businessType, params.businessId)
    if (initiatorId != null) {
      const initiator = await Users.find(initiatorId)
      submitterName = actorNameOf(initiator)
    }
    const seen = new Set<number>()
    for (const t of currentTasks) {
      if (t.approver_id == null || seen.has(t.approver_id)) continue
      seen.add(t.approver_id)
      const prefix = ctxLine || (submitterName ? `${submitterName}提交` : '')
      await createNotification({
        userId: t.approver_id,
        teamId: params.teamId,
        notifyType: 'approval_pending',
        actorUserId: initiatorId,
        title: `${label}待审批`,
        content: `${prefix ? `${prefix} · ` : ''}${t.node_name || '待审批'} · 单号 #${params.businessId}`,
        page: remindPage(params.businessType, params.businessId, params.teamId),
        data: {
          biz: { value: label },
          node: { value: t.node_name || '待审批' },
          thing3: { value: `#${params.businessId}` },
          ...ctxData,
          ...(prefix && !ctxLine ? { submitter: { value: submitterName } } : {}),
        },
        channels: ['feishu', 'wechat'],
      })
    }
  } catch (e) {
    // 不吞信号：留 error 日志但不向调用方抛错
    logger.error({ err: e, businessType: params.businessType, businessId: params.businessId }, '[approval_pending] 待审批通知落库失败')
  }
}
