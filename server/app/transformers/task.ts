// transformers/task.ts — TaskTemplate / TaskInstance / TaskList → API 视图
// 约束：纯函数，字段白名单显式声明，敏感字段剔除（template.created_by 内部字段、instance.client_token 内部密钥）
import { BaseTransformer } from './base.js'
import { toJsonArray } from '../models/AppBaseModel.js'
import type TaskTemplates from '../models/TaskTemplates.js'
import type TaskInstances from '../models/TaskInstances.js'
import type TaskLists from '../models/TaskLists.js'

// ── TaskTemplateDTO ──
export interface TaskTemplateDTO {
  id: number
  team_id: number | null
  code: string | null
  is_system: boolean
  allow_early: boolean
  name: string
  type: string
  cycle_type: string
  cycle_days: number[] | null
  due_time: string
  assignee_ids: Array<number | string> | null
  target: string
  role_id: number | null
  scope: string
  //（147 号迁移删列）；核验改由挂载 task_complete 表单表达。
  available_time: string | null
  deadline_hours: number
  advance_days: number
  remark: string | null
  enabled: boolean
  task_list_id: number | null
  mode: number
  priority: string
  origin: string
  description: string | null
  created_at: string
  updated_at: string
}

// ── TaskInstanceDTO ──
export interface TaskInstanceDTO {
  id: number
  team_id: number
  template_id: number
  business_type: string | null
  business_id: number | null
  name: string
  rule_text: string | null
  threshold: number | null
  description: string | null
  assignee_id: number | null
  assignee_ids: Array<number | string> | null
  available_at: string | null
  allow_early: boolean | null
  early_completed: boolean
  early_reason: string | null
  completion_nature: string | null
  due_at: string | null
  status: string
  closed_at: string | null
  closed_by: number | null
  reject_count: number
  notified: boolean
  completed_at: string | null
  completed_by: Array<number | string> | null
  task_list_id: number | null
  parent_id: number | null
  mode: number
  priority: string
  origin: string
  target: string | null
  role_id: number | null
  checkpoint_photos: string[] | null
  photo_file_id: number | null
  image_url: string | null
  verify_history: unknown[] | null
  escalated_at: string | null
  note: string | null
  creator_id: number | null
  deleted_at: string | null
  created_at: string
  updated_at: string
  /** 扩展字段：decorateInstance 注入 */
  assignee_id_list?: number[]
  overdue?: boolean
}

// ── TaskListDTO ──
// 剔除面（2 列）：`created_by`（TaskService.ts:380,:510 只写不读，两端零绑定）、
//   `deleted_at`（查询侧 whereNull 过滤 ⇒ 出网恒 null）。
export interface TaskListDTO {
  id: number
  //  全局档：全局清单 team_id 为空 + scope='global'（形态照 TaskTemplateDTO 同列）
  team_id: number | null
  scope: string
  name: string
  icon: string | null
  members: unknown[] | null
  custom_fields: unknown[] | null
  created_at: string
  updated_at: string
}

// ── 实现 ──
class _TaskTemplateTransformer extends BaseTransformer<TaskTemplates, TaskTemplateDTO> {
  item(src: TaskTemplates): TaskTemplateDTO {
    const a = src.$attributes as Record<string, unknown>
    return {
      id: a.id as number,
      team_id: (a.team_id ?? null) as number | null,
      code: (a.code ?? null) as string | null,
      is_system: a.is_system as boolean,
      allow_early: a.allow_early as boolean,
      name: a.name as string,
      type: a.type as string,
      cycle_type: a.cycle_type as string,
      cycle_days: (toJsonArray(a.cycle_days) ?? null) as number[] | null,
      due_time: a.due_time as string,
      assignee_ids: (toJsonArray(a.assignee_ids) ?? null) as Array<number | string> | null,
      target: a.target as string,
      role_id: (a.role_id ?? null) as number | null,
      scope: a.scope as string,
      available_time: (a.available_time ?? null) as string | null,
      deadline_hours: a.deadline_hours as number,
      advance_days: a.advance_days as number,
      remark: (a.remark ?? null) as string | null,
      enabled: a.enabled as boolean,
      task_list_id: (a.task_list_id ?? null) as number | null,
      mode: a.mode as number,
      priority: a.priority as string,
      origin: a.origin as string,
      description: (a.description ?? null) as string | null,
      created_at: a.created_at as string,
      updated_at: a.updated_at as string,
    }
  }
}

class _TaskInstanceTransformer extends BaseTransformer<TaskInstances, TaskInstanceDTO> {
  item(src: TaskInstances): TaskInstanceDTO {
    const a = src.$attributes as Record<string, unknown>
    return {
      id: a.id as number,
      team_id: a.team_id as number,
      template_id: a.template_id as number,
      business_type: (a.business_type ?? null) as string | null,
      business_id: (a.business_id ?? null) as number | null,
      name: a.name as string,
      rule_text: (a.rule_text ?? null) as string | null,
      threshold: (a.threshold ?? null) as number | null,
      description: (a.description ?? null) as string | null,
      assignee_id: (a.assignee_id ?? null) as number | null,
      assignee_ids: (toJsonArray(a.assignee_ids) ?? null) as Array<number | string> | null,
      //   entity_follows manual 生效行覆盖）随关注面删除移除，出网不再携带该键。
      available_at: (a.available_at ?? null) as string | null,
      allow_early: (a.allow_early ?? null) as boolean | null,
      early_completed: a.early_completed as boolean,
      early_reason: (a.early_reason ?? null) as string | null,
      completion_nature: (a.completion_nature ?? null) as string | null,
      due_at: (a.due_at ?? null) as string | null,
      status: a.status as string,
      closed_at: (a.closed_at ?? null) as string | null,
      closed_by: (a.closed_by ?? null) as number | null,
      reject_count: a.reject_count as number,
      notified: a.notified as boolean,
      completed_at: (a.completed_at ?? null) as string | null,
      completed_by: (toJsonArray(a.completed_by) ?? null) as Array<number | string> | null,
      task_list_id: (a.task_list_id ?? null) as number | null,
      parent_id: (a.parent_id ?? null) as number | null,
      mode: a.mode as number,
      priority: a.priority as string,
      origin: a.origin as string,
      target: (a.target ?? null) as string | null,
      role_id: (a.role_id ?? null) as number | null,
      checkpoint_photos: (toJsonArray(a.checkpoint_photos) ?? null) as string[] | null,
      photo_file_id: (a.photo_file_id ?? null) as number | null,
      image_url: (a.image_url ?? null) as string | null,
      verify_history: (toJsonArray(a.verify_history) ?? null) as unknown[] | null,
      escalated_at: (a.escalated_at ?? null) as string | null,
      note: (a.note ?? null) as string | null,
      creator_id: (a.creator_id ?? null) as number | null,
      deleted_at: (a.deleted_at ?? null) as string | null,
      created_at: a.created_at as string,
      updated_at: a.updated_at as string,
    }
  }
}

class _TaskListTransformer extends BaseTransformer<TaskLists, TaskListDTO> {
  item(src: TaskLists): TaskListDTO {
    const a = src.$attributes as Record<string, unknown>
    return {
      id: a.id as number,
      team_id: (a.team_id ?? null) as number | null,
      scope: a.scope as string,
      name: a.name as string,
      icon: (a.icon ?? null) as string | null,
      members: (toJsonArray(a.members) ?? null) as unknown[] | null,
      custom_fields: (toJsonArray(a.custom_fields) ?? null) as unknown[] | null,
      created_at: a.created_at as string,
      updated_at: a.updated_at as string,
    }
  }
}

export const TaskTemplateTransformer = new _TaskTemplateTransformer()
export const TaskInstanceTransformer = new _TaskInstanceTransformer()
export const TaskListTransformer = new _TaskListTransformer()
export type TaskTemplateTransformerType = typeof TaskTemplateTransformer
export type TaskInstanceTransformerType = typeof TaskInstanceTransformer
export type TaskListTransformerType = typeof TaskListTransformer
