// server/app/services/ask-context.ts
// AI 问答领域上下文构建器：从店铺数据库拉取指定领域数据 → JSON 字符串
// 查询走 Lucid ORM，跨店聚合通过 teamIds 白名单实现

import TaskInstances from '../models/TaskInstances.js'
import Teams from '../models/Teams.js'
import ApprovalTasks from '../models/ApprovalTasks.js'
import { listMembers } from './member-resolution.js'
import type { DomainKey } from './ai-shared.js'
import { CAP } from './lib/limits.js'

/** Actor 类型（与 AiController 保持一致） */
type Actor = { id: number; openid: string }

/** 权限判断：拥有 task.manage 视为 admin/owner/manager。 */
function isAdminRole(ctx: { actor: Actor; perms?: string[] }): boolean {
  const perms = ctx.perms || []
  return perms.includes('task.manage')
}

/** 取今日日期 YYYY-MM-DD。 */
function today(): string {
  const d = new Date(Date.now() + 8 * 60 * 60 * 1000)
  return d.toISOString().slice(0, 10)
}

/** 加 N 天（东八区日历日；纯 UTC 日历运算，禁 Date 本地时区 setDate 与 toISOString 混算——会差一天）。 */
function addDays(dateStr: string, n: number): string {
  const [y = 0, m = 1, d = 1] = dateStr.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d))
  t.setUTCDate(t.getUTCDate() + n)
  return t.toISOString().slice(0, 10)
}

/** 中文星期字 → getUTCDay 值（0=日 … 6=六）。 */
const WEEKDAY_CHARS: Record<string, number> = { 日: 0, 天: 0, 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6 }

/**
  * 显式日期词解析：问题内「X月X日」/「X月X号」→ base 同年的该日（东八区）。
  * 口径与边界：
 *   · 只取 base 的年份，**不做跨年推断**——解析结果早于 base 时仍返回同年该日
  *     （问的是「已过去的那天」）；跨年推断不在此解析范围。
 *   · 无效日期（2月30日 / 13月1日 / 0日）不命中 → 返回 null，走调用方
 *     「无日期词 → 兜底今天」既有通路（不抛错、不静默改成别的日期）。
 *   · 校验方式：Date 对非法日月会**归一化溢出**（2月30日 → 3月2日），故构造后回读月/日，
 *     与输入不一致即判无效。
 */
function parseExplicitDate(question: string, base: string): string | null {
  const m = question.match(/(\d{1,2})月(\d{1,2})[日号]/)
  if (!m) return null
  const mo = Number(m[1])
  const day = Number(m[2])
  if (mo < 1 || mo > 12 || day < 1 || day > 31) return null
  const year = Number(base.slice(0, 4))
  const iso = `${year}-${String(mo).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const t = new Date(iso + 'T00:00:00Z')
  if (Number.isNaN(t.getTime())) return null
  // 溢出回读：Date 把 2月30日 归一化成 3月2日，此处必须与输入逐项相等才认
  if (t.getUTCMonth() + 1 !== mo || t.getUTCDate() !== day) return null
  return iso
}

/**
  * 问题内日期词解析：今天/今日/明天/明日/后天/大后天/昨天/昨日/
 * （上·下）周X·星期X·礼拜X / X月X日·X月X号
 * → 目标日期 YYYY-MM-DD（东八区）；无日期词返回 null（调用方兜底今天）。
 * 优先级：相对枚举词（今天/明天/…）> 显式日期（X月X日）> 周X 族；三者互不同现，顺序仅作确定性兜底。
 * 口径：「周X」= 今天起最近的 X（今天即 X 取今天）；「下X」= 最近的 X 再推一周，
 * 但周日属本周收尾——周日问「下周一~下周六」= 明天起的下周不加 7；「上X」= 过去方向最近的 X。
 */
export function parseQuestionDate(question: string, base: string): string | null {
  if (!question) return null
  if (/今天|今日|今晚/.test(question)) return base
  if (/大后天/.test(question)) return addDays(base, 3)
  if (/后天/.test(question)) return addDays(base, 2)
  if (/昨天|昨日/.test(question)) return addDays(base, -1)
  if (/明天|明日/.test(question)) return addDays(base, 1)
  // 显式日期「X月X日」优先于周X族（相对枚举词仍最优先；三者互不同现）
  const explicit = parseExplicitDate(question, base)
  if (explicit) return explicit
  const m = question.match(/(下|上)?(?:周|星期|礼拜)([一二三四五六日天])/)
  if (!m) return null
  const target = WEEKDAY_CHARS[m[2] ?? ''] ?? 0
  const baseDay = new Date(base + 'T00:00:00Z').getUTCDay()
  if (m[1] === '上') {
    let past = (baseDay - target + 7) % 7
    if (past === 0) past = 7
    return addDays(base, -past)
  }
  const diff = (target - baseDay + 7) % 7
  if (m[1] === '下') {
    if (baseDay === 0 && target !== 0) return addDays(base, diff)
    return addDays(base, diff + 7)
  }
  return addDays(base, diff)
}



/** 成员名映射：team_id → Map<member_id, display_name>。展示名长在成员行上，一次单表读即得。 */
async function memberNameMap(teamId: number): Promise<Map<number, string>> {
  const rows = await listMembers(teamId, { limit: 200 })

  const map = new Map<number, string>()
  for (const r of rows) {
    map.set(Number(r.id), r.display_name || r.nickname || r.openid || String(r.id))
  }
  return map
}

/** 单店：任务上下文。 */
async function buildTaskContext(teamId: number, ctx: { actor: Actor; perms?: string[] }): Promise<string> {
  let rows = await TaskInstances.query()
    .where('team_id', teamId)
    .whereNot('origin', 'punch')
    .limit(CAP.TEAM_LIST)
    .exec()

  if (!isAdminRole(ctx)) {
    rows = rows.filter((it) => {
      const assigneeIds: number[] = it.assignee_ids ? JSON.parse(it.assignee_ids) : it.assignee_id != null ? [it.assignee_id] : []
      return assigneeIds.includes(ctx.actor.id) || it.creator_id === ctx.actor.id
    })
  }

  const nameMap = await memberNameMap(teamId)
  const d = today()
  const pending = rows.filter((it) => it.status === 'pending' || it.status === 'rejected')
  const overdue = pending.filter((it) => it.due_at && String(it.due_at).slice(0, 10) < d)

  return JSON.stringify({
    today: d,
    pending_count: pending.length,
    overdue_count: overdue.length,
    tasks: pending.slice(0, 20).map((it) => {
      const assigneeIds: number[] = it.assignee_ids ? JSON.parse(it.assignee_ids) : it.assignee_id != null ? [it.assignee_id] : []
      const names = assigneeIds.map((id) => nameMap.get(id) || String(id))
      return {
        id: it.id,
        name: it.name,
        due: String(it.due_at || '').slice(0, 10),
        status: it.status,
        priority: it.priority,
        assignee: names.join('/'),
      }
    }),
  })
}




/** 单店：审批上下文（随 #8 排班组删除：`business_type` 三型 leave/expense/swap 聚合腿与旧存量差集兜底随表退役，只余 `approval_tasks` 通用待审）。 */
async function buildApprovalContext(teamId: number): Promise<string> {
  const nameMap = await memberNameMap(teamId)

  const tasks = await ApprovalTasks.query()
    .where('team_id', teamId)
    .where('status', 'pending')
    .where((q) => {
      q.whereNull('kind').orWhere('kind', 'approval')
    })
    .orderBy('node_seq', 'asc')
    .limit(CAP.TASK_PAGE)
    .exec()

  const items: Array<Record<string, unknown>> = []
  for (const t of tasks) {
    items.push({
      id: t.id,
      kind: t.kind || 'approval',
      applicant: t.approver_id != null ? nameMap.get(t.approver_id) || String(t.approver_id) : '',
      node_seq: t.node_seq,
      business_type: t.business_type,
    })
  }

  return JSON.stringify({ pending_count: items.length, items })
}

type Builder = (teamId: number, ctx: { actor: Actor; perms?: string[]; question?: string }) => Promise<string>

/** 【 随售后域删除】原 buildAftersaleContext（售后状态计数 + 近期 20 单）移除。 */

/** 【 随瑕疵域删除】原 buildDefectContext（瑕疵总数 + following 计数 + 近期 20 单）移除。 */

/** 【 随积分域整域删除】原 buildPointsContext（当月余额矩阵 + 扣分流水 20 条）移除。 */





/** 构建器注册表（按领域）。 */
const BUILDERS: Record<string, Builder> = {
  task: (teamId, ctx) => buildTaskContext(teamId, ctx),
  approval: buildApprovalContext,
}

/**
 * 跨店聚合上下文构造。
 * 显式店 → 单店构建；null（全局）→ 对 teamIds 逐店构建再合并。
 * @param teamId 显式店 id；null = 全局聚合
 * @param teamIds 全局模式下的可见店 id 列表
 * @param domain 领域 key
 * @param ctx actor + perms
 */
export async function buildDomainContext(
  teamId: number | null,
  teamIds: number[],
  domain: DomainKey,
  ctx: { actor: Actor; perms?: string[]; question?: string },
): Promise<string | null> {
  const builder = BUILDERS[domain]
  if (!builder) return null

  if (teamId != null) {
    return builder(teamId, ctx)
  }

  // 全局聚合
  const ids = [...new Set(teamIds.filter(Boolean))]
  if (!ids.length) return null

  const teams = await Teams.query().whereIn('id', ids).limit(CAP.TEAM_BATCH).exec()
  const nameMap = new Map<number, string>()
  for (const s of teams) nameMap.set(s.id, s.name)

  const parts = await Promise.all(
    ids.map(async (sid) => {
      try {
        const c = await builder(sid, ctx)
        return { team_id: sid, team_name: nameMap.get(sid) || String(sid), data: JSON.parse(c) }
      } catch {
        return null
      }
    }),
  )

  const entries = parts.filter((p): p is NonNullable<typeof p> => p !== null && p.data != null)
  if (!entries.length) return null

  return JSON.stringify({
    scope: '全部可见店铺',
    team_count: entries.length,
    team_ids: entries.map((e) => e.team_id),
    teams: entries,
  })
}

/**
 * 组装 ai.ask 的完整 prompt。
 * @param opts.context 领域上下文 JSON 字符串；null = 闲聊分支（不注入业务数据）
 * @param opts.question 用户问题
 */
export function buildAskPrompt(opts: { context: string | null; question: string }): string {
  const { context, question } = opts
  if (context == null) {
    // other / 闲聊：不注入业务数据
    return (
      '你是连锁店铺智能助手「小明」。用户的问题与店铺业务无关或属于闲聊，请简短友好地回应，' +
      '并引导用户询问店铺相关的事情（任务待办、审批）。' +
      `\n\n【用户问题】${question}`
    )
  }
  return (
    '你是连锁店铺智能助手「小明」。请只基于给定的店铺数据回答用户问题，不要编造不存在的人员或数据；' +
    '数据不足时明确说明。' +
    '当数据明确标注某项为空时，如实说明该状态为空，禁止编造人名或数据；' +
    '答案中提及具体单据时，请标注其所属店铺名称（数据里给出时）。' +
    '\n\n【店铺数据】\n' +
    context +
    `\n\n【用户问题】${question}`
  )
}
