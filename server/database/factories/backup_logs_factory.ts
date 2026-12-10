// database/factories/backup_logs_factory.ts — 备份日志 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：type、status、created_at
//
// type 枚举 backup_type（canon.d/data.enums.yaml:19-29）：
//   L2      每日自动（MySQL dump，gzip）
//   L2-files 图片备份（新端 = 本地 uploads 目录递归复制，非云存储）
//   L3      手动导出
//   L3-pre  导入前快照
//   —— L1 / manual 已清理，**严禁使用**
// status 枚举 backup_status（:30-42）：success / failed / memory（内存暂存）/
//   missing（cron 缺失）/ expected_missing（预期缺失）
//   ⚠️ 运行时还会写出 canon 未登记的 **skipped**（UPLOAD_DIR 不存在，daily_backup.task.ts:116-121）
//      和 **partial**（部分文件缺失或超限截断，:181）——两者真实存在，造数应覆盖。
//
// 字段语义（app/tasks/daily_backup.task.ts）：
//   L2        → file（相对路径）+ size（字节）+ checksum（MD5 小写 hex）
//   L2-files  → file_ids（JSON 字符串数组）+ count（成功数）/ total（应备份数）/ missing（失败数）
//   L3        → doc_count（导出文档数）
//   file_id   → 云存储 fileID（L2 直落本地，通常 null）
//   error     → 仅 status ∈ { failed, missing, skipped } 时有值
// 健康判定（backup-helpers.ts:9-23）：近 N 天 L2 与 L2-files **均需有 success**，
//   skipped / partial 在 buildReportText 里被视为异常（:49-51）。
// 保留策略 90 天；backupList 仅老板可见（AdminController.ts:315-317）。
import BackupLogs from '../../app/models/BackupLogs.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

const DAY_MS = 24 * 60 * 60 * 1000

/** 东八区裸串 YYYY-MM-DD HH:mm:ss（对齐 normalizeDateTime 落库形态） */
const east8 = (offsetMs = 0): string =>
  new Date(Date.now() + offsetMs + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')

/** 东八区当天/偏移天 → YYYY-MM-DD（备份目录按日期分层） */
const east8Day = (offsetDays = 0): string =>
  new Date(Date.now() + offsetDays * DAY_MS + 8 * 60 * 60 * 1000).toISOString().slice(0, 10)

/** MD5 小写 hex 32 位 */
const md5 = (): string => faker.string.hexadecimal({ length: 32 }).replace('0x', '').toLowerCase()

export const BackupLogsFactory = factory.define(BackupLogs, () => {
  const day = east8Day()
  return {
    // —— NOT NULL ——
    type: 'L2',
    status: 'success',
    created_at: east8(),
    // —— 业务列（默认 = L2 每日自动数据库备份成功）——
    file: `prod/${day}/db.sql.gz`,
    size: faker.number.int({ min: 1024 * 512, max: 80 * 1024 * 1024 }),
    doc_count: 0,  // 默认 0；L3 手动导出时覆盖
    checksum: md5(),
    file_id: null,     // 云存储 fileID（L2 直落本地）
    file_ids: null,    // 仅 L2-files 用（JSON 字符串数组）
    error: null,
    count: 0,  // 默认 0；L2-files 时覆盖
    total: 0,  // 默认 0；L2-files 时覆盖
    missing: 0,  // 默认 0；L2-files 时覆盖
  }
})
  // —— CUSTOM 业务状态（gen 不覆盖）——
  .state('success', (row) => {
    row.status = 'success'
    row.error = null
  })
  .state('failed', (row) => {
    // mysqldump 失败：仍有 file/size 占位，checksum 为空串（daily_backup.task.ts:42-58）
    row.type = 'L2'
    row.status = 'failed'
    row.file = `prod/${east8Day()}/db.sql.gz`
    row.size = 0
    row.checksum = ''
    row.error = 'mysqldump exited with code 1'
  })
  .state('skipped', (row) => {
    // L2-files 目录缺失（daily_backup.task.ts:116-121）——canon 未登记但真实存在
    row.type = 'L2-files'
    row.status = 'skipped'
    row.file = `prod/${east8Day()}/uploads`
    row.size = 0
    row.checksum = null
    row.error = 'UPLOAD_DIR not exists: /data/uploads'
  })
  .state('partial', (row) => {
    // L2-files 部分成功（缺文件 / 超 200 个上限截断，daily_backup.task.ts:181）
    const total = faker.number.int({ min: 20, max: 260 })
    const missing = faker.number.int({ min: 1, max: Math.min(12, total) })
    row.type = 'L2-files'
    row.status = 'partial'
    row.file = `prod/${east8Day()}/uploads`
    row.file_ids = JSON.stringify(
      Array.from({ length: total - missing }, () => `items/2026/09/${faker.string.alphanumeric(24)}.jpg`),
    )
    row.size = faker.number.int({ min: 1024 * 100, max: 40 * 1024 * 1024 })
    row.checksum = null
    row.count = total - missing
    row.total = total
    row.missing = missing
    row.error = null
  })
  .state('l2Files', (row) => {
    // L2-files 全量成功
    const total = faker.number.int({ min: 5, max: 180 })
    row.type = 'L2-files'
    row.status = 'success'
    row.file = `prod/${east8Day()}/uploads`
    row.file_ids = JSON.stringify(
      Array.from({ length: total }, () => `items/2026/09/${faker.string.alphanumeric(24)}.jpg`),
    )
    row.size = faker.number.int({ min: 1024 * 100, max: 60 * 1024 * 1024 })
    row.checksum = null
    row.count = total
    row.total = total
    row.missing = 0
    row.error = null
  })
  .state('l3ManualExport', (row) => {
    // L3 手动导出：以 doc_count 计数
    row.type = 'L3'
    row.status = 'success'
    row.file = `prod/${east8Day()}/export.json.gz`
    row.size = faker.number.int({ min: 1024 * 100, max: 20 * 1024 * 1024 })
    row.doc_count = faker.number.int({ min: 200, max: 20000 })
    row.checksum = md5()
    row.error = null
  })
  .state('l3PreImport', (row) => {
    // L3-pre 导入前快照：status=memory 表示仅内存暂存，未落盘
    row.type = 'L3-pre'
    row.status = 'memory'
    row.file = `prod/${east8Day()}/pre-import.json.gz`
    row.size = faker.number.int({ min: 1024 * 100, max: 20 * 1024 * 1024 })
    row.doc_count = faker.number.int({ min: 200, max: 20000 })
    row.checksum = md5()
    row.error = null
  })
  .state('missing', (row) => {
    // cron 未执行：当日无备份产出（backup-helpers 健康判定据此告警）
    row.status = 'missing'
    row.file = `prod/${east8Day()}/missing-dummy`
    row.size = 0
    row.checksum = null
    row.error = 'cron 未执行（当日无备份记录）'
  })
  .build()
