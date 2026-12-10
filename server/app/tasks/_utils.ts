// server/app/tasks/_utils.ts
// - today/daysUntil 复用三端共享 @app/common（东八区墙钟语义）
// - UPLOAD_DIR / BACKUP_ROOT：daily-backup 备份路径（§3.6.3：shared/uploads + shared/backups）
import { audit } from '../services/audit.js'
import { east8Today, daysUntil } from '@app/common'

const OFFSET_MS = 8 * 60 * 60 * 1000

/** 今日日期 YYYY-MM-DD（+08:00，复用三端共享 east8Today）。 */
export function today(): string {
  return east8Today()
}

/** 任务/模板的 assignee_ids（JSON string 列）→ number[]（单源，cron 侧两枚消费方共用）。 */
export function parseIds(raw: string | null | undefined): number[] {
  if (!raw) return []
  try {
    const a: unknown = JSON.parse(raw)
    return Array.isArray(a) ? a.filter((x) => typeof x === 'number' || typeof x === 'string').map(Number) : []
  } catch {
    return []
  }
}

/** 日期加减天数，返回 YYYY-MM-DD（+08:00 口径）。 */
export function addDays(dateStr: string, days: number): string {
  const d = new Date(`${dateStr}T00:00:00+08:00`)
  d.setDate(d.getDate() + days)
  const local = new Date(d.getTime() + OFFSET_MS)
  return local.toISOString().slice(0, 10)
}

// 距今天数（dateStr - 今天；过去为负数）——复用三端共享实现。
export { daysUntil }

/** 金额取两位小数（元）。 */
export function round2(n: unknown): number {
  const v = Number(n)
  return Math.round((Number.isFinite(v) ? v : 0) * 100) / 100
}

/**
 * cron 写库审计（action 前缀 cron.、全局动作 team_id=null）。
 * audit_logs.user_id 为整数列（services/audit.ts toNum），system 记 null；
 * target_id 同样整数化（字符串 targetId 如 `report_{team}_{period}` 会转 null，
 * 标识信息保留在 before/after 快照与 action 中）。
 */
export async function cronAudit(
  teamId: number | null,
  action: string,
  targetType: string,
  targetId: string | number,
  before: unknown,
  after: unknown,
  trx?: unknown,
): Promise<void> {
  await audit(
    { team_id: teamId, user_id: null },
    action,
    targetType,
    targetId,
    (before === undefined || before === null ? null : before) as Record<string, unknown> | null,
    (after === undefined || after === null ? null : after) as Record<string, unknown> | null,
    trx,
  )
}

// ── daily-backup 备份路径（§3.6.3 联动：shared/uploads + shared/backups）──
// 部署机经 shared/.env 注入绝对路径；开发/测试用相对路径（相对 server/ 运行目录）。
// L2 备份走 mysqldump，不依赖数据库文件路径。
/** 附件目录（部署侧可注入 /www/wwwroot/app/shared/uploads）。 */
export const UPLOAD_DIR = process.env.UPLOAD_DIR || './shared/uploads'
/** 备份根目录（backups/{env}/{t}/...；默认相对 server 运行目录，部署机经 env 指向 shared/backups）。 */
export const BACKUP_ROOT = process.env.BACKUP_ROOT || './shared/backups'
