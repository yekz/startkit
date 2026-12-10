//
// 设计要点：
//   2. 应用层内存聚合——对齐 ReportAggregateService 既定惯例；`task_instances.assignee_ids`
//      为 JSON 文本列，个人维度无法在 SQL 层 GROUP BY，必须展开。
//   3. 显式截断告警——上限一律取具名常量，超限置 truncated=true 并落进返回体 warnings，
//   4. 分母为 0 一律返回 null（非 0）——0 会被误读为"零异常"，null 才表示"无数据"。
import Members from '../models/Members.js'
import TaskInstances from '../models/TaskInstances.js'
import { isCompleted, assigneeIdsOf } from './TaskService.js'

// ── 扫描上限（超限置 truncated=true 并告警，绝不静默截断）──
const TASK_SCAN_LIMIT = 5000

/** 可请求的聚合分块 */
export type AuditSection = 'tasks' | 'operations'
export const ALL_SECTIONS: AuditSection[] = ['tasks', 'operations']

// ── 类型契约（与前端 AuditMonthlyView.vue 镜像结构一一对应）──

export interface TaskUserRow {
  user_id: number
  user_name: string
  assigned: number
  completed: number
  completion_rate: number | null
  pending_verify: number
  overdue_completed: number
  overdue_rate: number | null
  rejected_times: number
  early_completed: number
  countersign_assigned: number
}

export interface TaskModeRow {
  mode: 1 | 2
  mode_label: string
  total: number
  completed: number
  completion_rate: number | null
}

export interface TaskTeamRow {
  total: number
  completed: number
  completion_rate: number | null
  pending_verify: number
  escalated: number
  early_completed: number
  rejected_tasks: number
  avg_overdue_hours: number | null
  by_mode: TaskModeRow[]
  by_priority: Array<{ priority: string; total: number; completed: number }>
  no_due_at: number
}

export interface TasksSection {
  month: string
  by_user: TaskUserRow[]
  team: TaskTeamRow
  cross_check: { completed_in_month: number }
  truncated: boolean
}

export interface OperationsSection {
  member_count: number
  anomaly_total: number
  task_rejected_count: number
  task_escalated_count: number
  truncated: boolean
}

export interface MonthlyReport {
  month: string
  /** 单店 = 店铺 ID；多店聚合 = 0（聚合范围看 team_scope） */
  team_id: number
  /** ：全部店铺支持——single = 单店，all = 可见店聚合（需求） */
  team_scope: 'single' | 'all'
  generated_at: string
  truncated: boolean
  warnings: string[]
  operations: OperationsSection | null
  tasks: TasksSection | null
}

// ── 工具函数 ─────────────────────────────────────────────

/** 比率：分母为 0 → null（不返回 0，避免"零异常"误读）。保留 1 位小数百分比。 */
function ratio(num: number, den: number): number | null {
  if (!den) return null
  return Math.round((num / den) * 1000) / 10
}

/** 月份 → { from, to, days }（东八区自然月，不涉时区换算：纯字符串月历运算） */
export function monthRange(month: string): { from: string; to: string; days: number } {
  const [y = 0, m = 1] = month.split('-').map(Number)
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return {
    from: `${month}-01`,
    to: `${month}-${String(days).padStart(2, '0')}`,
    days,
  }
}

/** 东八区时间戳（DB 存的 'YYYY-MM-DD HH:mm:ss' 为东八区墙钟，须显式带偏移解析） */
function tsOf(v: string | null | undefined): number | null {
  if (!v) return null
  const ms = Date.parse(String(v).replace(' ', 'T') + '+08:00')
  return Number.isFinite(ms) ? ms : null
}

/** 东八区 'YYYY-MM-DD HH:mm:ss'（出参时间戳；统一 @app/common 东八区语义） */
function east8Now(): string {
  return new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')
}

function displayName(u: { display_name?: string | null; nickname?: string | null } | null | undefined, uid: number): string {
  return u?.display_name || u?.nickname || `用户${uid}`
}

// ── 分块一 · 考勤 ────────────────────────────────────────

// ── 分块三 · 任务 ────────────────────────────────────────

function emptyTaskUserRow(user_id: number, user_name: string): TaskUserRow {
  return {
    user_id,
    user_name,
    assigned: 0,
    completed: 0,
    completion_rate: null,
    pending_verify: 0,
    overdue_completed: 0,
    overdue_rate: null,
    rejected_times: 0,
    early_completed: 0,
    countersign_assigned: 0,
  }
}

/**
  * 任务聚合。
 * 归属月 = due_at 所在月（"本月该干完的活"）；cross_check 另出 completed_at 视角。
 * 个人维度需展开 assignee_ids（JSON 文本列，无法 SQL GROUP BY）。
 */
export async function tasksSection(teamIds: number[], month: string): Promise<TasksSection> {
  const { from, to } = monthRange(month)
  const rows = await TaskInstances.query()
    .whereIn('team_id', teamIds)
    .where('due_at', '>=', `${from} 00:00:00`)
    .where('due_at', '<=', `${to} 23:59:59`)
    .limit(TASK_SCAN_LIMIT)
  const truncated = rows.length >= TASK_SCAN_LIMIT

  const byUser = new Map<number, TaskUserRow>()
  const modeMap = new Map<1 | 2, { total: number; completed: number }>()
  const prioMap = new Map<string, { total: number; completed: number }>()
  let escalated = 0
  let earlyCompleted = 0
  let rejectedTasks = 0
  let teamTotal = 0
  let teamCompleted = 0
  let pendingVerify = 0
  let overdueHoursSum = 0
  let overdueHoursCount = 0

  for (const t of rows) {
    // 已关闭任务退出月报口径（与日报 statsTasks 同口径）：
    // 关闭 = 这条不做了，计入总量会让完成率随关闭数下降。存量 escalated 仍计入（D4 保留人工处置）。
    if (t.status === 'closed') continue
    const done = isCompleted(t)
    const mode: 1 | 2 = t.mode === 1 ? 1 : 2
    const prio = t.priority || 'P3'

    // ── 店铺维度 ──
    teamTotal += 1
    if (done) teamCompleted += 1
    if (t.status === 'submitted') pendingVerify += 1
    if (t.status === 'escalated') escalated += 1
    if (t.early_completed) earlyCompleted += 1
    if (Number(t.reject_count) > 0) rejectedTasks += 1

    const m = modeMap.get(mode) || { total: 0, completed: 0 }
    m.total += 1
    if (done) m.completed += 1
    modeMap.set(mode, m)

    const pm = prioMap.get(prio) || { total: 0, completed: 0 }
    pm.total += 1
    if (done) pm.completed += 1
    prioMap.set(prio, pm)

    if (t.completion_nature === 'overdue') {
      const due = tsOf(t.due_at)
      const doneAt = tsOf(t.completed_at)
      if (due != null && doneAt != null) {
        overdueHoursSum += (doneAt - due) / 3600000
        overdueHoursCount += 1
      }
    }

    // ── 个人维度（展开 assignee_ids）──
    const ids = assigneeIdsOf(t)
    for (const uid of ids) {
      let r = byUser.get(uid)
      if (!r) {
        r = emptyTaskUserRow(uid, `用户${uid}`) // 姓名在下方花名册阶段回填
        byUser.set(uid, r)
      }
      r.assigned += 1
      if (done) r.completed += 1
      if (t.status === 'submitted') r.pending_verify += 1
      if (t.completion_nature === 'overdue') r.overdue_completed += 1
      r.rejected_times += Number(t.reject_count) || 0
      if (t.early_completed) r.early_completed += 1
      if (mode === 1) r.countersign_assigned += 1
    }
  }

  for (const r of byUser.values()) {
    r.completion_rate = ratio(r.completed, r.assigned)
    r.overdue_rate = ratio(r.overdue_completed, r.completed) // 分母 = 完成数，非分配数
  }

  // 姓名回填：花名册 ∪ 任务分配人（避免离职/调店者数据凭空消失）
  const rosterIds = [...byUser.keys()]
  await fillUserNames(byUser, rosterIds)
  const by_user = [...byUser.values()].sort((a, b) => (b.overdue_rate ?? -1) - (a.overdue_rate ?? -1))

  // completed_at 视角交叉核对（逾期任务可能落在下月完成）
  const completedInMonth = await TaskInstances.query()
    .whereIn('team_id', teamIds)
    .where('completed_at', '>=', `${from} 00:00:00`)
    .where('completed_at', '<=', `${to} 23:59:59`)
    .limit(TASK_SCAN_LIMIT)

  // 无截止时间桶：due_at IS NULL 的行被上面的区间查询排除，单独按 created_at 归属月统计。
  // 口径：单列展示，不进完成率分母——无截止时间谈不上“超时”。
  const noDueAt = await TaskInstances.query()
    .whereIn('team_id', teamIds)
    .whereNull('due_at')
    .whereNot('status', 'closed')
    .where('created_at', '>=', `${from} 00:00:00`)
    .where('created_at', '<=', `${to} 23:59:59`)
    .whereNull('deleted_at')
    .count('* as total')
  // Lucid 聚合别名落 $extras（对齐 TaskService/PointsService 惯例），非模型列
  const noDueAtCount = Number(noDueAt[0]?.$extras?.total ?? 0)

  const by_mode: TaskModeRow[] = ([1, 2] as const)
    .map((mode) => {
      const v = modeMap.get(mode) || { total: 0, completed: 0 }
      return {
        mode,
        mode_label: mode === 1 ? '会签' : '或签',
        total: v.total,
        completed: v.completed,
        completion_rate: ratio(v.completed, v.total),
      }
    })

  return {
    month,
    by_user,
    team: {
      total: teamTotal,
      completed: teamCompleted,
      completion_rate: ratio(teamCompleted, teamTotal),
      pending_verify: pendingVerify,
      escalated,
      early_completed: earlyCompleted,
      rejected_tasks: rejectedTasks,
      avg_overdue_hours: overdueHoursCount
        ? Math.round((overdueHoursSum / overdueHoursCount) * 10) / 10
        : null,
      by_mode,
      by_priority: [...prioMap.entries()]
        .map(([priority, v]) => ({ priority, total: v.total, completed: v.completed }))
        .sort((a, b) => a.priority.localeCompare(b.priority)),
      no_due_at: noDueAtCount,
    },
    cross_check: {
      completed_in_month: completedInMonth.filter((t) => isCompleted(t)).length,
    },
    truncated,
  }
}

/** 批量回填成员展示名（preload 风格：一次性查询，禁 N+1；人员列取值域＝members.id） */
async function fillUserNames(map: Map<number, TaskUserRow>, ids: number[]): Promise<void> {
  if (!ids.length) return
  const rows = await Members.query().whereIn('id', ids)
  for (const m of rows) {
    const r = map.get(Number(m.id))
    if (r) r.user_name = displayName(m, m.id)
  }
}

// ── 分块四 · 运营指标 ────────────────────────────────────

/**
  * 运营指标。
 * 依赖其余三块已算出的结论（对账差异 / 升级任务数等），由 monthlyReport 注入。
 */
export async function operationsSection(
  teamIds: number[],
  _month: string,
  deps: { taskRejected: number; taskEscalated: number; anomalyTotal: number },
): Promise<OperationsSection> {
  const members = await Members.query().whereIn('team_id', teamIds).where('status', 'active')
  const memberIds = new Set(members.map((m) => Number(m.id)).filter((x) => Number.isInteger(x) && x > 0))

  return {
    member_count: memberIds.size,
    anomaly_total: deps.anomalyTotal + deps.taskEscalated,
    task_rejected_count: deps.taskRejected,
    task_escalated_count: deps.taskEscalated,
    truncated: false,
  }
}

// ── 编排入口 ─────────────────────────────────────────────

/**
 * 随之删除，`AuditSection` 四值降三值。
 * @param teamIds 单店传 [id]；全部店铺传可见店 ID 数组。
 * @param sections 缺省 = 全量；operations 恒返回（顶部 KPI 需要）。
 */
export async function monthlyReport(
  teamIds: number[],
  month: string,
  sections: AuditSection[] = ALL_SECTIONS,
): Promise<MonthlyReport> {
  const want = (s: AuditSection) => sections.length === 0 || sections.includes(s)

  const tasks = want('tasks') ? await tasksSection(teamIds, month) : null

  const anomalyTotal = tasks ? tasks.team.escalated : 0

  const operations = await operationsSection(teamIds, month, {
    taskRejected: tasks?.team.rejected_tasks ?? 0,
    taskEscalated: tasks?.team.escalated ?? 0,
    anomalyTotal,
  })

  const warnings: string[] = []
  if (tasks?.truncated) warnings.push(`任务实例超过 ${TASK_SCAN_LIMIT} 行，任务统计不完整`)

  return {
    month,
    team_id: teamIds.length === 1 ? (teamIds[0] ?? 0) : 0,
    team_scope: teamIds.length === 1 ? 'single' : 'all',
    generated_at: east8Now(),
    truncated: Boolean(tasks?.truncated || operations.truncated),
    warnings,
    operations,
    tasks,
  }
}