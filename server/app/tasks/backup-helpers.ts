// server/app/tasks/backup-helpers.ts
// L2-files = 本地 uploads 目录的备份记录。
import BackupLogs from '../models/BackupLogs.js'
import { CAP } from '../services/lib/limits.js'

/** 备份健康判定：最近 N 天 backup_logs 是否 L2（MySQL 主库 mysqldump）+ L2-files（uploads）均有 success 记录。
 * 无记录 = 备份任务未执行（触发器失效/未部署）→ 调用方告警，杜绝静默失效。
 * 查询用 orderBy created_at desc + 200 行硬上限覆盖回看窗口。
 */
export async function checkBackupHealth(
  days = 2,
): Promise<{ ok: boolean; hasL2: boolean; hasFiles: boolean; missing: string }> {
  const snap = await BackupLogs.query().orderBy('created_at', 'desc').limit(CAP.BACKUP_WINDOW)
  const cutoff = new Date(Date.now() - days * 24 * 3600 * 1000).toISOString().slice(0, 10)
  const recent = snap.filter((b) => b.created_at && b.created_at.slice(0, 10) >= cutoff)
  const hasL2 = recent.some((b) => b.type === 'L2' && b.status === 'success')
  const hasFiles = recent.some((b) => b.type === 'L2-files' && b.status === 'success')
  const missing = `${!hasL2 ? 'L2' : ''}${!hasL2 && !hasFiles ? '+' : ''}${!hasFiles ? 'L2-files' : ''}`
  return { ok: hasL2 && hasFiles, hasL2, hasFiles, missing }
}

export interface BackupItemResult {
  name: string
  status: string
  size: number
}

export interface BackupReportSummary {
  results: BackupItemResult[]
  totalBytes: number
  /** uploads 腿汇总（`copied`／`linked`＝ 快照接力后的两面；缺省＝旧调用方不必改） */
  files: {
    ok: number
    total: number
    missing: number
    bytes: number
    status: string
    copied?: number
    linked?: number
  }
  retention: { expired: number; deleted: number }
}

/** 构建备份报告文本（纯函数；口径 = DB 备份项清单 + uploads 文件清单）。 */
export function buildReportText(env: string, t: string, summary: BackupReportSummary): { ok: boolean; text: string } {
  const okCount = summary.results.filter((r) => r.status === 'success').length
  const failed = summary.results.filter((r) => r.status === 'failed')
  const totalSize = summary.results.reduce((s, r) => s + (r.size || 0), 0)
  // 接力面（hard link）自 是 uploads 腿的常态，报告里把它与真复制分开写＝读的人一眼看出
  //   这一夜到底新写了多少、多少是从前一夜接过来的（旧文案只有 ok/total，截断与接力分不开）。
  const relay =
    summary.files.copied !== undefined || summary.files.linked !== undefined
      ? `（复制 ${summary.files.copied ?? 0}·接力 ${summary.files.linked ?? 0}）`
      : ''
  const lines = [
    `【备份报告】${t} ${env}`,
    `备份项: ${summary.results.length} 个 | 成功 ${okCount}${failed.length ? ` 失败 ${failed.length}(${failed.map((f) => f.name).join(',')})` : ''}`,
    `数据库: ${(totalSize / 1024).toFixed(1)}KB`,
    `附件: ${summary.files.ok}/${summary.files.total} 备份${relay}${summary.files.missing ? ` 缺失 ${summary.files.missing}` : ''} | ${(summary.files.bytes / 1024).toFixed(1)}KB`,
    `保留: 过期 ${summary.retention.expired} 删除 ${summary.retention.deleted}`,
  ]
  // 仅真正 failed / L2-files 非 success 才告警（skipped/partial 视为异常，防止静默失效）
  const healthy = !failed.length && summary.files.status === 'success'
  lines.push(healthy ? '✅ 备份正常' : '⚠️ 备份存在异常，请检查！')
  return { ok: healthy, text: lines.join('\n') }
}
