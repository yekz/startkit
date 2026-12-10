// server/app/tasks/task_remind.task.ts
// schedule：'*/30 * * * *' + lock: true（防重叠执行）
// 适配：notified 是 bool 列（canon task_instances.notified）——false=未通知，成功置 true；
//       发送时刻由 cronAudit 留痕；收件人 user_id 为整数列；Schedules 仅取已发布（published_at）。
//  提醒落库通知中心（createNotification，channels 按「能发全发」组）。
// 微信通道可用性判据 = wechatNotifyReady('task_remind')——真值单源在 canon 模板登记 +
//   canon.d/config.yaml，环境变量与微信通知链路无关。
//   time3 为「日期＋时刻」形态（微信 time 槽位硬约束），站内/飞书显示更完整。
import { Task, type TaskOptions } from '@outloud/adonis-scheduler'
import logger from '@adonisjs/core/services/logger'
import Teams from '../models/Teams.js'
import TaskInstances from '../models/TaskInstances.js'
import { createNotification } from '../services/notification.js'
import { wechatNotifyReady } from '../services/wechat.js'
import { tplConfigured as feishuConfigured } from '../services/notify.js'
import { now } from '../services/util.js'
import { today, addDays, cronAudit, parseIds } from './_utils.js'

/** 目标外发通道；空=仅站内 */
async function resolveChannels(): Promise<Array<'feishu' | 'wechat'>> {
  const channels: ('feishu' | 'wechat')[] = []
  try {
    if (await feishuConfigured(null)) channels.push('feishu')
  } catch (e) { logger.debug({ err: e }, '[task_remind] feishu 凭证缺失，该通道视为不可用') }
  if (await wechatNotifyReady('task_remind')) channels.push('wechat')
  return channels
}

/** 到期时刻展示口径：ISO +08:00 → `YYYY-MM-DD HH:mm`（站内/飞书可读，微信 time 槽位出口再格式化为中文）。 */
function dueMinute(dueAt: string | null): string {
  return String(dueAt ?? '').replace('T', ' ').slice(0, 16)
}


export default class TaskRemindTask extends Task {
  static override options: TaskOptions = {
    schedule: '*/30 * * * *',
    lock: true,
  }

  async run(): Promise<void> {
    const t = today()
    const results: Array<Record<string, unknown>> = []
// 不再以模板未配置整体跳过——提醒恒落站内通知中心，channels 按可用通道组
    const channels = await resolveChannels()

    const nowMs = Date.now()

    // ── Lucid preload 替代循环外 whereIn + Map 分组 ──
    let teams: Teams[]
    try {
      teams = await Teams.query()
        .where('status', 'active')
        .preload('taskInstances', (q) => {
          // whereLike 在 MySQL 上会加 COLLATE utf8_bin，与 utf8mb4 不兼容
          const nextDay = addDays(t, 1)
          return q
            .where('due_at', '>=', `${t}T00:00:00+08:00`)
            .where('due_at', '<', `${nextDay}T00:00:00+08:00`)
        })
    } catch (e) {
      logger.warn('[cron] task_remind：preload 预拉失败', e instanceof Error ? e.message : e)
      return undefined
    }

    for (const team of teams) {
      const instances = (team.taskInstances as TaskInstances[]) || []
      // 待提醒：未通知 + 状态 pending/rejected + 当日 + 距今 ≤30min + 已到可完成时刻
      const due = instances.filter((it) => {
        if (it.notified) return false
        if (it.status !== 'pending' && it.status !== 'rejected') return false
        if (!it.due_at || !it.due_at.startsWith(t)) return false
        // PUNCH_OFF_EARLY_MINUTES（默认 0），到期前 30 分钟的窗口整体落在「还打不了卡」的区间，
        if (it.available_at && new Date(it.available_at).getTime() > nowMs) return false
        const remain = new Date(it.due_at).getTime() - nowMs
        return remain > 0 && remain <= 30 * 60 * 1000
      })

      let sent = 0
      for (const it of due) {
        let recipients: number[] = []
        if (it.target === 'store') {
          recipients = parseIds(it.assignee_ids)
        } else if (it.assignee_id != null) {
          recipients = [Number(it.assignee_id)]
        }
        // 收件人为空时不置 notified（保留重试机会，杜绝永久漏推）
        if (!recipients.length) continue
        let itemSent = 0
        for (const uid of recipients) {
          await createNotification({
            userId: uid,
            teamId: team.id,
            notifyType: 'task_remind',
            title: (it.name || '任务').slice(0, 100),
            content: `待完成，请及时处理（${(it.due_at || '').slice(11, 16)}）`,
            page: `pages/task-detail/index?instance_id=${it.id}&team_id=${team.id}`,
            data: {
              thing1: { value: (it.name || '任务').slice(0, 20) },
              thing2: { value: '待完成，请及时处理' },
              time3: { value: dueMinute(it.due_at) },
              date3: { value: t },
            },
            channels,
          })
          itemSent += 1
          sent += 1
        }
        // 仅本条至少一条发送成功才置 notified=true（bool 列语义，防静默漏推）；全失败保留重试。
        // 发送时刻随 cronAudit 一并留痕；notified 列只接受布尔值。
        if (itemSent > 0) {
          const notifiedAt = now()
          const beforeNotified = it.notified
          it.merge({ notified: true })
          await it.save()
          await cronAudit(team.id, 'cron.task_remind', 'task_instances', it.id, { notified: beforeNotified }, { notified: true, at: notifiedAt })
        }
      }
      results.push({ team_id: team.id, due: due.length, sent })
    }
    const result = { date: t, results }
    logger.info(`[cron] task_remind done ${JSON.stringify(result)}`)
    return undefined
  }
}
