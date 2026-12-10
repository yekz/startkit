// server/app/tasks/cleanup_pending_invites.task.ts
// schedule：'30 3 * * *'（每日 03:30，无 lock）
//       invited_at 为 +08:00 串（now() 写入），与 toISOString 的 UTC 串不可直接字符串比较，
//       故两侧都先转 ms 再比。
//
// 【两条腿，一件事】待入伙状态落在两张表上，都要收：
//   ① `invitations`——口令行，带 `expires_at`，过期即置 `expired`（口令本身是恢复无意义的一次性
//      凭据，不入每日备份，见 G-2 的 EPHEMERAL_NO_BACKUP 表态）；
//   ② `members` 的 `status='pending'` 行——邀请发出时占的名额行，过期即删（人还没入伙，
//      留着只会让名册出现一个既非在册又非离职的空位）。
import { Task, type TaskOptions } from '@outloud/adonis-scheduler'
import logger from '@adonisjs/core/services/logger'
import Invitations from '../models/Invitations.js'
import Members from '../models/Members.js'
import { today, cronAudit } from './_utils.js'

// 邀请口令有效期（分钟）：与入伙面同一条口径，`invitations.expires_at` 落库时按它算
const INVITE_TTL_MINUTES = 10

export default class CleanupPendingInvitesTask extends Task {
  static override options: TaskOptions = {
    schedule: '30 3 * * *',
  }

  async run(): Promise<void> {
    const cutoffMs = Date.now() - INVITE_TTL_MINUTES * 60 * 1000

    // ① 过期口令：pending → expired（保留行做审计追溯，口令本身已失效）
    let expiredCodes = 0
    try {
      const pending = await Invitations.query().where('status', 'pending').exec()
      for (const inv of pending) {
        const expiresMs = inv.expires_at ? new Date(inv.expires_at).getTime() : Number.NaN
        if (!Number.isFinite(expiresMs) || expiresMs > Date.now()) continue
        inv.status = 'expired'
        await inv.save()
        expiredCodes += 1
      }
    } catch (e) {
      logger.warn('[cron] 清理过期邀请：口令腿失败', e instanceof Error ? e.message : e)
    }

    // ② 过期占位成员行：pending 且 invited_at 早于截止 → 删
    let pending: Members[]
    try {
      pending = await Members.query().where('status', 'pending')
    } catch (e) {
      logger.warn('[cron] 清理过期邀请：拉取 pending 成员行失败', e instanceof Error ? e.message : e)
      pending = []
    }

    const expired = pending.filter((m) => {
      if (!m.invited_at) return false
      const invitedMs = new Date(m.invited_at).getTime()
      return Number.isFinite(invitedMs) && invitedMs <= cutoffMs
    })

    let removed = 0
    for (const m of expired) {
      try {
        await m.delete()
        removed += 1
      } catch (e) {
        logger.warn(`[cron] 清理过期邀请失败 id=${m.id}`, e instanceof Error ? e.message : e)
      }
    }

    if (removed > 0 || expiredCodes > 0) {
      await cronAudit(null, 'cron.invite_cleanup', 'members', expired.map((x) => x.id).join(','), null, {
        expired: expired.length,
        removed,
        invite_codes_expired: expiredCodes,
      })
    }
    const result = { date: today(), expired: expired.length, removed, invite_codes_expired: expiredCodes }
    logger.info(`[cron] cleanup_pending_invites done ${JSON.stringify(result)}`)
    return undefined
  }
}
