// database/factories/notifications_factory.ts — 系统内通知中心 factory
// 单一事实源 = canon.d/data.collections.yaml 的 `notifications` 集合定义。
import Notifications from '../../app/models/Notifications.js'
import factory from '@adonisjs/lucid/factories'

export const NotificationsFactory = factory.define(Notifications, () => {
  const now = new Date().toISOString()
  return {
    // —— NOT NULL（factory 必须填）——
    user_id: 0,
    team_id: 0,
    notify_type: 'leave_result' as const,
    title: '请假审批结果',
    content: '审批结果通知',
    page: 'pages/approval/detail?kind=leave&id=0&team_id=0',
    // json 列：运行时形态为 JSON 字符串（落 TEXT 列，default '[]'）
    channels: JSON.stringify(['feishu']),
    // 已成功外发的通道（U-P1-07）；默认空 = 尚无通道成功，外发逻辑会尝试全部 channels
    sent_channels: JSON.stringify([]),
    dispatch_status: 'pending' as const,
    retry_count: 0,
    created_at: now,
    updated_at: now,
    // —— nullable ——
    last_error: null,
    sent_at: null,
    read_at: null,
  }
})
  .state('wechatChannel', (row) => {
    row.channels = JSON.stringify(['wechat'])
  })
  .state('stationOnly', (row) => {
    row.channels = JSON.stringify([])
    row.dispatch_status = 'skipped'
  })
  .state('sent', (row) => {
    row.dispatch_status = 'sent'
    // 终态语义：目标通道全部已成功外发（sent_channels ⊇ channels）
    row.sent_channels = row.channels
    row.sent_at = new Date().toISOString()
  })
  .state('read', (row) => {
    row.read_at = new Date().toISOString()
  })
  .build()