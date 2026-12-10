// database/factories/tenant_configs_factory.ts — 租户级配置覆盖 factory
// 单一事实源 = canon.d/data.collections.yaml 的 `tenant_configs` 集合定义。
//
// 语义：平台值（global_config / canon 默认）之下的一层店级覆盖。
// 只有 canon `scope: tenant` 的键可以在此表落行；平台级键写这里会被
// ConfigService 拒绝（口径见 server/tests/tenant_config_layers.spec.ts）。
import TenantConfigs from '../../app/models/TenantConfigs.js'
import factory from '@adonisjs/lucid/factories'

/** 东八区裸串 YYYY-MM-DD HH:mm:ss（对齐 normalizeDateTime 落库形态） */
const east8 = (): string =>
  new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().slice(0, 19).replace('T', ' ')

export const TenantConfigsFactory = factory.define(TenantConfigs, () => {
  return {
    // —— NOT NULL（factory 必须填）——
    team_id: 0,          // 占位；由 seeder merge 注入真实租户 ID
    config_key: 'task.max_reject',
    // value 落库为 JSON 串（与 global_config.value 同形态）
    value: JSON.stringify(3),
    // —— nullable ——
    updated_by: null,    // nullable；由 seeder merge 注入操作人
    updated_at: east8(),
  }
})
  .state('activityCount', (row) => {
    row.config_key = 'system.list_activity_count'
    row.value = JSON.stringify(5)
  })
  .state('remindThrottle', (row) => {
    row.config_key = 'approval.remind_throttle_ms'
    row.value = JSON.stringify(1800000)
  })
  .build()
