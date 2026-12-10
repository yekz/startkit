// app/listeners/NotifyListener.ts
// 审批即时通知事件监听器（P1 落地：leave/expense/swap 审批结果 + task 升级 → 通知中心）
// 方案 docs/方案/-系统内通知中心模块方案.md（改造）
// -  前：同步 await sendToOne（wechat 桩 / 飞书网关），外发阻塞主链路且无站内落点。
// -  后：**只调 createNotification 落库通知中心**（毫秒级），外发由 cron
//   notify_dispatch 读 pending 队列异步消费（channels=['feishu']）。事件回调零外发。
// - 对齐 AuditListener 范式：try/catch 自兜（通知是尽力而为，绝不阻断审批主链路）
// - 惰性幂等注册：registerNotifyListener()（与 audit.ts registerAuditListener() 同构，
//   HTTP 进程走 start/events.ts preloads；非 HTTP 进程由各业务 emit 前置调保底）
// - 收件人解析真实 user_id（payload.memberId/fromUserId/toUserId/assigneeId）；
//   不复刻存量定时任务把 user_id 数字传给 sendToOne（期望 openid）的 bug（记录见方案 §6.6）
import logger from '@adonisjs/core/services/logger'
import emitter from '@adonisjs/core/services/emitter'
import TaskInstances from '../models/TaskInstances.js'
import { listOwners, listOwnersAndManagers } from '../services/member-resolution.js'
import { createNotification } from '../services/notification.js'
import { east8Today } from '../services/util.js'
import type { TaskEscalatedPayload, TaskPendingVerifyPayload } from '../../start/events.js'

// Re-export payload 类型供业务方 import（TaskService 侧）。
export type { TaskEscalatedPayload, TaskPendingVerifyPayload }

let _notifyListenerRegistered = false

/** 注册通知 listener（幂等：同进程只注册一次）。HTTP 进程由 start/events.ts 调用；其余由各业务 emit 前惰性保底。 */
export function registerNotifyListener(): void {
  if (_notifyListenerRegistered) return
  emitter.on('task:escalated', (payload: TaskEscalatedPayload) => new NotifyListener().handleTaskEscalated(payload))
  emitter.on('task:pending_verify', (payload: TaskPendingVerifyPayload) => new NotifyListener().handleTaskPendingVerify(payload))
  _notifyListenerRegistered = true
}

export class NotifyListener {
  /** 任务升级通知（task:escalated）→ 责任人；无 assignee 兜底通知店 owner（对齐 cron task_escalate 语义） */
  async handleTaskEscalated(payload: TaskEscalatedPayload): Promise<void> {
    try {
      // 收件人：assignee_id（如无 → 店 owner，由 listOwners 取本店 active owner 成员行兜底）
      let memberId = payload.assigneeId
      if (memberId == null) {
        const owners = await listOwners(payload.teamId)
        memberId = owners[0] ?? null
      }
      if (memberId == null) return
      const page = `pages/task-detail/index?instance_id=${payload.instanceId}&team_id=${payload.teamId}`
      // deadline 时刻（通知文案审计方案一）：time3 死文案「升级」→ 实际截止时刻；
// 外发 time 槽位改取「YYYY-MM-DD HH:mm」整串（微信 time.DATA 硬约束，
      // 旧 MM-DD HH:mm 形态会被通道出口原样透传并被微信判非法）；站内文案仍用短形态。
      const inst = await TaskInstances.find(payload.instanceId).catch(() => null)
      const dueStamp = inst?.due_at ? String(inst.due_at).replace('T', ' ').slice(0, 16) : ''
      const deadlineCn = dueStamp.slice(5, 16)

      await createNotification({
        userId: memberId,
        teamId: payload.teamId,
        notifyType: 'task_escalate',
        actorUserId: payload.actorId ?? null,
        title: '任务升级',
        content: `${payload.taskName || '任务'}${deadlineCn ? `（${deadlineCn} 前完成）` : ''}${payload.reason ? `：${payload.reason}` : ''}`,
        page,
        data: {
          thing1: { value: (payload.taskName || '任务').slice(0, 20) },
          thing2: { value: (payload.reason || '任务升级').slice(0, 20) },
          ...(dueStamp ? { time3: { value: dueStamp } } : {}),
          // date3 = 提醒当日（与定时扫描产生方 task_escalate.task.ts 同口径，微信 time2 槽语义）
          date3: { value: east8Today() },
        },
        channels: ['feishu', 'wechat'],
      })
      logger.info('[notify] 任务升级已入通知中心 instanceId=%d memberId=%d', payload.instanceId, memberId)
    } catch (e) {
      logger.error('[notify] 任务升级通知落库失败:', e)
    }
  }

  /** 待核验通知（task:pending_verify）→ 本店核验人（owner ∪ manager，排除提交人）。
   *  核验型任务提交后老板端零提醒——本条补「谁在等核验」。
   *  收件人口径与核验权限点 task.manage 对齐（老板/店长持此点，店员不持）；
   *  排除提交人：本人不核验自己那份。 */
  async handleTaskPendingVerify(payload: TaskPendingVerifyPayload): Promise<void> {
    try {
      const recipients = (await listOwnersAndManagers(payload.teamId))
        .filter((id) => Number(id) !== Number(payload.submitterId))
      if (!recipients.length) return
      const Teams = (await import('../models/Teams.js')).default
      const team = await Teams.find(payload.teamId).catch(() => null)
      const teamName = team?.name || ''
      const taskName = payload.taskName || '任务'
      const page = `pages/task-detail/index?instance_id=${payload.instanceId}&team_id=${payload.teamId}`
      // time 槽位取整串 'YYYY-MM-DD HH:mm'（微信 time.DATA 硬约束，口径同 task_remind 的 time3）
      const dueStamp = payload.dueAt ? String(payload.dueAt).replace('T', ' ').slice(0, 16) : ''
      const progressCn = '待核验，请及时处理'
      for (const userId of recipients) {
        await createNotification({
          userId,
          teamId: payload.teamId,
          notifyType: 'task_pending_verify',
          actorUserId: payload.submitterId,
          title: taskName.slice(0, 100),
          // 站内正文带店名（老板跨店，同名任务不歧义）；微信槽位不放店名（thing 槽 20 字上限）
          content: `${teamName ? `${teamName} · ` : ''}${progressCn}${dueStamp ? `（${dueStamp.slice(11, 16)} 截止）` : ''}`,
          page,
          data: {
            thing1: { value: taskName.slice(0, 20) },
            thing2: { value: progressCn },
            ...(dueStamp ? { time3: { value: dueStamp } } : {}),
            date3: { value: east8Today() },
          },
          channels: ['feishu', 'wechat'],
        })
      }
      logger.info('[notify] 待核验已入通知中心 instanceId=%d recipients=%d', payload.instanceId, recipients.length)
    } catch (e) {
      logger.error('[notify] 待核验通知落库失败:', e)
    }
  }
}