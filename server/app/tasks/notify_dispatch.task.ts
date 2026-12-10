// server/app/tasks/notify_dispatch.task.ts — 通知外发队列异步消费
// schedule：'*/30 * * * * *'（6 段 cron = 每 30s）+ lock: true（防重叠执行）
// ⚠️ croner 6 段首位＝秒，故 5 段 '*/30 * * * *' 会被解释为「每 30 分钟」，不是每 30s；
//    必须写满 6 段 '*/30 * * * * *'，否则通知延迟最长 30 分钟。
// 职责：读取 dispatch_status=pending 的通知，按 channels「能发全发」逐通道外发
//   （feishu → notify.ts 网关；wechat → wechat.ts 桩视为已跳过），聚合状态机见
//   services/notification.ts 文件头注释。
// 触发点（NotifyListener / ApprovalRemind / 各 cron task）只落库，本任务承担全部外发。
import { Task, type TaskOptions } from '@outloud/adonis-scheduler'
import logger from '@adonisjs/core/services/logger'
import { dispatchPendingNotifications } from '../services/notification.js'

export default class NotifyDispatchTask extends Task {
  static override options: TaskOptions = {
    schedule: '*/30 * * * * *',
    lock: true,
  }

  async run(): Promise<void> {
    try {
      const res = await dispatchPendingNotifications(50)
      if (res.processed > 0) {
        logger.info(`[cron] notify_dispatch done ${JSON.stringify(res)}`)
      }
    } catch (e) {
      logger.error('[cron] notify_dispatch 异常:', e instanceof Error ? e.message : e)
    }
    return undefined
  }
}
