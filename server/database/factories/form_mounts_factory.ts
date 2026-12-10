// database/factories/form_mounts_factory.ts — 表单挂载点 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// D3 升级：team_id → ref_type + ref_id + ordinal 多维度
// NOT NULL：slot、ref_type、ordinal、schema_id、version、enabled
import FormMounts from '../../app/models/FormMounts.js'
import factory from '@adonisjs/lucid/factories'

export const FormMountsFactory = factory.define(FormMounts, () => {
  const now = new Date().toISOString()
  return {
    slot: 'handover_checklist',
    ref_type: 'global',
    ref_id: null,
    ordinal: 0,
    schema_id: 0,
    version: 1,
    enabled: true,
    created_by: 0,
    updated_by: null,
    created_at: now,
    updated_at: now,
  }
})
  .state('handoverContent', (row) => { row.slot = 'handover_content' })
  .state('global', (row) => { row.ref_type = 'global'; row.ref_id = null })
  .state('store', (row) => { row.ref_type = 'store' })
  .state('taskTemplate', (row) => { row.ref_type = 'task_template' })
  .build()
