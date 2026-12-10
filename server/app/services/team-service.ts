// team-service.ts —— 店铺级共享业务
//   ensurePresetInspectionTemplates 被 routes/team.js（建店）与 routes/admin.js
//   （admin.seedPresetTemplates）同源复用，故在新端同样下沉为 service，避免两边各存一份常量。
import TaskTemplates from '../models/TaskTemplates.js'
import { now } from './util.js'

/** 预置巡查任务模板（新建店铺自动预置 收银台/门口/货架 3 个巡查模板） */
export const PRESET_INSPECTION_TEMPLATES = [
  {
    name: '收银台巡查',
    type: 'simple',
    cycle_type: 'daily',
    due_time: '08:00',
    target: 'store',
    deadline_hours: 4,
    enabled: true,
    scope: 'global',
    origin: 'preset',
  },
  {
    name: '店铺门口巡查',
    type: 'simple',
    cycle_type: 'daily',
    due_time: '08:00',
    target: 'store',
    deadline_hours: 4,
    enabled: true,
    scope: 'global',
    origin: 'preset',
  },
  {
    name: '货架巡查',
    type: 'simple',
    cycle_type: 'daily',
    due_time: '08:00',
    target: 'store',
    deadline_hours: 4,
    enabled: true,
    scope: 'global',
    origin: 'preset',
  },
]

/**
 * 幂等播种预置巡查模板（全局 scope=global，所有店铺继承）。
 * 仅在不存在任何 origin=preset 的全局模板时创建，重复调用安全。
 */
export async function ensurePresetInspectionTemplates(): Promise<{ seeded: number; templates: string[] }> {
  // 全局预置模板播种：scope=global 跨店共享，按 scope/origin 而非 team_id 查询，不注入店铺作用域
  const existing = await TaskTemplates.query()
    .where('scope', 'global')
    .where('origin', 'preset')
    .first()
  if (existing) return { seeded: 0, templates: [] }

  const nowStr = now()
  let seeded = 0
  for (const tpl of PRESET_INSPECTION_TEMPLATES) {
    await TaskTemplates.create({
      team_id: 0, // 全局模板（无店铺归属），配合 scope='global'
      ...tpl,
      cycle_days: null,
      assignee_ids: null,
      role_id: null,
      task_list_id: null,
      mode: undefined,
      priority: undefined,
      remark: null,
      created_by: null,
      created_at: nowStr,
      updated_at: nowStr,
    })
    seeded++
  }
  return { seeded, templates: PRESET_INSPECTION_TEMPLATES.map((t) => t.name) }
}
