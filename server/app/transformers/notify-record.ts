// transformers/notify-record.ts — Notifications 行 → API 视图（notify_record.list 出网）
//
// 职责：本模块单源承载十四键投影，供 NotifyRecordController.list 出网：
//   label 取生成物 DESC.notification_type 标签表（静态映射，非 DB 查询，不违反基座约束 1）；
//   channels 为 JSON 文本列，坏 JSON 降级 []（禁抛错漏原串）。
// 刻意不出网：sent_channels（发送侧信道记录，审核页零消费）等未入白名单列。
// 约束（base.ts 三条硬约束）：纯函数、字段白名单显式声明、配套 tests/unit_bundle.spec.ts。
import { BaseTransformer } from './base.js'
import { DESC } from '../canon-enums.generated.js'
import type Notifications from '../models/Notifications.js'

export interface NotifyRecordDTO {
  id: number
  created_at: string
  notify_type: string
  label: string
  user_id: number
  dispatch_status: string
  sent_at: string | null
  retry_count: number
  last_error: string | null
  title: string
  content: string
  read_at: string | null
  channels: string[]
  page: string
}

class _NotifyRecordTransformer extends BaseTransformer<Notifications, NotifyRecordDTO> {
  item(src: Notifications): NotifyRecordDTO {
    let channels: string[]
    try { channels = src.channels ? JSON.parse(src.channels) : [] } catch { channels = [] }
    return {
      id: src.id,
      created_at: src.created_at,
      notify_type: src.notify_type,
      label: DESC.notification_type?.[src.notify_type] ?? src.notify_type,
      user_id: src.user_id,
      dispatch_status: src.dispatch_status,
      sent_at: src.sent_at,
      retry_count: Number(src.retry_count ?? 0),
      last_error: src.last_error,
      title: src.title,
      content: src.content,
      read_at: src.read_at,
      channels,
      page: src.page,
    }
  }
}

export const NotifyRecordTransformer = new _NotifyRecordTransformer()
export type NotifyRecordTransformerType = typeof NotifyRecordTransformer
