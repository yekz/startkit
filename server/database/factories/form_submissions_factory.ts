// database/factories/form_submissions_factory.ts — 表单填写数据 factory（D2，表单引擎自治）
// 文档：docs/方案/-任务表单化统一架构方案.md §3.1
// NOT NULL：team_id、slot、ref_type、ref_id、schema_id、schema_version、content
import FormSubmissions from '../../app/models/FormSubmissions.js'
import factory from '@adonisjs/lucid/factories'

export const FormSubmissionsFactory = factory.define(FormSubmissions, () => {
  const now = new Date().toISOString()
  return {
    team_id: 1,
    slot: 'task_complete',
    ref_type: 'task_instance',
    ref_id: 0,
    schema_id: 0,
    schema_version: 1,
    content: JSON.stringify({ weather: '晴', remark: '测试填写' }),
    ai_result: null,
    ai_status: null,
    submitted_by: 0,
    submitted_at: now,
    created_at: now,
    updated_at: now,
  }
})
  .state('handoverChecklist', (row) => { row.slot = 'handover_checklist'; row.ref_type = 'shift_handover' })
  .state('handoverContent', (row) => { row.slot = 'handover_content'; row.ref_type = 'shift_handover' })
  .state('taskComplete', (row) => { row.slot = 'task_complete'; row.ref_type = 'task_instance' })
  .state('punchOn', (row) => { row.slot = 'punch_on'; row.ref_type = 'shift_punch' })
  .state('punchOff', (row) => { row.slot = 'punch_off'; row.ref_type = 'shift_punch' })
  .build()
