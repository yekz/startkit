// server/app/tasks/daily_backup.task.ts
// 每日备份（lock 防重叠）——数据库与 uploads 目录 → 本地文件备份
// - L2：MySQL 主库在线备份（mysqldump --single-transaction → gzip -1 **流式落盘**）→ backups/{env}/{t}/data/
//   dump 原语单源＝`backup-dump.ts`。
// - 心跳：主腿起跑落 `.running`、收口落 `.done`（均 backups/{env}/{t}/ 内），**不经 DB、不经 backup_logs**；
//   缺收口由独立载体 `scripts/backup-sentinel.sh`（ECS www crontab 08:10）核对并兜报。
// - L2-files：uploads 目录备份 → backups/{env}/{t}/uploads/（单源＝`backup-files.ts`；
//   采用**快照接力**：前一夜未变的件 hard link 接力、只真复制新增/变更，不按 `backup_max_files`
//   截断；`status=partial` 必须有非空 `error` 说明失败类别）。
// - retainBackups：3 天保留（档位单源＝`backup-dump.ts::BACKUP_RETENTION_DAYS`；
//   约束＝满窗盘占不吃掉整机余量（单枚日期目录体量随库规模变，现查口径见 docs/ops/定时任务.md「保留策略」），
// - sendBackupReport：buildReportText 汇总，FEISHU_WEBHOOK 未配置 → 审计标记 skipped
import { Task, type TaskOptions } from '@outloud/adonis-scheduler'
import logger from '@adonisjs/core/services/logger'
import fs from 'node:fs'
import path from 'node:path'
import { today, cronAudit, BACKUP_ROOT } from './_utils.js'
import { now } from '../services/util.js'
import { alertFeishu } from '../services/feishu.js'
import { buildReportText, type BackupReportSummary } from './backup-helpers.js'
import BackupLogs from '../models/BackupLogs.js'
import { backupMainDb, dumpBase, markDone, markRunning, retainCutoffDate } from './backup-dump.js'
import { backupUploads } from './backup-files.js'

export default class DailyBackupTask extends Task {
  static override options: TaskOptions = { schedule: '10 5 * * *', lock: true } // 每日 05:10 本地备份 db+uploads（错开 02:12 的 OOM 窗与 01:00–04:30 的任务族）

  async run(): Promise<void> {
    const env = process.env.NODE_ENV === 'production' ? 'prod' : 'dev'
    const t = today()
    const destRoot = path.join(BACKUP_ROOT, env, t)
    const base = dumpBase()

    // ── L2：MySQL 主库在线备份（流式 gzip -1，整库一致性快照）──
    const dbName = 'app.sql.gz'
    const destDb = path.join(destRoot, 'data', dbName)
    const dbRel = path.relative(BACKUP_ROOT, destDb).split('\\').join('/')
    let dbBytes = 0
    let dbChecksum = ''
    let dbStatus = 'success'
    let dbError: string | null = null
    markRunning(destRoot, 'main')
    try {
      fs.mkdirSync(path.dirname(destDb), { recursive: true })
      const r = await backupMainDb(base, destDb)
      dbBytes = r.bytes
      dbChecksum = r.checksum
    } catch (e) {
      dbStatus = 'failed'
      dbError = e instanceof Error ? e.message : String(e)
      logger.error('[cron] daily_backup MySQL 备份失败', e)
    }
    markDone(destRoot, 'main', dbStatus, { bytes: dbBytes, checksum: dbChecksum })
    const l2Row = await BackupLogs.create({
      type: 'L2',
      file: dbRel,
      size: dbBytes,
      checksum: dbChecksum,
      status: dbStatus,
      error: dbStatus === 'failed' ? dbError : null,
      created_at: now(),
    })
    await cronAudit(null, 'cron.backup', 'backup_logs', l2Row.id, null, {
      type: 'L2',
      file: dbRel,
      status: dbStatus,
      size: dbBytes,
      checksum: dbChecksum,
    })
    const results: Array<{ name: string; status: string; size: number; checksum?: string }> = [
      { name: dbName, status: dbStatus, size: dbBytes, checksum: dbChecksum },
    ]

    // ── L2-files：uploads 目录备份（快照接力，逻辑单源＝backup-files.ts）──
    const files = await backupUploads(env, t, destRoot)

    // 失败/不完整项 → 飞书告警
    const failed = results.filter((r) => r.status === 'failed')
    if (failed.length) {
      await alertFeishu(`L2 备份失败 ${env}/${t}：${failed.map((f) => f.name).join(',')}`)
    }
    if (files.status !== 'success' && files.status !== 'skipped') {
      // 告警面自带理由＝只报「不完整」而不点名缺的是哪一类（超体积／磁盘延后／复制失败／名单写失败），读数须能直接指向动作
      await alertFeishu(
        `L2-files 备份${files.status === 'partial' ? '不完整' : '失败'} ${env}/${t}：` +
          `ok=${files.ok}/${files.total} 复制=${files.copied} 接力=${files.linked} ` +
          `缺失=${files.missing}（${files.error ?? '未归类'}）新增写入=${(files.bytesNew / 1024 / 1024).toFixed(1)}MB`,
      )
    }
    // inode 绊线命中＝有写入方以 rename 顶替了「字节数与 mtime 都没变」的原件。本夜已按真复制收口（不丢件），
    // 但这条前提一旦成立，「未变件走硬链接」的省盘口径就不再安全，必须让人看见后重新核。
    if (files.rewritten > 0) {
      await alertFeishu(
        `L2-files inode 绊线命中 ${env}/${t}：${files.rewritten} 枚原件被同名顶替（size/mtime 未变），本夜已改真复制。` +
          `接力形缺省＝${files.linkLive ? '链现役原件' : '链前一夜'}，请复核是否有写入方原地换件。`,
      )
    }

    // ── 主面保留窗裁剪（档位单源＝BACKUP_RETENTION_DAYS）──
    const retention = await retainBackups(env, t)
    const summary: BackupReportSummary = {
      results,
      totalBytes: dbBytes + files.bytes,
      files: {
        ok: files.ok,
        total: files.total,
        missing: files.missing,
        bytes: files.bytes,
        status: files.status,
        copied: files.copied,
        linked: files.linked,
      },
      retention,
    }
    const report = await sendBackupReport(env, t, summary)

    logger.info(`[cron] daily_backup done ${JSON.stringify({ date: t, env, results, files, retention, report })}`)
    return undefined
  }
}

/** 保留窗裁剪（档位＝`BACKUP_RETENTION_DAYS`）：删除过期日期目录 + backup_logs 旧记录（文件删除全部成功才删日志）。 */
async function retainBackups(env: string, t: string): Promise<{ expired: number; deleted: number }> {
  const cutoff = retainCutoffDate(t) // 截止日单源＝backup-dump.ts::retainCutoffDate（判据见本文件头注 retainBackups 行）
  let deleted = 0
  let deleteOk = true
  const envRoot = path.join(BACKUP_ROOT, env)
  if (fs.existsSync(envRoot)) {
    for (const ent of fs.readdirSync(envRoot, { withFileTypes: true })) {
      if (ent.isDirectory() && ent.name < cutoff) {
        try {
          fs.rmSync(path.join(envRoot, ent.name), { recursive: true, force: true })
          deleted += 1
        } catch (e) {
          deleteOk = false
          logger.warn(`[cron] 清理过期备份目录失败 dir=${ent.name}`, e instanceof Error ? e.message : String(e))
        }
      }
    }
  }

  const logs = await BackupLogs.query().whereIn('type', ['L2', 'L2-files'])
  const stale = logs.filter((b) => b.created_at && b.created_at.slice(0, 10) < cutoff)
  if (deleteOk) {
    for (const b of stale) {
      await b.delete()
    }
  }
  await cronAudit(null, 'cron.backup_retain', 'backup_logs', `retain:${t}`, null, {
    expired: stale.length,
    deleted_dirs: deleted,
    delete_ok: deleteOk,
    reason: deleteOk ? 'ok' : '文件删除失败，保留日志待下轮重试',
  })
  return { expired: stale.length, deleted }
}

/** 备份完成报告（每次必发）：飞书 webhook 未配置时写审计标记（不静默）。 */
async function sendBackupReport(
  env: string,
  t: string,
  summary: BackupReportSummary,
): Promise<{ ok?: boolean; text?: string; skipped?: boolean }> {
  const { ok, text } = buildReportText(env, t, summary)
  const r = await alertFeishu(text)
  if (r.skipped) {
    await cronAudit(null, 'cron.backup_report', 'backup_logs', `report:${t}`, null, {
      skipped: true,
      reason: 'feishu.alert_webhook not configured',
      ok: false,
    })
    return { skipped: true }
  }
  await cronAudit(null, 'cron.backup_report', 'backup_logs', `report:${t}`, null, {
    ok: !!(r.ok && ok),
    sent: true,
    webhook_configured: true,
  })
  return { ok: !!(r.ok && ok), text }
}
