// database/factories/form_schemas_factory.ts — 表单模板 factory
// 文档：docs/方案/-测试数据全量重构方案.md
// NOT NULL：name、form_rules、status、current_version、created_by、created_at、updated_at
import FormSchemas from '../../app/models/FormSchemas.js'
import factory from '@adonisjs/lucid/factories'
import { fakerZH_CN as faker } from '@faker-js/faker'

const SAMPLE_RULES = JSON.stringify([
  { field: 'weather', type: 'radio', title: '今日天气', required: true, options: ['晴', '多云', '阴', '雨'] },
  { field: 'remark', type: 'textarea', title: '备注', required: false },
])

export const FormSchemasFactory = factory.define(FormSchemas, () => {
  const now = new Date().toISOString()
  return {
    name: `表单模板 ${faker.helpers.arrayElement(['交接检查', '交接内容', '开店自查', '闭店确认'])} ${faker.string.numeric(3)}`,
    description: faker.helpers.maybe(() => faker.lorem.paragraph(1), { probability: 0.7 }) ?? undefined,
    form_rules: SAMPLE_RULES,
    status: 'draft',
    current_version: 0,
    created_by: 0,
    updated_by: undefined,
    created_at: now,
    updated_at: now,
  }
})
  .state('published', (row) => { row.status = 'published'; row.current_version = 1 })
  .state('disabled', (row) => { row.status = 'disabled' })
  .build()
