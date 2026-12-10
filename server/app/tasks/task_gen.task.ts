// server/app/tasks/task_gen.task.ts
// schedule：'10 0 * * *' + lock: true（防重叠执行）
// 适配：
// - cycle_days / assignee_ids 为 JSON string 列 → matchesCycle 前先 parse，assignee_ids JSON.stringify([assignee])；
// - 角色绑定：角色直接长在成员行上（`members.role_id` → `roles.id`），一行只带一个角色、只属于一个租户；
// - 实例列对齐 Model：notified 写 false、deleted 显式 false、created_at/updated_at 补 now()。
import { Task, type TaskOptions } from '@outloud/adonis-scheduler'
import logger from '@adonisjs/core/services/logger'
import lucidDb from '@adonisjs/lucid/services/db'
import Teams from '../models/Teams.js'
import TaskTemplates from '../models/TaskTemplates.js'
import TaskInstances from '../models/TaskInstances.js'
import type Members from '../models/Members.js'
import { enumValues } from '../services/lib/canon-enums.js'
import { now, SYSTEM_ACTOR } from '../services/util.js'
import { syncAssignees } from '../services/TaskService.js'
import { today, addDays, cronAudit, parseIds } from './_utils.js'
import { matchesCycle, hasInstanceTodayFor, dueAt } from './task-helpers.js'
// 任务的人群腿一律读 `members`（身份行）。

type InstanceLike = Array<{ template_id: string | number; due_at?: string | null; target?: string; assignee_id?: string | number | null }>

/** cycle_days 是 JSON string 列（TaskService JSON.stringify 写入），parse 回数组供 matchesCycle 消费。 */
function cycleDaysOf(tpl: TaskTemplates): number[] {
  if (!tpl.cycle_days) return []
  try {
    const a: unknown = JSON.parse(tpl.cycle_days)
    return Array.isArray(a) ? (a as number[]) : []
  } catch {
    return []
  }
}

/** 本店持某角色的 active 成员（身份行主键集）。
 * 角色长在成员行上，故「该店该角色的人」＝本店身份行按 role_id 过滤，没有第二张授权表可查。
 * 预加载的本店身份行已在内存里 ⇒ 模板循环内零查库。 */
function roleMemberIdsCron(
  roleId: string | number | null | undefined,
  members: Members[],
): number[] {
  if (roleId == null || roleId === '') return []
  const wanted = Number(roleId)
  if (!Number.isFinite(wanted)) return []
  return (members || [])
    .filter((m) => m.status === 'active' && Number(m.role_id) === wanted)
    .map((m) => Number(m.id))
}

/** 模板 available_time (HH:mm) + 日期 → available_at datetime ISO. null = 不限。 */
function computeAvailableAt(dateStr: string, availableTime: string | null | undefined): string | null {
  if (!availableTime || typeof availableTime !== 'string') return null
  if (!/^\d{2}:\d{2}$/.test(availableTime)) return null
  const [hh, mm] = availableTime.split(':')
  return `${dateStr}T${hh}:${mm}:00+08:00`
}

/**
 * 生成任务实例（target=role 多人 / team 当天值班人 / fixed 单人）。
 * 主键为自增 id，无确定性业务键，故用查询预检 + create 做幂等，已存在返回 null。
 *
 * 概念收口：assignee 是「负责人数组 assigneeIds」——任务创建那一刻负责人就是具体的人。
 * target='store' 由调用方传本店 active 成员数组（teamMembers 预载）；
 *
 * 幂等预检从数组查，避免内部 whereLike+first() 重复查库。
 * existingInstances 必须由调用方在 Teams 行锁内重查后传入（锁外快照 = 并发双跑会重复生成）；
 * 本函数创建成功后把新行回填进该数组，同一 run 内后续模板也能看到它。 */
async function createTaskInstance(
  teamId: number,
  tpl: TaskTemplates,
  assigneeIds: number[],
  dateStr: string,
  target: string,
  existingInstances: TaskInstances[],
  tx: unknown,
): Promise<TaskInstances | null> {
  // 幂等预检：从锁内重查数组同步查（existingInstances 恒为持锁后的最新已提交态）
  const exists = existingInstances.find((it) => {
    if (it.template_id !== tpl.id) return false
    if (!it.due_at || !it.due_at.startsWith(dateStr)) return false
    if (target === 'store') return it.target === 'store'
    return it.assignee_id === (assigneeIds[0] ?? null)
  })
  if (exists) return null

  const instance = await TaskInstances.create({
    team_id: teamId,
    template_id: tpl.id,
    name: tpl.name,
    target,
    role_id: target === 'role' ? (tpl.role_id || null) : null,
    assignee_id: assigneeIds[0] ?? null,
    assignee_ids: JSON.stringify(assigneeIds),
    mode: tpl.mode === 1 ? 1 : 2,
    priority: enumValues('priority_level').includes(tpl.priority || '') ? tpl.priority : 'P2',
    // 继承模板的清单归属：模板创建的任务实例自动归到对应清单。
    // task_list_id 是整数列（canon `integer?` → number|null），直接透传，禁按字符串判定。
    task_list_id: tpl.task_list_id ?? null,
    origin: 'template',
    available_at: computeAvailableAt(dateStr, tpl.available_time),
    due_at: dueAt(dateStr, tpl.due_time),
    status: 'pending',
    reject_count: 0,
    notified: false,
    created_at: now(),
    updated_at: now(),
  }, { client: tx as never })
  await cronAudit(teamId, 'cron.task_gen', 'task_instances', instance.id, null, {
    template_id: instance.template_id,
    assignee_id: instance.assignee_id,
    assignee_ids: instance.assignee_ids,
    target,
    due_at: instance.due_at,
    assignee_resolved: assigneeIds.length > 0,
  }, tx)
  existingInstances.push(instance)
  return instance
}

export default class TaskGenTask extends Task {
  static override options: TaskOptions = {
    schedule: '10 0 * * *',
    lock: true,
  }

  async run(): Promise<void> {
    const t = today()

    // globalTemplates（scope=global，跨店共享）不属于任何 team 关系 → 独立 query
    const globalTemplates = await TaskTemplates.query().where('scope', 'global').where('enabled', true)

    // advance_days 硬上限 31（覆盖月任务场景：advance_days 最多提前一个月）
    const ALL_TEMPLATES_HINT: Array<{ advance_days?: number | null }> = []
    ALL_TEMPLATES_HINT.push(...globalTemplates)
    // 先只查本地模板 team_ids 算 maxAdv，避免全量 join
    const localOnly = await TaskTemplates.query().where('scope', 'store').where('enabled', true)
    ALL_TEMPLATES_HINT.push(...localOnly)
    const maxAdv = ALL_TEMPLATES_HINT.reduce((acc, tpl) => Math.max(acc, Number(tpl.advance_days) || 0), 0)
    const advCap = Math.min(maxAdv, 31) // 硬上限兜底
    // 幂等预检窗：[今日 00:00, 今日+maxAdv+1 天 00:00)
    // （whereLike 在 MySQL 上会加 COLLATE utf8_bin，与 utf8mb4 不兼容 → 用 due_at 半开区间替代日期前缀 LIKE）
    const windowEnd = `${addDays(t, advCap + 1)}T00:00:00+08:00`

    // orderBy('id')：并发 run 对店铺行的加锁顺序一致（交叉顺序 = 死锁窗口）
    const teams = await Teams.query()
      .where('status', 'active')
      .orderBy('id', 'asc')
      .preload('taskTemplates', (q) => q.where('enabled', true))
      .preload('members', (q) => q.where('status', 'active'))

    const results: Array<Record<string, unknown>> = []

    for (const team of teams) {
      const localTemplates = team.taskTemplates || []
      const templates = [...localTemplates, ...globalTemplates]
      const members = team.members || []
      // 本店 active 成员 id 集合（target='store' 的人群来源；取值域＝members.id）
      const memberIds = members.map((m) => Number(m.id))

      // ── 生成写入 = 店铺行锁 + 锁内重查幂等（AUD2-P0-3 批 3b）──
      // 幂等预检若读 run 开跑时预拉的实例数组，两个并发 run（worker 重启重叠 / 手动补跑 / 多实例部署）
      // 会各自「查无实例」并各建一条 → 同一（店, 模板, 日期）重复生成、负责人各一套。
      // 锁 Teams 行使同店生成串行化；实例窗口的幂等预检改在锁内重查（读到的是持锁后的最新已提交态）。
      let generated = 0
      let backfilled = 0
      await lucidDb.transaction(async (tx) => {
        await Teams.query({ client: tx as never }).where('id', team.id).forUpdate().first()
        const todayInstances = await TaskInstances.query({ client: tx as never })
          .where('team_id', team.id)
          .where('due_at', '>=', `${t}T00:00:00+08:00`)
          .where('due_at', '<', windowEnd)
        const instLike = todayInstances as unknown as InstanceLike

        for (const tpl of templates) {
          const adv = Math.min(Number(tpl.advance_days) || 0, 31)
          const target = tpl.target || 'fixed'

          // advance_days=N：遍历 dayOffset 0..N，逐日匹配 cycle_days
          // targetDate 是任务实例的 due_at 目标日期，不是 cron 运行日期
          for (let dayOffset = 0; dayOffset <= adv; dayOffset++) {
            const targetDate = addDays(t, dayOffset)
            if (!matchesCycle({ cycle_type: tpl.cycle_type, cycle_days: cycleDaysOf(tpl) }, targetDate)) continue

            if (target === 'role') {
              // 角色任务：该店该角色所有 active 成员各生成一条
              // 现状口径：数值列值直传 string 形参位（Map 键匹配按现运行时，消 any 仅收敛形状、零运行时改动）
              const roleUsers = roleMemberIdsCron(tpl.role_id, members)
              for (const uid of roleUsers) {
                if (hasInstanceTodayFor(instLike, tpl.id, targetDate, uid)) continue
                const inst = await createTaskInstance(team.id, tpl, [uid], targetDate, 'role', todayInstances, tx)
                if (inst) generated += 1
              }
            } else if (target === 'store') {
              // 店铺级模板 → 创建即固化本店 active 成员（任务创建那一刻负责人就是具体的人）。
              // 无在职成员 → 当天不生成（空指派会退化成一屏无人可做的任务，沿  同一实证）。
              // 幂等预检保持「模板+日期」维度（成员变动不导致重复生成）。
              const existing = todayInstances.find(
                (it) => it.template_id === tpl.id && it.target === 'store' && String(it.due_at ?? '').startsWith(targetDate),
              )
              if (existing) {
                // 自愈兜底：既有行是空指派、且本店现在有 active 成员 → 回填负责人。
                // assignee 非空一律不动——可能是手工指派。
                if (
                  existing.status === 'pending' &&
                  parseIds(existing.assignee_ids).length === 0 &&
                  memberIds.length > 0
                ) {
                  await syncAssignees(team.id, existing.id, memberIds, SYSTEM_ACTOR, tx)
                  backfilled += 1
                }
                continue
              }
              if (memberIds.length === 0) continue
              const inst = await createTaskInstance(team.id, tpl, memberIds, targetDate, 'store', todayInstances, tx)
              if (inst) generated += 1
            } else {
              // fixed：取 assignee_ids 中第一个在职成员
              const ids = parseIds(tpl.assignee_ids)
              const assignee = ids.find((uid) => members.some((m) => Number(m.id) === uid)) || null
              if (assignee == null) continue
              if (hasInstanceTodayFor(instLike, tpl.id, targetDate, assignee)) continue
              const inst = await createTaskInstance(team.id, tpl, [assignee], targetDate, 'fixed', todayInstances, tx)
              if (inst) generated += 1
            }
          }
        }
      })
      results.push({ team_id: team.id, templates: templates.length, generated, backfilled })
    }
    const result = { date: t, total_teams: teams.length, results }
    logger.info(`[cron] task_gen done ${JSON.stringify(result)}`)
    return undefined
  }
}
