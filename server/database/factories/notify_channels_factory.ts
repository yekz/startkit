// database/factories/notify_channels_factory.ts — 通知通道 factory
// 单一事实源 = canon.d/data.collections.yaml 的 `notify_channels` 集合定义。
import NotifyChannels from '../../app/models/NotifyChannels.js'
import factory from '@adonisjs/lucid/factories'

export const NotifyChannelsFactory = factory.define(NotifyChannels, () => {
  const now = new Date().toISOString()
  return {
    // —— NOT NULL（factory 必须填）——
    user_id: 0,
    channel_type: 'feishu' as const,
    webhook_url: 'https://open.feishu.cn/open-apis/bot/v2/hook/test-placeholder',
    is_primary: false,
    status: 'active' as const,
    created_at: now,
    updated_at: now,
    // —— nullable ——
    scope: null,
    last_sent_at: null,
  }
})
  .state('feishuPrimary', (row) => {
    row.channel_type = 'feishu'
    row.is_primary = true
  })
  .state('disabled', (row) => {
    row.status = 'disabled'
  })
  .build()
