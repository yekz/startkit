// server/app/tasks/daily_maint.task.ts
// 每日维护（02:30）
// - 店铺软删超 30 天：仅统计（不再提醒，数据保留由备份策略承接）
// - 备份健康自检：checkBackupHealth(2) 失败 → 飞书告警 + 审计 cron.backup_health
// - 重复键巡检（OD-03-C）：唯一索引缺口三表 GROUP BY HAVING>1 → 飞书告警 + 审计 cron.duplicate_key_audit
import { Task, type TaskOptions } from '@outloud/adonis-scheduler'
import logger from '@adonisjs/core/services/logger'
import { today, addDays, cronAudit } from './_utils.js'
import { alertFeishu } from '../services/feishu.js'
import { checkBackupHealth } from './backup-helpers.js'
import { auditDuplicateKeys, formatDuplicateKeyAlert } from '../services/lib/duplicate-key-audit.js'
import Teams from '../models/Teams.js'

export default class DailyMaintTask extends Task {
  static override options: TaskOptions = { schedule: '30 2 * * *' }

  async run(): Promise<void> {
    const t = today()

    // 店铺软删超过 30 天：不再提醒（仅统计）
    const deletedTeams = await Teams.withTrashed(Teams.query()).where('status', 'deleted') // P2-13 软删 scope：须扫描已删店
    const expiredDeleted = deletedTeams
      .filter((s) => s.deleted_at && s.deleted_at.slice(0, 10) < addDays(t, -30))
      .map((s) => s.id)

    // 备份健康自检（防静默失效）：最近 2 天无 L2/L2-files 成功记录 → 飞书告警
    const health = await checkBackupHealth(2)
    if (!health.ok) {
      await alertFeishu(`【备份未执行】${t} 最近 2 天无 ${health.missing} 成功备份记录！请检查 cron 触发器/函数/环境变量。`)
      await cronAudit(null, 'cron.backup_health', 'backup_logs', 'health', null, {
        ok: false,
        hasL2: health.hasL2,
        hasFiles: health.hasFiles,
      })
    }

    // 重复键巡检（OD-03-C）：唯一索引缺口三表若有重复 → 告警 + 审计（只读，不改数据）
    const dupFindings = await auditDuplicateKeys()
    if (dupFindings.length > 0) {
      await alertFeishu(formatDuplicateKeyAlert(dupFindings, t))
      await cronAudit(null, 'cron.duplicate_key_audit', 'duplicate_key_audit', t, null, { findings: dupFindings })
    }

    logger.info(`[cron] daily_maint done ${JSON.stringify({ date: t, deleted_team_expired: expiredDeleted, backup_health: health, duplicate_key_findings: dupFindings.length })}`)
    return undefined
  }
}
