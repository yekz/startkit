// server/app/tasks/task_escalate.task.ts
// schedule：'0 22 * * *' + lock: true（防重叠执行）
// 适配：id 为自增主键恒合法；模板 find 用 try/catch 容错（缺失按默认 4h）；
//       bosses 查 members 店主档 active 行；升级通知落库通知中心（cron 异步外发）。
//
// 优化：Lucid preload 替代循环外 whereIn + Map 分组：
// Teams.query().preload('taskInstances', ...).preload('members', ...) —— 2 条 preload 取代独立查询与分组。
import { Task, type TaskOptions } from '@outloud/adonis-scheduler'
import logger from '@adonisjs/core/services/logger'
import lucidDb from '@adonisjs/lucid/services/db'
import Teams from '../models/Teams.js'
import TaskInstances from '../models/TaskInstances.js'
import Members from '../models/Members.js'
import { OWNER_ROLE_ID } from '../services/lib/member-identity.js'
import { createNotification } from '../services/notification.js'
import { taskEscalateEnabled } from '../services/ConfigService.js'
import { now, actorNameOf } from '../services/util.js'
import { today, cronAudit } from './_utils.js'
import { isOverdue } from './task-helpers.js'

export default class TaskEscalateTask extends Task {
  static override options: TaskOptions = {
    schedule: '0 22 * * *',
    lock: true,
  }

  async run(): Promise<void> {
    const t = today()
    const results: Array<Record<string, unknown>> = []

    // ── Lucid preload 替代循环外 whereIn + Map 分组 ──
    let teams: Teams[]
    try {
      teams = await Teams.query()
        .where('status', 'active')
        .preload('taskInstances', (q) =>
          q.where('due_at', '<=', now()).where('origin', '!=', 'punch').preload('taskTemplate'),
        )
        .preload('members', (q) =>
          q.where('status', 'active').where('role_id', OWNER_ROLE_ID),
        )
    } catch (e) {
      logger.warn('[cron] task_escalate：preload 预拉失败', e instanceof Error ? e.message : e)
      return undefined
    }

    for (const team of teams) {
      const instances = (team.taskInstances as TaskInstances[]) || []
      const bosses = (team.members as Members[]) || []

      // 责任人姓名（通知文案审计方案一：boss 收到升级通知要知道该催谁；
      // TaskInstances 未声明 assignee 关系无法 preload → 循环外 whereIn 一把查）
      const assigneeIds = [...new Set(instances.map((it) => it.assignee_id).filter((x): x is number => x != null))]
      const assigneeName = new Map<number, string>()
      if (assigneeIds.length) {
        for (const u of await Members.query().whereIn('id', assigneeIds)) {
          assigneeName.set(Number(u.id), actorNameOf(u))
        }
      }

      let escalated = 0
      let overdueOnly = 0
      for (const it of instances) {
        if (it.status !== 'pending' && it.status !== 'rejected') continue
        if (it.escalated_at) continue
        // preload('taskTemplate') 已预加载关联模型；已 preload 则直接从内存取不发额外查询
        const tpl = it.template_id != null ? await it.taskTemplate : null
        const deadlineHours = tpl?.deadline_hours || 4
        if (!isOverdue(it.due_at, deadlineHours, now())) continue

        // ── D3：逾期事件与升级解耦 ──
        // task.escalate_enabled=false（默认）时不置 escalated、不发通知、不写 cronAudit，只计 overdue_only。
        // （唯一消费方 PointsListener 同批删除）；升级分支保持原逻辑完全不变（开关可逆）。
        if (!(await taskEscalateEnabled(team.id))) {
          overdueOnly += 1
          continue
        }

        // ── 升级写入 = 事务 + 行锁复检（AUD2-P0-3 批 3b）──
        // 上方所有判定读的是 run 开跑时的 preload 快照，并发的另一个 run（或店员此刻手动完成/驳回）
        // 不在快照里 → 直接 save 会把已完成的僵尸任务复活成 escalated，并重复发通知。
        // 锁内复检未通过即跳过（他方已处理），通知留到 commit 之后（原扣分 emit 已随积分域  下线）。
        const escalatedRow = await lucidDb.transaction(async (tx) => {
          const cur = await TaskInstances.query({ client: tx as never })
            .where('id', it.id).where('team_id', team.id).forUpdate().first()
          if (!cur || cur.deleted_at) return null
          if (cur.status !== 'pending' && cur.status !== 'rejected') return null
          if (cur.escalated_at) return null
          const ts = now()
          const before = { status: cur.status, escalated_at: cur.escalated_at }
          const note = `超时未完成（超 ${deadlineHours}h）`
          cur.merge({ status: 'escalated', escalated_at: ts, note })
          cur.useTransaction(tx as never)
          await cur.save()
          await cronAudit(team.id, 'cron.task_escalate', 'task_instances', cur.id, before, {
            status: 'escalated',
            escalated_at: ts,
            note,
          }, tx)
          return { row: cur, ts }
        })
        if (!escalatedRow) continue
        const { row: inst } = escalatedRow

        // 升级通知落库通知中心（每人一条，channels=feishu + wechat 双发声明）
        //  bosses 全员通知，不设模板配置门控
// 微信通道统一声明，可用性由 sender 裁决； task_escalate 由
        // 「任务待办提醒」模板覆盖（canon 登记）
        //  补「责任人 + 截止时刻」——店主的下一步行动是催责任人，
        // deadline 让店主可判断紧急度。
        const who = inst.assignee_id != null ? (assigneeName.get(inst.assignee_id) || `用户#${inst.assignee_id}`) : ''
        const deadlineCn = inst.due_at ? String(inst.due_at).slice(5, 16) : ''
        // 外发 time 槽位口径：微信 time* 硬约束「日期＋时刻」整串，`MM-DD HH:mm` 形态过不去
        //（原样透传 `MM-DD HH:mm` 会被判格式非法、整条 failed 白耗重试）
        const deadlineFull = inst.due_at ? String(inst.due_at).replace('T', ' ').slice(0, 16) : ''
        const detail = [who ? `责任人 ${who}` : '', deadlineCn ? `截止 ${deadlineCn}` : ''].filter(Boolean).join('，')
        for (const b of bosses) {
          if (!b.id) continue
          await createNotification({
            userId: Number(b.id),
            teamId: team.id,
            notifyType: 'task_escalate',
            title: '任务超时升级',
            content: `${inst.name || '任务'}${detail ? `（${detail}）` : ''}超时未完成，已升级`,
            page: `pages/task-detail/index?instance_id=${inst.id}&team_id=${team.id}`,
            data: {
              thing1: { value: (inst.name || '任务').slice(0, 20) },
              thing2: { value: '超时未完成，已升级' },
              ...(deadlineFull ? { time3: { value: deadlineFull } } : {}),
              date3: { value: t },
            },
            channels: ['feishu', 'wechat'],
          })
        }

        // 升级主链路本身不变（置 escalated + 通知 owner 照旧）。
        escalated += 1
      }
      results.push({ team_id: team.id, escalated, overdue_only: overdueOnly })
    }
    const result = { date: t, results }
    logger.info(`[cron] task_escalate done ${JSON.stringify(result)}`)
    return undefined
  }
}
