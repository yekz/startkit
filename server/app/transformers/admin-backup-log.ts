// transformers/admin-backup-log.ts — BackupLogs 模型行 → admin.backupList 出网视图
//
// 【取数】
//   `server/app/controllers/admin-backup.ts:71`
//     `data: { backups, total: totalN, page, page_size: pageSize }`
//   `backups` 是 `BackupLogs.query().orderBy('created_at','desc') + 页偏移与行数上限后 exec()`
//   的**裸模型数组**，本文件为其显式白名单投影。真实出网形态 = `AppBaseModel.serialize()`：
//   snake_case 全列 + `jsonArrayColumns` 还原（本模型 = `file_ids`）。
//
// 【白名单 = 当前出网全集；前端 admin-web 零改动，删列会破坏页面】
//   id / type / file / size / doc_count / checksum / status / file_id / file_ids /
//   error / count / total / missing / created_at
//
// 【当前白名单保留的列与剔除判据】
//   grep 口径：`grep -rn "<键名>" admin-web/src miniprogram`（另做成员访问级 `\.键名` 复核）
//   · `file_id` / `file_ids` —— 云存储对象句柄（内部基础设施标识，可被用于越权直取对象）。
//     名级命中仅 miniprogram 他域语义（item/box 的 file_id）；本 action 消费路径
//     （`admin-web/src/pages/SettingsView.vue:446-482` 备份表 + `api/types.ts:42 BackupLogInfo`）
//     **零命中**，且 `BackupLogInfo` 未声明该两键。
//   · `error` —— 备份失败原因原文（底层异常串，属内部审计面）。admin-web 零 `row.error` 命中。
//   · `count` / `total` / `missing` —— L2-files 逐文件计数。备份表只渲染 时间/类型/文件/文档数/
//     大小/状态 六列，`BackupLogInfo` 亦未声明此三键。
//   · `checksum` —— MD5。仅 `api/types.ts:47` 类型声明，模板层零消费（弱证据，保留）。
//   保留列的消费证据：`type`/`file`/`doc_count`/`size`/`status`/`created_at`/`id` 全部在
//   `SettingsView.vue:462-471` 真渲染（`row.id` 作 :key）。
//
// 约束（base.ts 三条硬约束）：纯函数、零 DB 查询、零 HttpContext；字段逐个显式声明，禁 `...rest`。
import { BaseTransformer } from './base.js'
import { toJsonArray } from '../models/AppBaseModel.js'

/**
 * BackupLogs 行的读取面（与 `server/app/models/BackupLogs.ts` 列声明同构，
 * 测试可直接喂 plain object）。注意 `file_ids` 在库/运行时是 **JSON 字符串**，
 * 出网形态由 `serialize()` 的 jsonArrayColumns 恢复成数组。
 */
export type BackupLogRow = {
  id: number
  type: string
  file: string
  size: number
  doc_count: number
  checksum: string | null
  status: string
  file_id: string | null
  /** 库里 TEXT 存 JSON 串（非数组） */
  file_ids: string | null
  error: string | null
  count: number
  total: number
  missing: number
  created_at: string
}

/** admin.backupList 的 `backups` 单元出网视图（14 键，与当前 wire 一致） */
export interface AdminBackupLogDTO {
  id: number
  /** canon enum: backup_type */
  type: string
  /** 备份文件路径 */
  file: string
  /** 字节数（canon bigint → JS number） */
  size: number
  doc_count: number
  /** MD5；失败/跳过时可空 */
  checksum: string | null
  /** canon enum: backup_status */
  status: string
  file_id: string | null
  /** jsonArrayColumns 还原后为数组；非法 JSON 串按 toJsonArray 保守回退原值（禁静默丢数） */
  file_ids: string[] | string | null
  error: string | null
  count: number
  total: number
  missing: number
  created_at: string
}

class _AdminBackupLogTransformer extends BaseTransformer<BackupLogRow, AdminBackupLogDTO> {
  item(src: BackupLogRow): AdminBackupLogDTO {
    return {
      id: src.id,
      type: src.type ?? '',
      file: src.file ?? '',
      size: Number(src.size) || 0,
      doc_count: Number(src.doc_count) || 0,
      checksum: src.checksum ?? null,
      status: src.status ?? '',
      file_id: src.file_id ?? null,
      // 与 AppBaseModel.serialize() 对 jsonArrayColumns 的处理同心：数组原样、
      // 解析不出数组则回退原串、null 仍 null。
      file_ids: (toJsonArray(src.file_ids) ?? null) as string[] | string | null,
      error: src.error ?? null,
      count: Number(src.count) || 0,
      total: Number(src.total) || 0,
      missing: Number(src.missing) || 0,
      created_at: src.created_at ?? '',
    }
  }
}

export const AdminBackupLogTransformer = new _AdminBackupLogTransformer()
