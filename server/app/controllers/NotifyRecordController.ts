// NotifyRecordController.ts — notify_record.* 通知发送记录（全局资产，老板专属）
// 权限：auth:['user'] 注册到 ACTION_META，handler 内 assertAnyTeamOwner（判据＝成员表 role=owner＋active，单源 owner-guard）
// 场景：老板在后台「通知中心」页审核发送记录：时间 / 通知点 / 接收人 / 成功与否 / 内容 / 是否已读
// 数据源：notifications 表现有列（零 schema 变更）。
import type { HttpContext } from '@adonisjs/core/http'
import { qNotifications } from '../services/lib/model-access.js'
import { applyOffset } from '../services/lib/pagination.js'
import { VALUES } from '../canon-enums.generated.js'
import { NotifyRecordTransformer } from '../transformers/notify-record.js'
import { actionBody } from '../api/action-body.js'
import { assertAnyTeamOwner } from '../services/lib/owner-guard.js'
import type { AggregateRow } from '../services/lib/query-rows.js'

type Actor = { id: number; openid: string }


/** 通知点全集（canon notification_type 枚举，单一事实源） */
const POINT_TYPES: string[] = VALUES.notification_type ?? []

/** 状态白名单（canon dispatch_status 枚举，单源＝生成物 VALUES） */
const VALID_STATUS = new Set<string>(VALUES.dispatch_status)

// list — 发送记录分页列表（id 倒序 = 时间倒序），支持 status / notify_type 筛选
export async function list(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '通知发送记录仅老板可用')
  const body = actionBody(ctx.request)
  const page = Math.max(1, Number(body.page) || 1)
  const pageSize = Math.min(50, Math.max(1, Number(body.page_size) || 20))

  const status = String(body.status || '')
  if (status && !VALID_STATUS.has(status)) {
    return ctx.response.json({ code: 400, msg: '非法状态 status', data: null })
  }
  const notifyType = String(body.notify_type || '')
  if (notifyType && !POINT_TYPES.includes(notifyType)) {
    return ctx.response.json({ code: 400, msg: '未知通知点 notify_type', data: null })
  }

  let q = qNotifications()
  if (status) q = q.where('dispatch_status', status)
  if (notifyType) q = q.where('notify_type', notifyType)

  const [rows, totalRows] = await Promise.all([
    applyOffset(q.clone()
      .select('id', 'created_at', 'notify_type', 'user_id', 'dispatch_status', 'sent_at',
        'retry_count', 'last_error', 'title', 'content', 'read_at', 'channels', 'page')
      .orderBy('id', 'desc')
      .limit(pageSize), (page - 1) * pageSize),
    q.clone().count('* as total'),
  ])
  const total = Number((totalRows[0] as unknown as AggregateRow)?.$extras?.total ?? 0)

  // 十四键投影由 NotifyRecordTransformer 单源承载：label 取 DESC 标签表、channels 坏 JSON 降级 []。
  const items = NotifyRecordTransformer.collection(rows)

  return ctx.response.json({ code: 0, msg: 'ok', data: { items, total, page, page_size: pageSize } })
}
