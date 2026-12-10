// database/factories/form_schema_versions_factory.ts — 表单版本快照 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：schema_id、version、name、form_rules、created_by、created_at
import FormSchemaVersions from '../../app/models/FormSchemaVersions.js'
import factory from '@adonisjs/lucid/factories'

const SAMPLE_RULES = JSON.stringify([
  { field: 'weather', type: 'radio', title: '今日天气', required: true, options: ['晴', '多云', '阴', '雨'] },
  { field: 'remark', type: 'textarea', title: '备注', required: false },
])

export const FormSchemaVersionsFactory = factory.define(FormSchemaVersions, () => {
  const now = new Date().toISOString()
  return {
    schema_id: 0,
    version: 1,
    name: '交接检查 v1',
    form_rules: SAMPLE_RULES,
    created_by: 0,
    created_at: now,
  }
})
  .build()
