// database/factories/notification_point_configs_factory.ts — 通知点级配置 factory
// 单一事实源 = canon.d/data.collections.yaml 的 `notification_point_configs` 集合定义。
import NotificationPointConfigs from '../../app/models/NotificationPointConfigs.js'
import factory from '@adonisjs/lucid/factories'

export const NotificationPointConfigsFactory = factory.define(NotificationPointConfigs, () => {
  const now = new Date().toISOString()
  return {
    // —— NOT NULL（factory 必须填）——
    notify_type: 'leave_result' as const,
    enabled: true,
    external: true,
    // json 列：运行时形态为 JSON 字符串（落 TEXT 列，default '[]'）
    cc_user_ids: JSON.stringify([]),
    wechat_rate_limit_seconds: 180,
    created_at: now,
    updated_at: now,
  }
})
  .state('disabled', (row) => {
    row.enabled = false
  })
  .state('stationOnly', (row) => {
    row.external = false
  })
  .state('ccUsers', (row) => {
    row.cc_user_ids = JSON.stringify([1, 2])
  })
  .state('noWechatLimit', (row) => {
    row.wechat_rate_limit_seconds = 0
  })
  .build()
