// services/TaskService.ts — Phase 3g Service 三层
// 任务（4 表联动：task_templates + task_lists + task_instances + comments）
import TaskTemplates from '../models/TaskTemplates.js'
import TaskLists from '../models/TaskLists.js'
import TaskInstances from '../models/TaskInstances.js'
import Users from '../models/Users.js'
import Members from '../models/Members.js'
import { ApiError, err, now, type Actor, SYSTEM_ACTOR } from './util.js'
import { VALUES } from '../canon-enums.generated.js'
import { HANDOVER_SUBMITTER_EXISTS, isHandoverSubmitter } from './lib/handover-submitter.js'
/** 判断 actor 是否为系统 actor（SYSTEM_ACTOR 或 id=0）。Phase 1 契约层白名单绕过判断。 */
function isSystemActor(actor: Actor): boolean {
  return actor.id === 0 || actor.role === 'system'
}
import { audit } from './audit.js'
import { CAP } from './lib/limits.js'
import { applyOffset } from './lib/pagination.js'
import { taskDeadlineHours } from './ConfigService.js'
import emitter from '@adonisjs/core/services/emitter'
import logger from '@adonisjs/core/services/logger'
import lucidDb from '@adonisjs/lucid/services/db'
import type { TaskCompletedPayload } from '../../start/events.js'
import { registerNotifyListener, type TaskEscalatedPayload, type TaskPendingVerifyPayload } from '../listeners/NotifyListener.js'
import { emitEntityProgress } from './lib/FollowEvents.js'
import { attachTaskFeed } from './lib/ActivityFeed.js'
import { permsFor, requireRoleManageAny, requireScheduleManage } from './lib/task-auth.js'
import {
  COMPLETED_EXPR,
  hasJsonId,
  matchAssignee,
  matchLegacyAssignee,
  type TaskFilterClause,
} from './lib/task-visibility.js'
import { getList } from './lib/task-lists.js'
import { actorMemberRows } from './lib/member-identity.js'
import { findReusableTask, normalizeClientToken, normalizeIdList } from './lib/task-create-input.js'
import { attach, resolveMounts, type ResolvedMountWithRules } from './FormSubmissionService.js'
import { TaskTemplateTransformer, TaskInstanceTransformer, TaskListTransformer } from '../transformers/task.js'
import { uploadUrl } from './upload.js'
import { toPositiveInt, toIntInclZero } from '../utils/to-int.js'
import { normalizePagination } from '../utils/pagination.js'
import { listMembers } from './member-resolution.js'
import FormSubmissions from '../models/FormSubmissions.js'
import { getVersionSnapshot } from './FormSchemaService.js'
import { parseRules } from './FormSchemaValidator.js'
import type { AggregateRow } from './lib/query-rows.js'


/**
 * 完成前置校验器（§11.3 依赖倒置扩展点）。
 * 校验失败抛 ApiError → completeInstance 中止（不落库、不 emit）。
 */
export type CompleteValidator = (
  inst: TaskInstances,
  ctx: Record<string, unknown>,
  actor: Actor
) => Promise<void>

/** business_type → 校验器（注册表）。TaskService 自身零注册，全部由业务侧注入。 */
const completeValidators = new Map<string, CompleteValidator>()

/** 注册业务完成校验器（幂等：同 business_type 重复注册覆盖）。由各业务模块启动时调用。 */
export function registerCompleteValidator(businessType: string, fn: CompleteValidator): void {
  completeValidators.set(businessType, fn)
}

/** Phase 6：统一 emit task:completed —— 同步 await + try-catch 隔离，失败不阻塞主流程。
 *  （PunchService.submitPunch 编排，§11.5 Phase 0.4）。 */
export function emitTaskCompleted(payload: TaskCompletedPayload): void {
  emitter.emit('task:completed', payload).catch((e) => logger.error({ err: e }, 'emit task:completed failed'))
}

/** 未完成状态（isOverdue 判定用），源自 canon task_instance_status。 */
const UNFINISHED_STATUS = ['pending', 'rejected', 'submitted']

/** target 合法值（canon task_template_target 枚举，单源＝生成物 VALUES）。 */
const VALID_TARGETS: readonly string[] = VALUES.task_template_target ?? []

function dateOf(v: unknown): string | null {
  return typeof v === 'string' && v.length >= 10 ? v.slice(0, 10) : null
}

/** ：导出供 AuditMonthlyService 复用（轮子优先，禁在聚合层自造解析/判定副本） */
export function parseIds(raw: string | null | undefined): number[] {
  if (!raw) return []
  try {
    const arr = JSON.parse(raw)
    return Array.isArray(arr)
      ? arr.filter((x: unknown) => typeof x === 'number' || typeof x === 'string').map(Number)
      : []
  } catch {
    return []
  }
}

/** 旧端 base.js:127 assigneeIds —— assignee_ids 为权威字段，为空时用存量 assignee_id 补齐。 */
export function assigneeIdsOf(inst: { assignee_ids?: string | null; assignee_id?: number | null }): number[] {
  const ids = parseIds(inst.assignee_ids).map((x) => Number(x)).filter((n) => Number.isFinite(n))
  if (ids.length) return ids
  return inst.assignee_id != null ? [Number(inst.assignee_id)] : []
}

function isOverdue(inst: { status?: string | null; due_at?: string | null }): boolean {
  if (!UNFINISHED_STATUS.includes(inst.status || '')) return false
  if (!inst.due_at) return false
  const ms = new Date(inst.due_at).getTime()
  return Number.isFinite(ms) && ms < Date.now()
}

/** 本地墙面时间 'YYYY-MM-DD HH:mm:ss'：SQL 字符串比较绑定值，与 isOverdue 按本地时区解析 due_at 的语义一致。 */
function localWallNow(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} `
    + `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

/** 本地墙面日期 'YYYY-MM-DD'；offsetDays=1 取次日，用于拼 [今日 00:00, 次日 00:00) 区间边界。 */
function localWallDay(offsetDays = 0): string {
  const d = new Date()
  if (offsetDays) d.setDate(d.getDate() + offsetDays)
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/** 'YYYY-MM-DD' → 本地墙面日半开区间 `[当日 00:00:00, 次日 00:00:00)`；非法历日返 null。
 *  控制器侧只按形态白名单归一（四位-两位-两位），历法溢出（之类）由这里
 *  回读校验拒掉——`new Date(y, mo, d)` 会把它滚成 3/3，不校验就会把「一天」悄悄放宽成跨月。 */
function dayWindow(dateStr: string): { start: string; end: string } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateStr)
  if (!m) return null
  const y = Number(m[1])
  const mo = Number(m[2]) - 1
  const day = Number(m[3])
  const p = (n: number) => String(n).padStart(2, '0')
  const cur = new Date(y, mo, day)
  if (cur.getFullYear() !== y || cur.getMonth() !== mo || cur.getDate() !== day) return null
  const next = new Date(y, mo, day + 1)
  return {
    start: `${y}-${p(mo + 1)}-${p(day)} 00:00:00`,
    end: `${next.getFullYear()}-${p(next.getMonth() + 1)}-${p(next.getDate())} 00:00:00`,
  }
}

/** 旧端 base.js:195 isCompleted —— completed_at 已置，或会签（mode=1）已全员签署。 */
export function isCompleted(inst: {
  completed_at?: string | null
  mode?: number | null
  assignee_ids?: string | null
  assignee_id?: number | null
  completed_by?: string | null
}): boolean {
  if (inst.completed_at) return true
  if (inst.mode === 1) {
    const ids = assigneeIdsOf(inst)
    if (!ids.length) return false
    const signed = parseIds(inst.completed_by).map((x) => Number(x))
    return ids.every((x) => signed.includes(x))
  }
  return false
}

/** 裸行 → Transformer.item() 统一字段裁剪（替代内联 .toJSON()）。
 * 按 Model 类型分发到 TaskTemplateTransformer / TaskInstanceTransformer / TaskListTransformer；
 * 非 Task 域 Model 保持 toJSON() 兼容（Comments 等）。 */
function withDocId(row: unknown): Record<string, unknown> {
  if (!row || typeof row !== 'object') return {}
  const r = row as Record<string, unknown> & { toJSON?: () => Record<string, unknown> }
  // 优先按 Model 类型分发到 Transformer（纯函数 + 白名单显式声明）
  if (row instanceof TaskTemplates) return TaskTemplateTransformer.item(row) as unknown as Record<string, unknown>
  if (row instanceof TaskInstances) return TaskInstanceTransformer.item(row) as unknown as Record<string, unknown>
  if (row instanceof TaskLists) return TaskListTransformer.item(row) as unknown as Record<string, unknown>
  // 非 Task 域 Model 或 plain object：保持 toJSON() 兼容（toJSON 存在才调用，否则展开原始列）
  const toJSON = r.toJSON
  return typeof toJSON === 'function' ? toJSON.call(r) : { ...(row as Record<string, unknown>) }
}

/** 旧端 base.js:209 decorateInstance —— detail/list 返回的实例补 assignee_ids + overdue + completed。列面由 TaskInstanceTransformer 白名单裁剪（内部列 client_token／ai_result 不出网）。 */
function decorateInstance(inst: TaskInstances): Record<string, unknown> {
  const raw = TaskInstanceTransformer.item(inst) as unknown as Record<string, unknown>
  return {
    ...raw,
    assignee_ids: assigneeIdsOf(inst),
    completed_by: parseIds(inst?.completed_by),
    overdue: isOverdue(inst),
    completed: isCompleted(inst),
  }
}

/**
 * `members.id` → 展示名（口径 display_name → nickname → String(id)，**先成员行再身份行**）。
 *
 * 【取值域】本函数收到的 id 全部来自任务单的**人员列**（`creator_id`／`assignee_ids`／
 *   `completed_by`／`closed_by`），其取值域是 `members.id`——不是 `users.id`。
 *   两张表的自增序列可能错位，只查 users 会让整列回落成数字 ID（如「创建人 5」）。
 *   展示名以**成员行**为准（建席位时从锚身份行复制 nickname/display_name），故先查 members；
 *   查不到再回落 users（历史/占位行），
 *   两者都没有才由调用方 `nameOf` 回落到 `String(id)`。
 */
async function namesOfUserIds(ids: Iterable<unknown>): Promise<Record<string, string>> {
  const uniq = [...new Set([...ids].map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0))]
  if (!uniq.length) return {}
  const map: Record<string, string> = {}
  const pick = (row: { display_name?: string | null; nickname?: string | null }): string =>
    String(row.display_name || row.nickname || '').trim()

  const memberRows = await Members.query().whereIn('id', uniq).select('id', 'display_name', 'nickname')
  for (const m of memberRows) {
    const name = pick(m)
    if (name) map[String(m.id)] = name
  }

  const missing = uniq.filter((id) => !map[String(id)])
  if (missing.length) {
    const userRows = await Users.query().whereIn('id', missing).select('id', 'display_name', 'nickname')
    for (const u of userRows) {
      const name = pick(u)
      if (name) map[String(u.id)] = name
    }
  }
  return map
}

const nameOf = (map: Record<string, string>, id: unknown): string =>
  map[String(id)] ?? String(id ?? '')

/**
 * 批量给当页/详情实例补派生姓名（后台任务中心）：
 * 前端逐店 member.list 无法在跨店聚合视图解析姓名（后台列表显示数字 ID 的根因），
 * 姓名收归服务端出网：_creator_name / _assignee_names / _completed_by_names（原 _follower_names
 *  〔 平台化·follow 域删除〕随关注面删除移除）。
 * 入参是 decorateInstance 之后的 plain 对象（assignee_ids 等已数组化）。
 */
async function enrichInstanceNames(rows: Array<Record<string, unknown>>): Promise<void> {
  if (!rows.length) return
  const idSet = new Set<number>()
  const collect = (v: unknown) => {
    const arr = Array.isArray(v) ? v : []
    for (const x of arr) {
      const n = Number(x)
      if (Number.isFinite(n) && n > 0) idSet.add(n)
    }
  }
  for (const r of rows) {
    collect(r.assignee_ids)
    collect(r.completed_by)
    const c = Number(r.creator_id)
    if (Number.isFinite(c) && c > 0) idSet.add(c)
    // 关闭人（详情栏提示块要显示「谁关的」）
    const cl = Number(r.closed_by)
    if (Number.isFinite(cl) && cl > 0) idSet.add(cl)
  }
  const map = await namesOfUserIds(idSet)
  for (const r of rows) {
    const as = Array.isArray(r.assignee_ids) ? (r.assignee_ids as unknown[]) : []
    const cs = Array.isArray(r.completed_by) ? (r.completed_by as unknown[]) : []
    r._creator_name = Number(r.creator_id) > 0 ? nameOf(map, r.creator_id) : (r.origin && r.origin !== 'manual' ? '系统' : '')
    r._assignee_names = as.map((x) => nameOf(map, x))
    r._completed_by_names = cs.map((x) => nameOf(map, x))
    r._closer_name = r.closed_by != null ? nameOf(map, r.closed_by) : ''
  }
}

/** 旧端 base.js:151 canEditInstance —— 创建人或负责人。Phase 1：SYSTEM_ACTOR 绕过（系统身份调 reschedule/sync 等专用接口）。 */
function canEditInstance(actor: Actor, inst: TaskInstances): boolean {
  if (isSystemActor(actor)) return true
  if (inst?.creator_id != null && Number(inst.creator_id) === Number(actor.id)) return true
  return assigneeIdsOf(inst).map(Number).includes(Number(actor.id))
}

/** 旧端 base.js:163 canManageInstance —— 创建人/负责人/本店 task.manage。Phase 1：SYSTEM_ACTOR 绕过。 */
async function canManageInstance(actor: Actor, teamId: number, inst: TaskInstances): Promise<boolean> {
  if (isSystemActor(actor)) return true
  const assignees = assigneeIdsOf(inst)
  const isEditor = inst?.creator_id != null && Number(inst.creator_id) === Number(actor.id) || assignees.includes(Number(actor.id))
  if (isEditor) return true
  return (await permsFor(actor, teamId)).includes('task.manage')
}

/** 旧端 base.js:171 canViewInstance。target='store' 不再运行时按排班判定——
 *  概念收口后负责人已固化在 assignee_ids（canManageInstance 覆盖），删值班分支。 */
export async function canViewInstance(actor: Actor, teamId: number, inst: TaskInstances): Promise<boolean> {
  if (await canManageInstance(actor, teamId, inst)) return true
  return isHandoverSubmitter(inst, Number(actor.id))
}

/**
 * 软删过滤：统一 deleted_at IS NULL。
 * 注：canon 声明 task_instances.deleted_at 为 datetime?（生成迁移 table.dateTime），
 * 不存在 `deleted` boolean 列，故无「字符串 'false' 与 0 并存」的双表示问题——
 * 旧描述系 SQLite 期（varchar 列 + bridge 绑值）遗留，已失效。
 */
/**
 * alive/enabledOnly 的最小方法面垫片：只钉这两枚工具真正调用的谓词方法，
 * 返回型用 `this` 保住调用方在建表构造器上继续链式（clone/orderBy/limit…）的能力。
 */
interface AliveFilterQuery { whereNull(...args: unknown[]): this }
interface EnabledFilterQuery { where(...args: unknown[]): this }
interface EnabledClause { where(...args: unknown[]): this; orWhere(...args: unknown[]): this }

function alive<Q extends AliveFilterQuery>(q: Q): Q {
  return q.whereNull('deleted_at')
}

/** 启用过滤：task_templates.enabled 为 MySQL boolean（生成迁移 table.boolean → tinyint(1)，
 *  notNullable default true）。多形态 orWhere 是 SQLite 期（文本 'true'/'1.0' 等）的兼容残留，
 *  MySQL 下恒等价于 `enabled = 1`（knex 把 JS true 绑为 1）——保留为防御写法（可清理项）。 */
function enabledOnly<Q extends EnabledFilterQuery>(q: Q): Q {
  return q.where((b: EnabledClause) => {
    b.where('enabled', true).orWhere('enabled', 1).orWhere('enabled', 'true').orWhere('enabled', '1').orWhere('enabled', '1.0')
  })
}

// ── TaskTemplates ─────────────────────────────────────────
/**
 * 模板挂靠清单的归属校验：清单 id 必须是本店或全局的有效清单，否则不得写入。
 * 非法 id（他店/软删/不存在）若落进 `task_templates.task_list_id`，
 * 实例生成链（`createInstanceFromTemplate`→`inst.task_list_id = tpl.task_list_id`）会逐字继承，
 * 而端上「按清单分组」读的是本店 ∪ 全局目录（`listLists`），这些任务会从分组视图静默消失。
 * 判据复用清单侧 `getList`（同店/全局放行、他店/软删/不存在即 404），
 * 与手工建单（createInstance 的 rawListId 分支）同把尺，404 文案同形。
 * 空值语义保持不变（`undefined`／`null`／`''`／`0` ＝ 清除挂靠或不改），只把「非法值静默清除」
 * 改成拒收——同一判断在手工建单腿报 400/404、在模板腿悄悄吞掉，就是本仓「拒收不清洗」要消灭的形状。
 */
async function resolveTemplateListRef(teamId: number | null, raw: unknown): Promise<number | null> {
  if (raw === undefined || raw === null || raw === '' || Number(raw) === 0) return null
  const id = Number(raw)
  if (!Number.isInteger(id) || id < 1) throw err.badRequest('清单 id 无效')
  try {
    await getList(teamId, id)
  } catch (e) {
    if (e instanceof ApiError) throw err.notFound('清单不存在')
    throw e
  }
  return id
}

export async function createTemplate(teamId: number, data: Record<string, unknown>, actor: Actor) {
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  if (!name) throw err.badRequest('任务模板名称必填')
  const taskListId = await resolveTemplateListRef(teamId, data.task_list_id)

  const tpl = await TaskTemplates.create({
    team_id: teamId,
    name: name.slice(0, 60),
    type: typeof data.type === 'string' ? data.type.slice(0, 20) : 'simple',
    cycle_type: typeof data.cycle_type === 'string' ? data.cycle_type.slice(0, 20) : 'daily',
    cycle_days: Array.isArray(data.cycle_days) ? JSON.stringify(data.cycle_days) : null,
    due_time: typeof data.due_time === 'string' ? data.due_time.slice(0, 10) : '17:00',
    available_time: typeof data.available_time === 'string' ? data.available_time.slice(0, 10) : null,
    allow_early: !!data.allow_early,
    deadline_hours: Number.isFinite(Number(data.deadline_hours)) ? Math.max(0, Number(data.deadline_hours)) : await taskDeadlineHours(teamId),
    advance_days: Number.isFinite(Number(data.advance_days)) ? Math.max(0, Math.min(31, Number(data.advance_days))) : 0,
    assignee_ids: Array.isArray(data.assignee_ids) ? JSON.stringify(data.assignee_ids) : null,
    description: typeof data.description === 'string' ? data.description.slice(0, 500) : null,
    // `target=role` 时关联 roles.id（roles 表主键）；create 须一并写 role_id/task_list_id
    target: typeof data.target === 'string' && VALID_TARGETS.includes(data.target) ? data.target : 'fixed',
    role_id: Number.isFinite(Number(data.role_id)) && Number(data.role_id) > 0 ? Number(data.role_id) : null,
    // 挂靠清单走 `resolveTemplateListRef`（同店 ∪ 全局才收，非法即拒）；
    // 空值语义（不挂清单）保持不变。
    task_list_id: taskListId,
    // 核验不再由模板列表达，改由「挂载 task_complete 表单」（admin-web FormMountView 配置）决定。
    enabled: true,
    mode: Number(data.mode) === 1 ? 1 : 2,
    priority: typeof data.priority === 'string' ? data.priority.slice(0, 10) : 'P2',
    origin: 'template',
    //  修复「保存任务模板：缺少店铺 id」：team_id 空 = 全局模板，
    // 全局模板须 scope='global' 才会被 listTemplates 全店/平台级视图展示（固定 'store' 会产孤儿模板）。
    scope: teamId ? 'store' : 'global',
    // 新端 users.id 才是业务身份、openid 降级为可空凭证（fixture 里多为 NULL），
    // 照抄会把 NULL 写进 created_by。与 task_instances.creator_id 同口径改存 users.id。
    created_by: actor.id,
    created_at: now(),
    updated_at: now(),
  })
  await audit(actor, 'task_template.create', 'task_templates', tpl.id, null, tpl.toJSON())
  return { template_id: tpl.id, template: withDocId(tpl) }
}

/**
  * 有 team_id 时返回本店模板（+ 全局模板）；
  * 无 team_id 的「全店模式」是平台级视图，须持 role.manage。
  * 非 task.manage 者只可见 enabled 模板。
 */
export async function listTemplates(teamId: number | null, actor?: Actor) {
  if (!teamId) {
    await requireRoleManageAny(actor as Actor)
    const rows = await TaskTemplates.query().where('scope', 'global').orderBy('created_at', 'desc').limit(CAP.TASK_PAGE)
    return rows.map(withDocId)
  }
  // teamId 有值：先校验用户对该店的访问权（他店老板应被拒 403）
  const Teams = (await import('../models/Teams.js')).default
  const Members = (await import('../models/Members.js')).default
  const team = await Teams.find(teamId)
  if (!team) throw err.notFound('店铺不存在')
  // 本店 active member 或持 task.manage 权限 → 可见
  const isMember = actor
    ? await Members.query()
        .where('id', Number(actor.id))
        .where('team_id', teamId)
        .where('status', 'active')
        .first()
    : null
  const isAdmin = actor ? (await permsFor(actor, teamId)).includes('task.manage') : false
  if (!isMember && !isAdmin) throw err.forbidden('无店铺访问权')
  const myQ = TaskTemplates.query().where('team_id', teamId).orderBy('created_at', 'desc')
  if (!isAdmin) enabledOnly(myQ)
  const myRows = await myQ.limit(CAP.TASK_PAGE)
  const globalQ = TaskTemplates.query().where('scope', 'global').orderBy('created_at', 'desc')
  if (!isAdmin) enabledOnly(globalQ)
  const globalRows = await globalQ.limit(CAP.TASK_PAGE)
  const allRows = [...globalRows, ...myRows]
  return allRows.map(withDocId)
}

/**
 * 停用/启用模板。权限在服务内分支判定（对齐 upsertTemplate 同构）：
 * team_id 有值 → requirePerm task.manage + 店归属校验；空 → requireAnyPerm role.manage
 * （全局模板路径，仅老板）且只许碰 scope=global 的模板——registry 的 auth 只含 'user'，
 * dispatch 层不判 team_id，权限漏在服务判就等于店员可停用任意模板。
 */
export async function disableTemplate(teamId: number | null, templateId: number, enabled: boolean, actor: Actor) {
  const tpl = await TaskTemplates.find(templateId)
  if (!tpl) throw err.notFound('任务模板不存在')
  if (teamId) {
    await requireScheduleManage(actor, teamId)
    if (tpl.team_id !== teamId) throw err.notFound('任务模板不存在')
  } else {
    await requireRoleManageAny(actor)
    if (tpl.scope !== 'global' || tpl.team_id) throw err.notFound('任务模板不存在')
  }
  const before = tpl.toJSON()
  tpl.enabled = enabled
  tpl.updated_at = now()
  await tpl.save()
  await audit(actor, enabled ? 'task_template.enable' : 'task_template.disable', 'task_templates', templateId, before, tpl.toJSON())
  return { template_id: templateId, enabled }
}

/** 更新模板（upsert 的 update 路径） */
export async function updateTemplate(teamId: number, templateId: number, data: Record<string, unknown>, actor: Actor) {
  const tpl = await TaskTemplates.find(templateId)
  if (!tpl || tpl.team_id !== teamId) throw err.notFound('任务模板不存在')
  const before = tpl.toJSON()

  if (typeof data.name === 'string' && data.name.trim()) tpl.name = data.name.trim().slice(0, 100)
  if (typeof data.type === 'string') tpl.type = data.type.slice(0, 20)
  if (typeof data.cycle_type === 'string') tpl.cycle_type = data.cycle_type.slice(0, 20)
  if (Array.isArray(data.cycle_days)) tpl.cycle_days = JSON.stringify(data.cycle_days)
  if (typeof data.due_time === 'string') tpl.due_time = data.due_time.slice(0, 10)
  if (typeof data.available_time === 'string' || data.available_time === null) tpl.available_time = data.available_time
  if (data.allow_early !== undefined) tpl.allow_early = !!data.allow_early
  if (data.deadline_hours !== undefined) tpl.deadline_hours = Math.max(0, Math.min(24 * 7, Number(data.deadline_hours) || 4))
  if (data.advance_days !== undefined) tpl.advance_days = Math.max(0, Math.min(31, Number(data.advance_days)) || 0)
  if (typeof data.target === 'string' && VALID_TARGETS.includes(data.target)) tpl.target = data.target
  if (Array.isArray(data.assignee_ids)) tpl.assignee_ids = JSON.stringify(data.assignee_ids)
  if (typeof data.description === 'string') tpl.description = data.description.slice(0, 500)
  if (data.enabled !== undefined) tpl.enabled = !!data.enabled
  // 模板编辑不再接收；核验改由挂载 task_complete 表单表达。
  if (data.mode !== undefined) tpl.mode = Number(data.mode) === 1 ? 1 : 2
  if (typeof data.priority === 'string' && data.priority) tpl.priority = data.priority.slice(0, 10)
  if (data.role_id !== undefined) tpl.role_id = Number(data.role_id) || null
  if (data.task_list_id !== undefined) tpl.task_list_id = await resolveTemplateListRef(teamId, data.task_list_id)
  // scope 由归属推导（team_id 空 = 全局模板）
  tpl.scope = !tpl.team_id ? 'global' : 'store'
  tpl.updated_at = now()

  await tpl.save()
  await audit(actor, 'task_template.update', 'task_templates', templateId, before, tpl.toJSON())
  return { template_id: templateId, template: withDocId(tpl) }
}

/**
 * 模板 upsert：有 template_id 走 update，无走 create。
 * 权限在**服务内**判定（team_id 存在 → requirePerm task.manage；空 → requireAnyPerm role.manage）。
 * ACTION_META 里 task.template.upsert 的 auth 只含 'user'，dispatch 层不校验 team_id——
 * 全局模板保存依赖「team_id 空」路径，故权限判定收敛在本服务，漏在这里判就等于弱权限者也可建模板。
 */
export async function upsertTemplate(teamId: number | null, data: Record<string, unknown>, actor: Actor) {
  if (teamId) await requireScheduleManage(actor, teamId)
  else await requireRoleManageAny(actor)
  const tid = Number(data.template_id)
  if (Number.isInteger(tid) && tid > 0) return updateTemplate(teamId as number, tid, data, actor)
  return createTemplate(teamId as number, data, actor)
}

/** 清单内任务分页（旧端 lib/tasks/query.js:238 listTasks）—— { instances, total, page, page_size } */
export async function listTasksByList(
  teamId: number,
  listId: number,
  // 入参面即 unknown：数值归一/越界夹取全部收归 normalizePagination（含数字字符串容错）
  page: unknown = 1,
  pageSize: unknown = 20
) {
  const list = await getList(teamId, listId) // 清单不存在 → 404（旧端 getList 语义）
  const pg = normalizePagination(page, pageSize, { max: 100 })
  // task_list_id 为 MySQL integer（canon `integer?` → 生成迁移 table.integer().unsigned()），
  // 与模型声明 number | null 一致。此处 String(list.id) 是 SQLite 期遗留的显式转串
  // （当时列为 varchar + TEXT affinity，number 绑定会被落成 '8954.0' 而恒不匹配）；
  // MySQL 按列类型把 '8954' 归一为整数，比较结果不变，保留为防御写法（可清理项）。
  const base = TaskInstances.query().where('team_id', teamId).where('task_list_id', String(list.id))
  const q = alive(base)
  const total = (await q.clone().count('* as total'))[0]?.$extras?.total ?? 0
  const rows = await applyOffset(q.clone().orderBy('due_at', 'desc').orderBy('id', 'desc').limit(pg.limit), pg.skip) // 分页腿必须全序：due_at 可空且大量并列（清单手建任务恒 null），只按它排时两次 OFFSET 查询不保证同序 ⇒ 第二页与第一页重叠丢单；tiebreaker 取 id desc 与本文件另一条 due_at desc 分页腿同写法，根因与判据单源＝docs/方案/2026-10-13-Japa全量耗时账本与优化清单 §七.4
  const instances = rows.map(decorateInstance)
  return {
    instances,
    total: Number(total),
    page: pg.page,
    page_size: pg.pageSize,
  }
}

// ── TaskInstances ──────────────────────────────────────────
export async function createInstance(teamId: number, data: Record<string, unknown>, actor: Actor) {
  const templateId = Number(data.template_id)
  let tpl: TaskTemplates | null = null
  if (Number.isInteger(templateId) && templateId > 0) {
    tpl = await TaskTemplates.find(templateId)
    if (!tpl || tpl.team_id !== teamId) throw err.notFound('任务模板不存在')
  }

  const name = typeof data.name === 'string' ? data.name.trim() : (tpl?.name || '')
  if (!name) throw err.badRequest('任务名称必填')

  const assignees = normalizeIdList(data.assignee_ids)
  if (assignees.length) {
    const Members = (await import('../models/Members.js')).default
    const members = await Members.query().where('team_id', teamId).where('status', 'active').limit(CAP.TASK_SCAN)
    const ok = new Set(members.map((m) => Number(m.id)))
    for (const uid of assignees) {
      if (!ok.has(uid)) throw err.badRequest('存在非本店成员，无法指派')
    }
  }
  const rawListId = data.task_list_id
  let taskListId: number | null = null
  // 显式传清单 → 校验后落库；未传但走了模板 → 继承模板的清单归属（预期②）。
  const inheritListId = rawListId === undefined || rawListId === null || rawListId === ''
    ? (tpl?.task_list_id ?? null)
    : null
  if (rawListId !== undefined && rawListId !== null && rawListId !== '') {
    try { taskListId = (await getList(teamId, Number(rawListId))).id } catch { throw err.notFound('清单不存在') }
  } else if (inheritListId) {
    try { taskListId = (await getList(teamId, Number(inheritListId))).id } catch { taskListId = null }
  }

  // F1 容错：parent_id 数字字符串亦收；0/负 拒（parent_id=0 无实际语义，用 null）
  const parentIdNum = toIntInclZero(data.parent_id)
  // 真幂等（「甲」）：同店同人同令牌命中既有行即原样返回、不新建。
  const reused = await findReusableTask(teamId, actor.id, data.client_token)
  if (reused) { const d = decorateInstance(reused); return { instance_id: reused.id, instance: d } }
  // 只读预检（模板/成员/清单）全部在事务外，事务内只有「插实例 + 审计」两跳。
  const inst = await lucidDb.transaction(async (tx) => {
    const row = await TaskInstances.create({
      team_id: teamId,
      template_id: Number.isInteger(templateId) && templateId > 0 ? templateId : undefined,
      name: name.slice(0, 60),
      // 模板已无 rule_text/threshold（列已删除）→ 实例快照列只收调用方显式传值。
      // 两列保留供历史实例归档只读展示，不从模板继承。
      rule_text: typeof data.rule_text === 'string' ? data.rule_text.slice(0, 200) : null,
      threshold: typeof data.threshold === 'number' ? data.threshold : null,
      description: typeof data.description === 'string' ? data.description.slice(0, 500) : '',
      target: 'fixed',
      assignee_id: assignees[0] ?? toPositiveInt(data.assignee_id),
      assignee_ids: JSON.stringify(assignees),
      due_at: typeof data.due_at === 'string' ? data.due_at.slice(0, 20) : null,
      status: 'pending',
      reject_count: 0,
      notified: false,
      completed_at: null,
      completed_by: JSON.stringify([]),
      priority: typeof data.priority === 'string' ? data.priority.slice(0, 10) : 'P2',
      // task_list_id / parent_id 均为 MySQL integer（canon `integer?`，模型声明 number|null）；
      // 此处 String(...) 是 SQLite 期（varchar + TEXT affinity）遗留的显式转串，MySQL 按列类型
      // 归一，结果不变，保留为防御写法（可清理项）。字符串值穿 Lucid 列型声明＝框架签名边界。
      task_list_id: (taskListId === null ? null : String(taskListId)) as unknown as number | null,
      parent_id: (parentIdNum !== null ? String(parentIdNum) : null) as unknown as number | null,
      mode: Number(data.mode) === 1 ? 1 : 2,
      origin: 'manual',
      client_token: normalizeClientToken(data.client_token),
      verify_history: JSON.stringify([]),
      escalated_at: null,
      note: null,
      creator_id: actor.id,
      deleted_at: null,
      created_at: now(),
      updated_at: now(),
    }, { client: tx })
    await audit(actor, 'task_instance.create', 'task_instances', row.id, null, row.toJSON(), tx)
    return row
  })
  const created = decorateInstance(inst)
  return { instance_id: inst.id, instance: created }
}

/**
 * 实例列表分页（旧端 lib/tasks/query.js:83 listInstances）
 * —— { instances, total, page, page_size, overdue_count, today_count }。
 * 两个 *_count 是**当前筛选作用域的全量统计**（非当页），供列表角标直接展示。
 * staff 可见性：负责人/创建人/关注人/（店铺任务→当天值班人）；task.manage 全店。
 */
export async function listInstances(
  teamIds: number[],
  actor: Actor,
  opts: {
    assigneeId?: number
    status?: string
    completed?: boolean
    includeDeleted?: boolean
    page?: number
    pageSize?: number
    /** 角色维度（tab）：mine=负责人、created=创建人 */
    relation?: 'mine' | 'created'
    /** 管理态：跨店聚合时由调用方按「任一可见店持 task.manage」解析后传入；
     *  不传则按首个可见店判权（单店调用方兜底）。 */
    isAdmin?: boolean
    /** 时间窗：today = 今日未完成（due_at∈[今日00:00,次日00:00)）一次拉全，跳过分页，
     *  按截止时间从早到晚排序（今日时间轴）；角标/计数口径不变。 */
    timeScope?: 'today'
    /** 截止日期精确到日：控制器按 `YYYY-MM-DD` 白名单归一后传入，
     *  命中则按 due_at 当日窗 `[date 00:00, 次日 00:00)` 在**分页前**下沉过滤——谓词与
     *  timeScope:'today' 同款，只把锚点从「今天」换成入参日。留空／非法 = 不过滤。 */
    date?: string
    /** 来源过滤（工作台交接班任务卡片）：canon task_instance_origin 枚举值
     *  过滤必须下沉到 SQL 分页前——前端拉全量再本地过滤会让逾期任务挤出默认
     *  `due_at desc` + 20 条分页窗口。 */
    origin?: string
  } = {}
) {
  const pg = normalizePagination(opts.page, opts.pageSize ?? 20, { max: 100 })
  if (!teamIds.length) {
    return { instances: [], total: 0, page: pg.page, page_size: pg.pageSize, overdue_count: 0, today_count: 0 }
  }
  let isAdmin = opts.isAdmin
  if (isAdmin === undefined) {
    try { isAdmin = (await permsFor(actor, teamIds[0] ?? 0)).includes('task.manage') } catch { isAdmin = false }
  }

  const uid = Number(actor.id)
  // 【跨店「我负责的／我创建的」】人员列落 `members.id`：同一人在三家店就是三个不同主键，
  //   而 `actor.id` 只是「该微信首个 active 席位」那一枚。故把作用域展开成**该人全部 active 席位**，
  //   再进谓词——否则本人在别店的任务永远不出现在「全部店铺 + 我负责的」里（身份腿迁移后的回归）。
  //   展开不出来（无 openid／无席位）时退化为 [actor.id]，与本函数原行为一致。
  const selfRows = await actorMemberRows(actor)
  const uidScope = (() => {
    const ids = new Set<number>()
    if (Number.isFinite(uid) && uid > 0) ids.add(uid)
    for (const r of selfRows) {
      if (r.status !== 'active') continue
      const n = Number(r.id)
      if (Number.isFinite(n) && n > 0) ids.add(n)
    }
    return [...ids]
  })()
  // 可见性／归属／完成态四枚谓词的单源件＝`./lib/task-visibility.ts`（DP-01-A）：
  // 本函数只组子句，判据文本不在这里长。

  //  概念收口：删除 DUTY_EXISTS 运行时值班判定——target='store' 任务创建时已把

  const base = TaskInstances.query().whereIn('team_id', teamIds)
  base.whereNot('origin', 'punch')
  if (typeof opts.status === 'string' && opts.status) base.where('status', opts.status)
  // 已关闭退出默认列表口径：关闭 = 这条不做了，默认视图不该再占位；
  // 管理端「已关闭」筛选（显式 status=closed）仍按需查出，故用 else 分支而非无条件排除。
  else base.whereNot('status', 'closed')
  if (typeof opts.origin === 'string' && opts.origin) base.where('origin', opts.origin)
  if (!opts.includeDeleted) alive(base)

  // 日期筛选：due_at 当日窗，分页前收窄。作用域与 status／origin 同级
  //   ＝行集、total 与两枚 *_count 一起进该日窗（*_count 的既有口径本就是「当前筛选作用域的全量
  //   统计」，翻页恒定、随筛选而变）。历法非法值退化为不过滤＝宁回全集不误杀。
  const dayWin = typeof opts.date === 'string' ? dayWindow(opts.date) : null
  if (dayWin) {
    base.whereNotNull('due_at').where('due_at', '>=', dayWin.start).where('due_at', '<', dayWin.end)
  }

  // 可见性 + 角色维度 + 完成态全部在 SQL 层收窄：取 due_at 排序前 N 行再内存过滤会让
  // 老板「全部店铺」视图下自己负责/创建的老单排在窗口外 → 三视角全空。
  base.where((b: TaskFilterClause) => {
    if (!isAdmin) {
      b.where((x: TaskFilterClause) => {
        x.whereIn('creator_id', uidScope)
          .orWhere((y: TaskFilterClause) => {
            for (const id of uidScope) y.orWhereRaw(hasJsonId('assignee_ids'), [id])
          })
          .orWhere((y: TaskFilterClause) => {
            for (const id of uidScope) y.orWhereRaw(HANDOVER_SUBMITTER_EXISTS, [id])
          })
          .orWhere((y: TaskFilterClause) => {
            for (const id of uidScope) {
              y.orWhere((z: TaskFilterClause) => {
                matchLegacyAssignee(z, id)
              })
            }
          })
      })
    }
    if (opts.relation === 'mine') {
      b.where((x: TaskFilterClause) => {
        matchAssignee(x, uidScope)
      })
    } else if (opts.relation === 'created') {
      b.whereIn('creator_id', uidScope)
    }
    if (opts.assigneeId) {
      const target = Number(opts.assigneeId)
      b.where((x: TaskFilterClause) => matchAssignee(x, target))
    }
    if (opts.completed !== undefined && opts.completed !== null) {
      b.whereRaw(truthyFlag(opts.completed) ? `${COMPLETED_EXPR}` : `NOT ${COMPLETED_EXPR}`)
    }
  })

  // 今日时间窗（东八区本地墙面日）[今日00:00, 次日00:00)：today_count 角标与 time_scope=today 行集共用。
  // due_at 为 datetime 列，区间比较即排除 NULL（无截止的任务不进今日）。
  const todayStart = `${localWallDay()} 00:00:00`
  const todayEnd = `${localWallDay(1)} 00:00:00`

  const [totalRows, overdueRows, todayRows, rows] = await Promise.all([
    base.clone().count('* as total'),
    base.clone()
      .whereIn('status', UNFINISHED_STATUS)
      .whereNotNull('due_at')
      .where('due_at', '<', localWallNow())
      .count('* as total'),
    // 今日角标：同作用域内「到期时间落在今天」的未完结条数（与 overdue_count 同口径，
    // 前端不得按已加载页累加——翻页会让角标数字一路变大）。
    base.clone()
      .whereIn('status', UNFINISHED_STATUS)
      .whereNotNull('due_at')
      .where('due_at', '>=', todayStart)
      .where('due_at', '<', todayEnd)
      .count('* as total'),
    // time_scope=today（今日时间轴）：today 行集与角标同口径，**一次拉全**（500 上限），
    // 无分页 offset；排序 due_at 从早到晚（同日同刻按 id 稳定）。status 过滤走 base 的 completed
    // 约束（completed=true 联查时不致空集）——today 行集=角标口径（未完结）由前端 completed:false + 语义一致保证。
    opts.timeScope === 'today'
      ? base.clone()
          .whereNotNull('due_at')
          .where('due_at', '>=', todayStart)
          .where('due_at', '<', todayEnd)
          .orderBy('due_at', 'asc')
          .orderBy('id', 'asc')
          .limit(CAP.TASK_SCAN)
      : applyOffset(base.clone()
          .orderBy('due_at', 'desc')
          .orderBy('id', 'desc'), pg.skip)
          .limit(pg.limit),
  ])

  const instances = rows.map(decorateInstance)
  await enrichInstanceNames(instances)
  // 卡内混合时间线：核验记录 + 评论合流，条数按 system.list_activity_count 裁
  await attachTaskFeed(instances)
  return {
    instances,
    // today 模式一次拉全：total 即今日未完结条数（角标同口径），不再随页变化
    total: opts.timeScope === 'today'
      ? Number((todayRows[0] as unknown as AggregateRow)?.$extras?.total ?? 0)
      : Number((totalRows[0] as unknown as AggregateRow)?.$extras?.total ?? 0),
    page: pg.page,
    page_size: pg.pageSize,
    overdue_count: Number((overdueRows[0] as unknown as AggregateRow)?.$extras?.total ?? 0),
    today_count: Number((todayRows[0] as unknown as AggregateRow)?.$extras?.total ?? 0),
  }
}

/**
 * 今日我的待办
 * —— { date, pending, today_list, overdue_count, verify_count }。
 * verify_count = 当前可见店内「待核验」（status='submitted'）全量条数，
 * 供小程序待办 tab 红点与「待核验」入口计数（仅管理角色有意义；非管理角色恒 0）。
 */
export async function listTodayInstances(teamIds: number[], actor: Actor, dateStr?: string, isAdmin = false) {
  const d = dateStr || now().slice(0, 10)
  if (!teamIds.length) return { date: d, pending: [], today_list: [], overdue_count: 0, verify_count: 0 }
  // 待核验计数（与日期无关：待核验任务不因截止日滑动而消失，老板须能一直看到）
  let verifyCount = 0
  if (isAdmin) {
    const verifyRows = await alive(
      TaskInstances.query()
        .whereIn('team_id', teamIds)
        .whereNot('origin', 'punch')
        .where('status', 'submitted'),
    ).count('* as total')
    verifyCount = Number((verifyRows[0] as unknown as AggregateRow)?.$extras?.total ?? 0)
  }
  const rows = await alive(
    TaskInstances.query()
      .whereIn('team_id', teamIds)
      .whereNot('origin', 'punch')
      .whereRaw('due_at >= ? AND due_at <= ?', [`${d} 00:00:00`, `${d} 23:59:59`])
  )
    .orderBy('due_at', 'asc')
    .limit(CAP.TASK_SCAN)

  const uid = Number(actor.id)
  //  概念收口：删除 dutyCache 运行时值班判定——target='store' 任务创建时已把
  // 当天值班人固化进 assignee_ids，今日待办按负责人匹配即可（同列表口径）。
  const mine = rows.filter((it: TaskInstances) => {
    if (assigneeIdsOf(it).map(Number).includes(uid)) return true
    return false
  })
  const list = mine.filter((it: TaskInstances) => dateOf(it.due_at) === d && it.status !== 'closed')
  const pending = list.filter((it: TaskInstances) => it.status === 'pending' || it.status === 'rejected')
  const pendingRows = pending.map(decorateInstance)
  const todayRows = list.map(decorateInstance)
  return {
    date: d,
    pending: pendingRows,
    today_list: todayRows,
    overdue_count: list.filter((it: TaskInstances) => isOverdue(it)).length,
    verify_count: verifyCount,
  }
}

/**
  * 任务详情：响应体里必须有 instance 键（客户端按 `r.instance._id` 取值），
  * 不可把实例字段平铺到顶层。
 */
// ── 交接内容────────────────────────────────────
// 详情页据回链只读回显交接内容——交接数据由表单域自存（form_submissions 真值行），任务侧只读取、不复制副本，
// 与「表单填写数据由表单服务自存、使用方仅持查询凭证」的解耦方向一致。
// 字段标题按提交时钉死的 (schema_id, schema_version) 快照解读，避免表单改版后新旧内容标题错位。
export interface InstanceHandoverItem {
  field: string
  label: string
  type: string
  text: string
  /** image 类型的原始值（相对路径数组，前端经 resolveUploadUrl 转可渲染地址后出图）。 */
  images?: string[]
}

/** 一份交接内容（= 一个下班打卡提交的 form_submissions 行）。 */
export interface InstanceHandoverSubmission {
  user_id: number
  /** 交班人姓名（服务端派生，前端不再按 member.list 反查；口径同 _creator_name）。 */
  user_name: string
  created_at: string | null
  slot: string
  /** remark 恒定 null：该列在交接班域无写入点（展示契约保留字段，前端 v-if 自然不渲染）。 */
  remark: null
  items: InstanceHandoverItem[]
}

/** 交接内容值 → 可读文本（seed 在用 4 类长文本；其余类型给等价降级，不抛错）。 */
function handoverValueText(type: string, value: unknown): string {
  if (value === null || value === undefined) return ''
  if (Array.isArray(value)) {
    if (type === 'image') return value.length ? `${value.length} 张图片` : ''
    return value.map((v) => String(v)).filter(Boolean).join('、')
  }
  return String(value).trim()
}

/**
 * 交接内容里的图片值 → 相对路径数组。
 * 图片地址不下发 → 前端有图也只显示一行字。这里把原值带出去交给前端渲染。
 * 兼容数组（多图）与单值（历史数据）；非 image 类型恒空。
 */
function handoverValueImages(type: string, value: unknown): string[] {
  if (type !== 'image' || value === null || value === undefined) return []
  const raw = Array.isArray(value) ? value : [value]
  return raw.map((v) => String(v ?? '').trim()).filter(Boolean)
}

/** 读取本实例关联的全部交接内容（无回链行 → 空数组，前端整块不渲染）。
 *  多份口径：当班每人各填一份，
 *  全部行的 task_instance_id 指向同一条会签任务，故此处按回链读**所有**真值行（按提交先后升序），
  *  须读取全部回链行，不能只取第一条，否则关门班那份在会签页看不见。 */
async function loadInstanceHandovers(teamId: number, instanceId: number): Promise<InstanceHandoverSubmission[]> {
  const rows = await FormSubmissions.query()
    .where('team_id', teamId)
    .where('task_instance_id', instanceId)
    .orderBy('submitted_at', 'asc')

  // 同一表单版本的 rules 只解析一次（多份内容通常同版本，避免逐行重复取快照）
  const rulesCache = new Map<string, Array<Record<string, unknown>>>()
  const userIds: number[] = []
  const submissions: Array<{ row: FormSubmissions; items: InstanceHandoverItem[] }> = []

  for (const row of rows) {
    let content: Record<string, unknown> = {}
    try {
      const parsed = typeof row.content === 'string' ? JSON.parse(row.content) : row.content
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        content = parsed as Record<string, unknown>
      }
    } catch { content = {} }

    const cacheKey = `${row.schema_id}:${row.schema_version}`
    let rules = rulesCache.get(cacheKey)
    if (rules === undefined) {
      const snap = await getVersionSnapshot(row.schema_id, row.schema_version)
      try {
        rules = snap ? parseRules(snap.form_rules, '交接表单快照') : []
      } catch { rules = [] }
      rulesCache.set(cacheKey, rules)
    }

    const items: InstanceHandoverItem[] = []
    for (const r of rules) {
      const field = String(r?.field ?? '')
      if (!field) continue
      const type = String(r?.type ?? '')
      const text = handoverValueText(type, content[field])
      const images = handoverValueImages(type, content[field])
      // 空值不占行（表单字段必填，正常均有值；历史缺字段不显示空标签）
      if (!text && !images.length) continue
      items.push({ field, label: String(r?.title ?? field), type, text, images })
    }

    if (!items.length) {
      for (const [field, value] of Object.entries(content)) {
        const text = handoverValueText('', value)
        if (text) items.push({ field, label: field, type: '', text })
      }
    }

    submissions.push({ row, items })
  }

  // 提交人只认 form_submissions.submitted_by。
  const uidOf: Array<number | null> = []
  for (const s of submissions) {
    const uid = s.row.submitted_by
    uidOf.push(uid)
    if (uid != null) userIds.push(uid)
  }
  const nameMap = userIds.length ? await namesOfUserIds([...new Set(userIds)]) : {}

  return submissions.map((s, i) => {
    const uid = uidOf[i]
    return {
      user_id: uid ?? 0,
      user_name: uid != null ? nameOf(nameMap, uid) : '',
      created_at: s.row.submitted_at ?? s.row.created_at ?? null,
      slot: s.row.slot,
      remark: null,
      items: s.items,
    }
  })
}


export async function getInstanceDetail(teamId: number, instanceId: unknown, actor: Actor) {
  const inst = await getInstance(teamId, instanceId)
  if (!(await canViewInstance(actor, teamId, inst))) throw err.forbidden('无权查看该任务')

  // 评论读取收归统一 CommentsService（；user_name 由 preload('user') 供给，
  // 取代原 namesOfUserIds 批量反查——admin-web 侧已有 `|| '#'+user_id` 兜底，小程序走本地 memberName）
  const { listComments } = await import('./CommentsService.js')
  const { comments: commentRows } = await listComments({ moduleType: 'task', moduleId: inst.id, teamId })

  // 前端改由 form-mount-panel 自行解析 task_complete 挂载（form_submission.resolveForRef）。
  // 其他任务无回链行 → 空数组，前端整块不渲染）
  const handovers = await loadInstanceHandovers(teamId, inst.id)

  const detail = decorateInstance(inst)
  await enrichInstanceNames([detail])

  return {
    instance: detail,
    comments: commentRows,
    handovers,
  }
}

/**
 * 宽松真值判定：兼容 boolean / number(0/1) / 字符串（'true'/'false'/'1'/'0'/'1.0'）三种形态。
 * 用于查询选项等外部入参（如 listInstances 的 opts.completed），非数据库列读取。
 * 与 alive() 互补：软删统一按 deleted_at IS NULL 判定（task_instances 无 `deleted` 列）。
 */
function truthyFlag(v: unknown): boolean {
  if (v === null || v === undefined) return false
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase()
    if (s === '' || s === 'false' || s === 'null' || s === 'undefined') return false
    // 字符串形态走数值归一化：'0'/'0.0' 判假，'1'/'1.0' 判真（兼容文本形态的 0/1）。
    const n = Number(s)
    if (Number.isFinite(n)) return n !== 0
    return true
  }
  return Boolean(v)
}

/** 读取实例（校验归属 + 未软删，旧端 base.js:218 getInstance）。 */
export async function getInstance(teamId: number, instanceId: unknown, trx?: unknown): Promise<TaskInstances> {
  if (instanceId === undefined || instanceId === null || instanceId === '') throw err.badRequest('缺少任务实例 ID')
  const id = Number(instanceId)
  let query = TaskInstances.query()
  if (trx) query = query.useTransaction(trx as never)
  const inst = Number.isInteger(id) && id > 0 ? await query.where('id', id).first() : null
  if (!inst || inst.team_id !== teamId) throw err.notFound('任务不存在')
  if (inst.deleted_at) throw err.notFound('任务不存在')
  return inst
}

/**
 * 更新任务（标题/描述/优先级/assignees/list_id 等）
 * 旧端 lib/tasks/instance.js:125 —— 门禁 canEditInstance（仅创建人或负责人），
 * 返回 { instance_id, instance }（实例在 instance 键下，与 detail 同构）。
 */
export async function updateInstance(teamId: number, instanceId: unknown, data: Record<string, unknown>, actor: Actor) {
  const inst = await getInstance(teamId, instanceId)
  if (!canEditInstance(actor, inst)) throw err.forbidden('仅创建人或负责人可编辑任务')
  const before = inst.toJSON()

  if (typeof data.name === 'string' && data.name.trim()) inst.name = data.name.trim().slice(0, 100)
  if (typeof data.description === 'string') inst.description = data.description.slice(0, 1000)
  if (typeof data.priority === 'string') inst.priority = data.priority.slice(0, 10)
  if (typeof data.rule_text === 'string') inst.rule_text = data.rule_text.slice(0, 200)
  // F1 容错：task_list_id / assignee_id 数字字符串亦收（null 分支保留原语义）
  const taskListIdNum = toIntInclZero(data.task_list_id)
  if (taskListIdNum !== null || data.task_list_id === null) {
    // String(...) 为 SQLite 期遗留防御写法（MySQL 按列型归一），字符串值穿 Lucid 列型声明＝框架签名边界
    inst.task_list_id = (data.task_list_id === null ? null : String(taskListIdNum)) as unknown as number | null
  }
  if (typeof data.due_at === 'string') inst.due_at = data.due_at.slice(0, 20)
  const assigneeIdNum = toIntInclZero(data.assignee_id)
  if (assigneeIdNum !== null || data.assignee_id === null) inst.assignee_id = assigneeIdNum ?? null
  if (Array.isArray(data.assignee_ids)) inst.assignee_ids = JSON.stringify(data.assignee_ids)
  //   entity_follows）随关注面删除移除；task.update 不再认识 follower_ids 入参。
  await lucidDb.transaction(async (tx) => {
    inst.updated_at = now()
    inst.useTransaction(tx as never)
    await inst.save()
    await audit(actor, 'task_instance.update', 'task_instances', inst.id, before, inst.toJSON(), tx)
  })
  const updated = decorateInstance(inst)
  return { instance_id: inst.id, instance: updated }
}

/**
  * 完成任务
 * —— mode=1 会签：当前用户加入 completed_by，全员签署才置 completed_at；
 *    mode=2 或签：任一负责人完成即置 completed_at。
  * 状态：置了 completed_at 才转 verified，不得无条件写 'completed'（与契约不符）。
 *
 *  §11.3 完成校验链（顺序不可颠倒）：
 *   → 4 会签/或签语义 → 5 落库（trx 模式入事务）→ 6 emit
 *   —— trx 模式下不在事务内 emit（消费方会读到未提交数据）：改由调用方 commit 后
 *      调 emitTaskCompleted(返回值.emit)（PunchService.submitPunch 编排，§11.5）。
 *
 */
export async function completeInstance(
  teamId: number,
  instanceId: unknown,
  actor: Actor,
  ctx?: Record<string, unknown>,
  trx?: unknown,
  /** Phase 5：提前完成强确认（409 needConfirm 后前端二次提交时传 true） */
  earlyConfirm?: boolean,
  /** Phase 5：提前原因（D8 必填；earlyConfirm=true 时需非空） */
  earlyReason?: string,
) {
  const inst = trx
    ? await TaskInstances.query().useTransaction(trx as never).where('id', Number(instanceId)).where('team_id', teamId).first()
    : await getInstance(teamId, instanceId)
  if (!inst || inst.deleted_at) throw err.notFound('任务不存在')

  // 时间窗：available_at + allow_early 三分支
  if (inst.available_at) {
    const nowTs = new Date()
    const avail = new Date(inst.available_at)
    if (nowTs < avail) {
      // 查 allow_early（实例覆盖 → 模板 → 默认 false）
      let allowEarly = inst.allow_early
      if (allowEarly == null) {
        const tpl = await TaskTemplates.find(inst.template_id)
        allowEarly = tpl?.allow_early ?? false
      }
      if (!allowEarly) {
        throw err.badRequest(`未到可完成时间（${inst.available_at}）`)
      }
      if (!earlyConfirm) {
        throw err.conflict(`可提前完成，但需确认（needConfirm=true）`)
      }
      // 放行：early_reason 必填（D8）
      if (!earlyReason || !earlyReason.trim()) {
        throw err.badRequest('提前完成需填写原因')
      }
    }
  }

  const uid = Number(actor.id)

  //  概念收口：删除 target='store' 运行时值班门禁——负责人已固化在 assignee_ids，
  // 统一按负责人校验（会签 completed_by 累积语义不变）。
  if (!assigneeIdsOf(inst).map(Number).includes(uid)) {
    throw err.forbidden('仅任务负责人可操作')
  }
  if (inst.status === 'closed') throw err.conflict('任务已关闭，无需完成')
  if (inst.completed_at) throw err.conflict('任务已完成')

  // 表单核验唯一入口 = task.submit（submitInstance → task_complete form_mount + AI 核验），
  // 否则挂了表单的模板可整条跳过核验直接完成任务。
  if (inst.business_type !== 'punch' && inst.origin !== 'punch' && inst.template_id != null) {
    const { resolveMounts } = await import('./FormSubmissionService.js')
    const completeMounts = await resolveMounts('task_complete', {
      teamId, refType: 'task_template', refId: inst.template_id,
    })
    if (completeMounts.length > 0) {
      throw err.badRequest('该任务需填写表单完成核验，请通过表单提交完成')
    }
  }

  // 扩展校验器（§11.3 依赖倒置）：business_type 注册的 validator 消费 ctx。
  const validator = inst.business_type ? completeValidators.get(inst.business_type) : undefined
  if (validator) await validator(inst, ctx ?? {}, actor)

  //  会签签署的「读快照 → 计算 → 覆写」必须在**同一事务内**以行锁串行化。
  // 无锁时两笔并发各自基于同一份旧 completed_by 计算后互相覆盖（lost update）
  // → 只留一人签名、completed_at 恒 null → 任务永久卡 pending，且两请求都返回成功（静默）。
  // 前置校验（时间窗/权限/挂载/扩展校验器）保持在事务外（validator 可能外部调用，且失败应快速返回）。
  const ts = now()
  const runInTransaction = async (tx: unknown) => {
    // 锁内重读：并发签署在此串行化（后到者拿到已含前者签名的行）
    const cur = await TaskInstances.query({ client: tx as never })
      .where('id', Number(instanceId))
      .where('team_id', teamId)
      .forUpdate()
      .first()
    if (!cur || cur.deleted_at) throw err.notFound('任务不存在')
    // 锁内复检：并发下权限/终态可能已被前者改变
    if (!assigneeIdsOf(cur).map(Number).includes(uid)) throw err.forbidden('仅任务负责人可操作')
    if (cur.completed_at) throw err.conflict('任务已完成')
    if (Number(cur.mode) === 1 && parseIds(cur.completed_by).map(Number).includes(uid)) {
      throw err.conflict('您已完成该任务的会签')
    }

    const before = cur.toJSON()
    const signed = parseIds(cur.completed_by).map((x) => Number(x))
    let completedAt: string | null = null

    if (Number(cur.mode) === 1) {
      signed.push(uid)
      const ids = assigneeIdsOf(cur).map(Number)
      if (ids.length && ids.every((x) => signed.includes(x))) completedAt = ts
    } else {
      if (!signed.includes(uid)) signed.push(uid)
      completedAt = ts
    }

    cur.completed_by = JSON.stringify(signed)
    cur.completed_at = completedAt
    if (completedAt) cur.status = 'verified'
    // Phase 5：提前完成标记（earlyConfirm 即表示提前）
    if (earlyConfirm) {
      cur.early_completed = true
      cur.early_reason = earlyReason ?? null
    }
    // Phase 5：完成性质判定（在完成时刻一次性落库；与 task_escalate 正交）
    if (completedAt) {
      const nowTs = new Date(ts).getTime()
      const availTs = cur.available_at ? new Date(cur.available_at).getTime() : null
      const dueTs = cur.due_at ? new Date(cur.due_at).getTime() : null
      if (earlyConfirm || (availTs != null && nowTs < availTs)) {
        cur.completion_nature = 'early'
      } else if (dueTs != null && nowTs > dueTs) {
        cur.completion_nature = 'overdue'
      } else {
        cur.completion_nature = 'normal'
      }
    }
    cur.updated_at = ts
    cur.useTransaction(tx as never)
    await cur.save()
    await audit(actor, 'task_instance.complete', 'task_instances', cur.id, before, cur.toJSON(), tx)
    return { signed, completedAt, status: cur.status }
  }

  // 有外部 trx（PunchService 单事务编排）→ 复用；无 → 自建事务（UI 的 task.complete 路径）
  const { signed, completedAt, status } = trx
    ? await runInTransaction(trx)
    : await lucidDb.transaction((tx) => runInTransaction(tx))

  // emit task:completed — 会签场景下仅在签满时 emit（completedAt 非 null 时）。
  // trx 模式：事务内不 emit（消费方会读到未提交数据），payload 随返回值交给调用方 commit 后 emit。
  const emitPayload: TaskCompletedPayload | null = completedAt
    ? {
        instanceId: inst.id,
        teamId: inst.team_id,
        completedBy: uid,
        completedByList: signed,
        origin: inst.origin,
        businessType: inst.business_type,
        businessId: inst.business_id,
        completedAt: completedAt,
      }
    : null
  if (completedAt && !trx && emitPayload) emitTaskCompleted(emitPayload)
  // status 取事务内实际落库值（事务外快照在并发下可能陈旧）
  return { instance_id: inst.id, status, completed: !!completedAt, completed_at: completedAt, emit: trx && completedAt ? emitPayload : undefined }
}

/** 重启任务（门禁 canEditInstance）。completed_by 同步清空：它既是会签完成判据
 *  也是重复签署拦截依据，保留会让原签署人重启后恒被「您已完成该任务的会签」挡死。 */
export async function restartInstance(teamId: number, instanceId: unknown, actor: Actor) {
  const inst = await getInstance(teamId, instanceId)
  if (!canEditInstance(actor, inst)) throw err.forbidden('仅创建人或负责人可操作')
  const before = inst.toJSON()
  inst.status = 'pending'
  inst.completed_at = null
  inst.completed_by = JSON.stringify([])
  inst.escalated_at = null
  inst.reject_count = 0
  inst.updated_at = now()
  await inst.save()
  await audit(actor, 'task_instance.restart', 'task_instances', inst.id, before, inst.toJSON())
  return { instance_id: inst.id, status: inst.status, completed_at: null }
}

/** 旧端 base.js:247 validateMembers —— 成员须为本店 active 成员（取值域＝members.id）。 */
async function validateMemberIds(teamId: number, ids: number[]): Promise<void> {
  if (!ids.length) return
  const members = await listMembers(teamId)
  const ok = new Set(members.map((m) => Number(m.id)))
  for (const uid of ids) {
    if (!ok.has(Number(uid))) throw err.badRequest('存在非本店成员，无法指派')
  }
}

/**
  * 成员增删通用。
 * 门禁默认 canManageInstance（创建人/负责人/本店 task.manage）；成员须为本店 active；
  * 重复加入/移除不在列表中的人 → 409（不可静默成功）。
  * @param field 'assignee'
 * @param op   'add' | 'remove'
 */
async function mutateMembers(
  teamId: number,
  instanceId: unknown,
  userId: number,
  actor: Actor,
  field: 'assignee',
  op: 'add' | 'remove'
) {
  const uid = Number(userId)
  if (!Number.isInteger(uid) || uid < 1) throw err.badRequest('缺少用户 ID')
  const key = `${field}_ids`

  // 锁内重读→改→整列覆写必须在同一事务内：forUpdate 的行锁只在事务中持续，
  // 无事务时锁随 SELECT 立即释放，两笔并发各自基于同一份旧数组互相覆盖（lost update）
  const runInTransaction = async (tx: unknown) => {
    if (instanceId === undefined || instanceId === null || instanceId === '') throw err.badRequest('缺少任务实例 ID')
    const id = Number(instanceId)
    const inst = Number.isInteger(id) && id > 0
      ? await TaskInstances.query({ client: tx as never })
        .where('id', id).where('team_id', teamId).forUpdate().first()
      : null
    if (!inst || inst.deleted_at) throw err.notFound('任务不存在')

    if (!(await canManageInstance(actor, teamId, inst))) throw err.forbidden('无权修改任务成员')
    await validateMemberIds(teamId, [uid])

    const base = assigneeIdsOf(inst).map(Number)

    if (op === 'add' && base.includes(uid)) throw err.conflict('用户已在任务中')
    if (op === 'remove' && !base.includes(uid)) throw err.conflict('用户不在任务中')

    const ids = op === 'add' ? [...base, uid] : base.filter((x) => x !== uid)
    const before = inst.toJSON()
    inst.assignee_ids = JSON.stringify(ids)
    inst.assignee_id = ids[0] ?? null
    inst.updated_at = now()
    inst.useTransaction(tx as never)
    await inst.save()
    await audit(actor, `task_instance.${field}.${op}`, 'task_instances', inst.id, before, inst.toJSON(), tx)
    return { instance_id: inst.id, ids }
  }

  const { instance_id, ids } = await lucidDb.transaction(runInTransaction)
  return { instance_id, [key]: ids }
}

/** 新增负责人 */
export async function addAssignee(teamId: number, instanceId: unknown, userId: number, actor: Actor) {
  return mutateMembers(teamId, instanceId, userId, actor, 'assignee', 'add')
}

/** 移除负责人 */
export async function removeAssignee(teamId: number, instanceId: unknown, userId: number, actor: Actor) {
  return mutateMembers(teamId, instanceId, userId, actor, 'assignee', 'remove')
}

// ── 内部 helper ──────────────────────────────────────────

function parseHistory(raw: string | null): unknown[] {
  try { return raw ? JSON.parse(raw) : [] } catch { return [] }
}
async function pushVerifyHistory(raw: string | null, rec: Record<string, unknown>, teamId?: number | null): Promise<string> {
  const arr = parseHistory(raw)
  arr.push(rec)
  const max = await (await import('./ConfigService.js')).taskMaxVerifyHistory(teamId)
  if (arr.length > max) arr.splice(0, arr.length - max)
  return JSON.stringify(arr)
}

function buildLegacyContent(data: Record<string, unknown>, formRules: Record<string, unknown>[]): Record<string, unknown> {
  const out: Record<string, unknown> = {}
  const imageFields = formRules.filter((r) => r.type === 'image')
  const fileIds = Array.isArray(data.file_ids) ? data.file_ids : []
  const firstFileId = typeof fileIds[0] === 'string' ? fileIds[0] : null
  const checkpointPhotos = Array.isArray(data.checkpoint_photos) ? data.checkpoint_photos : []

  for (const field of imageFields) {
    const fieldName = String(field.field ?? '')
    const cp = checkpointPhotos.find((p) => p && p.key === fieldName && p.file_id)
    if (cp) {
      const url = uploadUrl(String(cp.file_id))
      if (url) { out[fieldName] = [url]; continue }
    }
    if (firstFileId && imageFields.length === 1) {
      const url = uploadUrl(String(firstFileId))
      if (url) { out[fieldName] = [url]; continue }
    }
    if (typeof data.image_url === 'string') {
      const u = (data.image_url as string).trim()
      if (u.startsWith('/uploads/')) out[fieldName] = [u]
    }
  }

  if (typeof data.note === 'string') out.note = data.note.trim()
  return out
}

function extractFirstImageUrl(content: Record<string, unknown>): string | null {
  for (const v of Object.values(content)) {
    if (Array.isArray(v) && typeof v[0] === 'string' && v[0].startsWith('/uploads/')) {
      return v[0]
    }
  }
  return null
}

/**
 * 会签签署计算（submitInstance 专用，与 completeInstance 的 mode=1 分支同款语义）。
 *
 * 会签（mode=1）= 全员各自签署，全员签满才算完成；或签（mode=2）= 任一签署即完成。
 * 返回：签署后的 completed_by 列表 + 完成时刻（未签满为 null）+ 是否重复签署。
 * 调用方负责落库与 emit（两分支的落库/返回形态不同，故不在此函数内写库）。
 */
function _applyCountersignSign(
  inst: TaskInstances,
  uid: number,
): { signed: number[]; completedAt: string | null; alreadySigned: boolean } {
  const signed = parseIds(inst.completed_by).map((x) => Number(x))
  if (Number(inst.mode) === 1) {
    if (signed.includes(uid)) return { signed, completedAt: null, alreadySigned: true }
    signed.push(uid)
    const ids = assigneeIdsOf(inst).map(Number)
    const allSigned = ids.length > 0 && ids.every((x) => signed.includes(x))
    return { signed, completedAt: allSigned ? now() : null, alreadySigned: false }
  }
  // 或签（mode=2）：单人提交即完成（保持既有行为）
  return { signed: signed.includes(uid) ? signed : [...signed, uid], completedAt: now(), alreadySigned: false }
}

// ── submit（核心闭环：目标=team 走当日值班门禁，assignee 分支走本人/assignee_ids 校验） ──
export async function submitInstance(
  teamId: number,
  instanceId: number,
  data: Record<string, unknown>,
  actor: Actor,
  /** 外部事务（编排方单事务用）：传入时被调方不自开第二层事务，且 task:completed 随返回值
   *  的 `emit` 交调用方在 commit 后发（同 completeInstance 契约）。
   *  task:escalated 不在双模契约内（现无编排调用方会走到升级分支），将来需要时补返回值。 */
  trx?: unknown,
) {
  const inst = await TaskInstances.find(instanceId)
  // 软删按 deleted_at IS NULL 判定（canon 声明 task_instances.deleted_at 为 datetime?，
  // 无 `deleted` 列）
  if (!inst || inst.team_id !== teamId || inst.deleted_at) throw err.notFound('任务不存在')

  // 权限：负责人已固化在 assignee_ids（target='store' 亦然）；
  // 仅本人 assignee/assignee_ids 匹配
  const uid = Number(actor.id)
  if (!assigneeIdsOf(inst).map(Number).includes(uid)) throw err.forbidden('只能提交自己的任务')

  // 终态保护（closed = 管理端关闭的业务终态）
  if (inst.status === 'closed') throw err.conflict('任务已关闭，无需提交')
  if (inst.status === 'verified' || inst.status === 'escalated') throw err.conflict('任务已完成或已升级，无需提交')

  // 会签重复签署前置拦截（在落库/attach 之前，避免重复提交产生多余表单记录）。
  // 待核验（submitted）期间放行本人重交——「提交即签署」后签署已入 completed_by，
  // 不放开会让「交完想改」被 409 挡死；重交按 submitted_by upsert 覆盖本人那份，签署按人去重。
  if (Number(inst.mode) === 1 && inst.status !== 'submitted'
    && parseIds(inst.completed_by).map(Number).includes(uid)) {
    throw err.conflict('您已完成该任务的会签')
  }

  if (inst.business_type === 'punch' || inst.origin === 'punch') {
    throw err.badRequest('打卡任务请通过打卡入口提交')
  }

  // 查模板
  let tpl: TaskTemplates | null = null
  if (inst.template_id != null) tpl = await TaskTemplates.find(inst.template_id)

  const note = typeof data.note === 'string' ? data.note.trim().slice(0, 200) : null
  // F1 容错：file_ids 单数字 / 数组首元素，数字字符串亦收
  const _firstFileId = Array.isArray(data.file_ids) ? data.file_ids[0] : undefined
  const photoFileId = toPositiveInt(data.file_ids) ?? toPositiveInt(_firstFileId)

  const ts = now()

  // 先查模板级 task_complete form_mount — 有挂载走 attach 路径（表单核验），
  // 无挂载 → fallback 到下方 simple 直接 verified。
  let resolvedMounts: ResolvedMountWithRules[] = []
  if (tpl) {
    resolvedMounts = await resolveMounts('task_complete', {
      teamId, refType: 'task_template', refId: tpl.id,
    })
  }

  // 甲裁：表单无 aiCheck 字段 ⇒ 免 AI 核验、提交即完成（会签语义保留、签满才 verified）。
  // 判据单源＝FormSubmissionService.ts:153 的 aiFields 谓词（type==='image' && aiCheck.enabled）；
  // 两处谓词字面同源、禁改一处漏一处。runForm 与 emit 闸共用本位。
  const hasAiFields = resolvedMounts.some((m) =>
    m.formRules.some((r) => r.type === 'image' && r.aiCheck?.enabled === true),
  )

  // simple：无模板 / 模板无 task_complete form_mount → 无需核验，直接完成
  //  P1-2：会签（mode=1）提交 = 签署 —— 累积 completed_by，签满才置 verified/completed_at
  //   会签不得单人无条件 verified，completed_by 必须累积签署人。
  if (!tpl || resolvedMounts.length === 0) {
    //  AUD2-P0-3：会签累积是「读快照 → 内存计算 → 全量覆写」，与 completeInstance 同款
    // 丢更新形态——无事务时 forUpdate 的锁随 SELECT 立即释放，两笔并发各自基于旧 completed_by
    // 覆写 → 只留一人签名、completed_at 恒 null（任务永久卡 pending），且两请求都返回成功。
    const runSimple = async (tx: unknown) => {
      const cur = await TaskInstances.query({ client: tx as never })
        .where('id', instanceId).where('team_id', teamId).forUpdate().first()
      if (!cur || cur.deleted_at) throw err.notFound('任务不存在')
      // 锁内复检：并发下权限/终态/签署态可能已被前者改变
      if (!assigneeIdsOf(cur).map(Number).includes(uid)) throw err.forbidden('只能提交自己的任务')
      if (cur.status === 'closed') throw err.conflict('任务已关闭，无需提交')
      if (cur.status === 'verified' || cur.status === 'escalated') throw err.conflict('任务已完成或已升级，无需提交')
      if (Number(cur.mode) === 1 && parseIds(cur.completed_by).map(Number).includes(uid)) {
        throw err.conflict('您已完成该任务的会签')
      }

      const before = cur.toJSON()
      const { signed, completedAt } = _applyCountersignSign(cur, uid)
      cur.completed_by = JSON.stringify(signed)
      cur.completed_at = completedAt
      // 会签未签满：不改 status（保持 pending，等其余负责人签署）；签满/或签 → verified
      cur.status = completedAt ? 'verified' : 'pending'
      cur.note = note
      if (photoFileId) cur.photo_file_id = photoFileId
      cur.updated_at = ts
      cur.useTransaction(tx as never)
      await cur.save()
      await audit(actor, 'task.submit', 'task_instances', instanceId, before, cur.toJSON(), tx)
      return { status: cur.status, teamId: cur.team_id, origin: cur.origin, businessType: cur.business_type, businessId: cur.business_id, signed, completedAt }
    }

    const r = trx ? await runSimple(trx) : await lucidDb.transaction(runSimple)

    // Phase 6：仅在任务真正完成（completedAt 非 null）时 emit task:completed。
    // 事务内不发（消费方会读到未提交数据）：自建事务 → commit 后本机发；外部 trx → 随返回值 emit 交调用方发。
    const emitPayload: TaskCompletedPayload | null = r.completedAt
      ? {
          instanceId,
          teamId: r.teamId,
          completedBy: uid,
          completedByList: r.signed,
          origin: r.origin,
          businessType: r.businessType,
          businessId: r.businessId,
          completedAt: r.completedAt,
        }
      : null
    if (emitPayload && !trx) emitTaskCompleted(emitPayload)

    return { instance_id: instanceId, status: r.status, ...(trx && emitPayload ? { emit: emitPayload } : {}) }
  }

  // Phase 4 inspection → FormSubmissionService.attach 统一走表单挂载 + AI 核验
  let attachContent: Record<string, unknown>
  if (data.form_content && typeof data.form_content === 'object' && !Array.isArray(data.form_content)) {
    attachContent = data.form_content as Record<string, unknown>
  } else {
    // 上面分支已对 resolvedMounts.length === 0 提前返回，此处首项必存在；异常缺项按空规则集兜底
    const firstMount = resolvedMounts[0]
    attachContent = buildLegacyContent(data, firstMount ? firstMount.formRules : [])
  }

  let aiStatus: string | null = null
  let aiResultJson: string | null = null
  // attach 必须留在事务外：内部先做 inspectImages() 外部 AI 调用再写库，
  // 裹进事务＝整段 AI 网络延迟期间持有 task_instances 行锁（残余风险换取这一点）。
  try {
    const sub = await attach({
      teamId, slot: 'task_complete',
      refType: 'task_instance', refId: instanceId,
      content: attachContent, submittedBy: uid,
    })
    aiStatus = sub.ai_status
    aiResultJson = sub.ai_result
  } catch (e: unknown) {
    // 校验类 400（必填缺失/选项非法等用户可纠正错误）必须上抛——吞成 skipped
    // 会把非法提交谎报为「已提交」且表单行根本没落库（审计 N-06）；
    // 非校验类（DB/网络等系统错）维持宽松放行 + 落日志，不误伤提交可用性。
    if (e instanceof ApiError && e.code === 400) throw e
    logger.warn({ err: e, instanceId, teamId }, '[task] submitInstance attach 系统异常，按 skipped 放行')
    aiStatus = 'skipped'
  }

  // 升级门槛在事务外预读（与行无关的配置），锁内只做「重读 → 计数 → 落库」
  const Cfg = await import('./ConfigService.js')
  const escalateOn = await Cfg.taskEscalateEnabled(teamId)
  const maxReject = await Cfg.taskMaxReject(teamId)
  const imageUrl = extractFirstImageUrl(attachContent)

  const runForm = async (tx: unknown) => {
    const cur = await TaskInstances.query({ client: tx as never })
      .where('id', instanceId).where('team_id', teamId).forUpdate().first()
    if (!cur || cur.deleted_at) throw err.notFound('任务不存在')
    // 锁内复检：attach 期间（含外部 AI 调用）状态可能已被并发推进
    if (!assigneeIdsOf(cur).map(Number).includes(uid)) throw err.forbidden('只能提交自己的任务')
    if (cur.status === 'closed') throw err.conflict('任务已关闭，无需提交')
    if (cur.status === 'verified' || cur.status === 'escalated') throw err.conflict('任务已完成或已升级，无需提交')
    // 会签重复签署拦截：仅终局后拦。待核验（submitted）期间允许本人重交——
    // 「提交即签署」后签署已入 completed_by，不放开会让「交完想改」被 409 挡死。
    // 重交由 form_submissions 按 submitted_by upsert 覆盖本人那份，签署按人去重不重复计。
    if (Number(cur.mode) === 1 && cur.status !== 'submitted'
      && parseIds(cur.completed_by).map(Number).includes(uid)) {
      throw err.conflict('您已完成该任务的会签')
    }

    let status: 'submitted' | 'verified' | 'rejected' | 'escalated'
    let escalatedReason: string | null = null

    if (!hasAiFields) {
      // 甲裁：无 aiCheck 字段 ⇒ 视同 AI passed，走 _applyCountersignSign 推进签署
      //（或签/签满 ⇒ verified；会签未签满 ⇒ finalStatus='submitted'，等其他负责人）
      status = 'verified'
    } else if (!aiStatus || aiStatus === 'skipped') {
      status = 'submitted'
    } else if (aiStatus === 'passed') {
      status = 'verified'
    } else {
      // reject_count 以锁内重读值为基准：无锁时并发双驳会把 2 吞成 1 → 超拒升级门槛被架空
      const newRejectCount = (cur.reject_count || 0) + 1
// 超拒升级受 task.escalate_enabled 控制（关闭时恒 rejected 一直退回重做，D2）
      status = escalateOn && newRejectCount >= maxReject ? 'escalated' : 'rejected'
      if (status === 'escalated') escalatedReason = `连续 ${newRejectCount} 次核验不通过`
    }

    // 「提交即签署，核验不通过打回未签署」：
    //   提交被受理（转人工核验 submitted / AI 通过 verified）即记提交人签署，签署与完成判定解耦；
    //   AI 不通过（rejected/escalated）不记签署（本份已打回，员工须重交）。
    //   完成判定仍只看 status==='verified'：会签（mode=1）签满才置 verified/completed_at，
    //   或签（mode=2）核验通过即完成。
    let finalStatus = status
    let completedAt: string | null = null
    let emitSigned: number[] = []
    if (status === 'submitted' || status === 'verified') {
      const { signed, completedAt: cs } = _applyCountersignSign(cur, uid)
      cur.completed_by = JSON.stringify(signed)
      emitSigned = signed
      if (status === 'verified') {
        completedAt = cs
        // 会签未签满：留 submitted（等其余负责人），不置 verified；或签恒 verified
        finalStatus = cs ? 'verified' : 'submitted'
      }
    }

    const before = cur.toJSON()
    cur.status = finalStatus
    cur.note = note
    if (photoFileId) cur.photo_file_id = photoFileId
    if (imageUrl) cur.image_url = imageUrl
    if (aiResultJson) cur.ai_result = aiResultJson
    if (status === 'rejected' || status === 'escalated') cur.reject_count = (cur.reject_count || 0) + 1
    // verify_history 按 finalStatus（真落库态）记录，不按局部 status（AI 判出的那支）：
    // 「AI passed 但会签未签满」时局部 status='verified'、finalStatus='submitted'，
    // 按 status 落会让历史显示「核验通过」而任务实际还挂着等其他负责人。
    // kind 五档单源：verified / countersign_pending（会签未签满、无 aiCheck 或 AI passed）/
    //               manual_review（有 aiCheck 且 AI 降级 skipped 等人工）/ rejected / escalated。
    const historyKind: 'verified' | 'countersign_pending' | 'manual_review' | 'rejected' | 'escalated' =
      finalStatus === 'verified' ? 'verified'
        : finalStatus === 'escalated' ? 'escalated'
          : finalStatus === 'rejected' ? 'rejected'
            : !hasAiFields ? 'countersign_pending'
              : 'manual_review'
    cur.verify_history = await pushVerifyHistory(cur.verify_history, {
      at: ts,
      by: actor.id,
      status: finalStatus,
      kind: historyKind,
      summary: historyKind === 'verified' ? '核验通过'
        : historyKind === 'escalated' ? escalatedReason || '任务升级'
          : historyKind === 'rejected' ? '核验不通过'
            : historyKind === 'countersign_pending' ? '已签署，等其他负责人'
              : '转人工核验',
      note: note || '',
    }, teamId)
    if (completedAt) cur.completed_at = completedAt
    if (status === 'escalated') cur.escalated_at = ts
    cur.updated_at = ts
    cur.useTransaction(tx as never)
    await cur.save()
    await audit(actor, 'task.submit', 'task_instances', instanceId, before, cur.toJSON(), tx)
    return {
      finalStatus, status, escalatedReason, completedAt, emitSigned,
      teamId: cur.team_id, origin: cur.origin, businessType: cur.business_type,
      businessId: cur.business_id, taskName: cur.name, assigneeId: cur.assignee_id,
      dueAt: cur.due_at,
    }
  }

  const r = trx ? await runForm(trx) : await lucidDb.transaction(runForm)

  // 事件一律 commit 后发（事务内发 = 消费方读到未提交数据）
  if (r.status === 'escalated' && !trx) {
    registerNotifyListener()
    const escalatePayload: TaskEscalatedPayload = {
      instanceId, teamId: r.teamId, taskName: r.taskName,
      assigneeId: r.assigneeId, reason: r.escalatedReason || '任务升级',
      actorId: actor.id,
    }
    await emitter.emit('task:escalated', escalatePayload)
  }
  // 转人工核验（待核验）→ task:pending_verify：通知本店核验人（owner∪manager）。
  // 仅在**本次提交**把实例推进到 submitted 时发；会签签满已 verified 不发（那属 task:completed）。
  // 甲裁配套：hasAiFields=false 时 finalStatus='submitted' 是「会签未签满、等其他负责人」不是「等人工核验」，
  // 受众错位（不该推给 owner/manager），本位加闸拦下。
  if (r.finalStatus === 'submitted' && hasAiFields && !trx) {
    registerNotifyListener()
    const pendingPayload: TaskPendingVerifyPayload = {
      instanceId, teamId: r.teamId, taskName: r.taskName,
      submitterId: uid, dueAt: r.dueAt,
    }
    await emitter.emit('task:pending_verify', pendingPayload)
  }
  // 仅任务真正完成（签满/或签 且 核验通过）时 emit task:completed
  const emitPayload: TaskCompletedPayload | null = r.completedAt
    ? {
        instanceId,
        teamId: r.teamId,
        completedBy: uid,
        completedByList: r.emitSigned,
        origin: r.origin,
        businessType: r.businessType,
        businessId: r.businessId,
        completedAt: r.completedAt,
      }
    : null
  if (emitPayload && !trx) emitTaskCompleted(emitPayload)
  return {
    instance_id: instanceId,
    status: r.finalStatus,
    escalated_reason: r.escalatedReason,
    ...(trx && emitPayload ? { emit: emitPayload } : {}),
  }
}

// ── 批量关闭（管理端多选，方案 docs/方案/archive/-任务关闭态与升级停用方案.md，归档件仅溯源）────
/** 可关闭态：未完结四态。verified 不可关闭——保住完成记录可信（D1）。 */
const CLOSABLE_STATUS = ['pending', 'submitted', 'rejected', 'escalated']

/**
 * 批量关闭任务实例（管理端多选，action task.batchClose）。
 * 部分成功语义：不可关闭项进 skipped 不影响其余（列表里混着已完成任务属正常）。
 * 归属店校验走「本店查不到 → 任务不存在」话术（不泄漏跨店存在性）。
  * 关闭不触发积分、不发通知；逾期扣分不回滚。
 */
export async function batchCloseInstances(
  teamId: number,
  instanceIds: number[],
  note: string | null,
  actor: Actor,
): Promise<{ closed: number; closed_ids: number[]; skipped: Array<{ instance_id: number; reason: string }> }> {
  const ts = now()
  const reason = (note || '').trim() || '管理端关闭'
  const closedIds: number[] = []
  const skipped: Array<{ instance_id: number; reason: string }> = []

  for (const id of instanceIds) {
    // 逐条一个事务（禁整体大事务）：本方法契约是 partial-success，一条失败不得牵连其余。
    // 事务内 forUpdate 重读 + 复检：关闭与「责任人提交/签满」并发时，无锁会把刚完成的任务改回 closed。
    try {
      const outcome = await lucidDb.transaction(async (tx) => {
        const cur = await TaskInstances.query({ client: tx as never })
          .where('id', id).where('team_id', teamId).forUpdate().first()
        if (!cur || cur.deleted_at) return { skip: '任务不存在' }
        if (cur.origin === 'punch' || cur.business_type === 'punch') return { skip: '打卡任务不可关闭' }
        if (cur.status === 'closed') return { skip: '已是已关闭' }
        if (!CLOSABLE_STATUS.includes(cur.status || '')) return { skip: '已完成任务不可关闭' }
        const before = cur.toJSON()
        cur.status = 'closed'
        cur.closed_at = ts
        cur.closed_by = Number(actor.id)
        cur.note = reason
        cur.updated_at = ts
        cur.useTransaction(tx as never)
        await cur.save()
        await audit(actor, 'task_instance.close', 'task_instances', cur.id, before, cur.toJSON(), tx)
        return { closedId: Number(cur.id) }
      })
      if (outcome.skip) skipped.push({ instance_id: id, reason: outcome.skip })
      else if ('closedId' in outcome && outcome.closedId != null) closedIds.push(outcome.closedId)
    } catch (e: unknown) {
      // 单条 DB 失败（锁等待/死锁等）已随该条事务回滚，不进 closed_ids；冒泡会让整批中断，违 partial-success
      logger.error({ err: e, instanceId: id, teamId }, '[task] batchClose 单条关闭失败')
      skipped.push({ instance_id: id, reason: '关闭失败，请重试' })
    }
  }

  return { closed: closedIds.length, closed_ids: closedIds, skipped }
}

// ── escalate 系列 ────────────────────────────────────────
export async function listEscalations(teamId: number) {
  // 字符串 'false' 恒不匹配会让升级列表永远空，统一走 alive()（deleted_at IS NULL）。
  return alive(
    TaskInstances.query()
      .where('team_id', teamId)
      .where('status', 'escalated')
  )
    .orderBy('escalated_at', 'desc')
    .limit(CAP.TASK_PAGE)
}

export async function handleEscalation(teamId: number, instanceId: number, action: string, data: Record<string, unknown>, actor: Actor) {
  // 契约＝只设 closed 终态门、不设 escalated 门（R-SCHD-22，「甲」撤订原「不设状态门」）：
  // pending/rejected/escalated 均可处置（forceDone／reopen 的语义即「对未升级或已退回的单直接收尾」，且升级
  // 开关默认关闭时实例根本不进 escalated，补 escalated 断言＝砍掉整条管理端处置腿）；closed 与同域
  // complete／submit／manualVerify 同闸 409，处置腿不再能把已关闭单拉回流转态。
  await getInstance(teamId, instanceId)

  const ts = now()
  const note = typeof data.note === 'string' ? data.note.trim().slice(0, 200) : null

  const runInTransaction = async (tx: unknown) => {
    // 锁内重读：处置可与店员提交/核验并发（店长打回 vs 责任人签满），
    // 无事务时「读 → 改 → 覆写」后写者整列覆盖前写者。
    const cur = await TaskInstances.query({ client: tx as never })
      .where('id', instanceId).where('team_id', teamId).forUpdate().first()
    if (!cur || cur.deleted_at) throw err.notFound('任务不存在')
    // closed 是业务终态：三条处置腿一律 409，不得拉回 pending／verified 并留 closed_at 不清的复活形态
    if (cur.status === 'closed') throw err.conflict('任务已关闭，无法处置')

    const before = cur.toJSON()
    if (action === 'reassign') {
      const newAssignee = toPositiveInt(data.assignee_id)
      if (!newAssignee) throw err.badRequest('缺少新责任人 assignee_id')
      // 本店 active 成员校验（范式同 createInstance 的 validateMembers）：
      // 外人的 id 落进 assignee_ids 会让「我的任务」按列匹配到一个不属于本店的人。
      const Members = (await import('../models/Members.js')).default
      const memberRow = await Members.query()
        .where('team_id', teamId).where('id', newAssignee).where('status', 'active').first()
      if (!memberRow) throw err.badRequest('存在非本店成员，无法指派')
      cur.assignee_id = newAssignee
      // assignee_ids 是权限判定（assigneeIdsOf）与「我的任务」列表读的权威列，
      // 只改旧列 assignee_id 会造成双列漂移：新责任人看不到、旧责任人仍被追责。
      cur.assignee_ids = JSON.stringify([newAssignee])
      cur.status = 'pending'
      cur.escalated_at = null
      cur.note = note || '重新指派'
    } else if (action === 'forceDone') {
      cur.status = 'verified'
      cur.completed_at = ts
      cur.escalated_at = null
      cur.note = note || '店长确认完成'
    } else if (action === 'reopen') {
      cur.status = 'pending'
      cur.reject_count = 0
      cur.escalated_at = null
      cur.note = note || '打回重做'
    } else {
      throw err.badRequest('未知处理动作（reassign / forceDone / reopen）')
    }
    cur.updated_at = ts
    cur.useTransaction(tx as never)
    await cur.save()
    await audit(actor, `task.escalate.${action}`, 'task_instances', instanceId, before, cur.toJSON(), tx)
    return cur.status
  }

  const status = await lucidDb.transaction(runInTransaction)

  // forceDone 路径：同 manualVerifyInstance 正常核验，form_submissions 挂载（Phase 6）。
  // 保持 commit 后 best-effort：attach 内含外部 AI 调用，不得在持锁期间执行。
  if (action === 'forceDone') {
    const formContent = data.form_content
    if (formContent && typeof formContent === 'object' && !Array.isArray(formContent)) {
      try {
        const FormSubmission = await import('./FormSubmissionService.js')
        await FormSubmission.attach({
          teamId, slot: 'task_complete', refType: 'task_instance', refId: instanceId,
          content: formContent as Record<string, unknown>, submittedBy: actor.id,
        })
      } catch (e) { logger.warn({ err: e, instanceId }, '[task] forceDone 动态表单 attach 失败，任务已强制完成但表单内容缺失') }
    }
  }

  return { instance_id: instanceId, status }
}

// ── 人工核验完整版（扩 verifyInstance） ────────────────────
export async function manualVerifyInstance(teamId: number, instanceId: number, passed: boolean, note: string | null, actor: Actor) {
  // 新端加的「仅 submitted/rejected 可核验」是新造规则，把契约用例挡在 409。
  const pre = await getInstance(teamId, instanceId)
  // closed = 业务终态：已关闭任务不可再核验
  if (pre.status === 'closed') throw err.conflict('任务已关闭，无法核验')

  const ts = now()
  // 升级门槛在事务外预读（与行无关的配置），锁内只做「重读 → 计数 → 落库」
  const Cfg = await import('./ConfigService.js')
  const escalateOn = await Cfg.taskEscalateEnabled(teamId)
  const maxReject = await Cfg.taskMaxReject(teamId)

  const runInTransaction = async (tx: unknown) => {
    // 锁内重读：核验是 reject_count 的读-改-写，并发双驳会把 2 吞成 1（超拒升级门槛被架空）
    const cur = await TaskInstances.query({ client: tx as never })
      .where('id', instanceId).where('team_id', teamId).forUpdate().first()
    if (!cur || cur.deleted_at) throw err.notFound('任务不存在')
    if (cur.status === 'closed') throw err.conflict('任务已关闭，无法核验')

    const before = cur.toJSON()
    const prevReject = cur.reject_count || 0
    const newReject = passed ? prevReject : prevReject + 1
    let status: 'verified' | 'rejected' | 'escalated'
    if (passed) {
      status = 'verified'
    } else if (escalateOn && newReject >= maxReject) {
      status = 'escalated'
    } else {
      status = 'rejected'
    }

    cur.status = status
    cur.reject_count = newReject
    cur.completed_at = passed ? ts : null
    if (status === 'escalated') cur.escalated_at = ts
    // 「核验不通过打回未签署」：驳回 = 整单打回，清空会签签署，
    // 全部负责人重新提交（清空同时解除 submitInstance 的重复签署拦截，否则重交恒 409）。
    // 只清 completed_by（签署名单）；员工已交的表单内容在 form_submissions，不动。
    if (!passed) cur.completed_by = JSON.stringify([])
    cur.note = note || cur.note
    try {
      cur.ai_result = JSON.stringify({ ...(cur.ai_result ? JSON.parse(cur.ai_result) : {}), manual: true, note: note || '' })
    } catch (e) { logger.debug({ err: e, instanceId }, '[task] ai_result 非 JSON，保持原值') }
    cur.verify_history = await pushVerifyHistory(cur.verify_history, {
      at: ts,
      by: actor.id,
      manual: true,
      status,
      summary: passed ? '人工核验通过' : (status === 'escalated' ? `连续 ${newReject} 次核验不通过` : '人工驳回'),
      note: note || '',
    }, teamId)
    cur.updated_at = ts
    cur.useTransaction(tx as never)
    await cur.save()
    await audit(actor, 'task.manualVerify', 'task_instances', cur.id, before, cur.toJSON(), tx)
    return {
      status, newReject, fromStatus: String(before.status ?? ''),
      instanceId: cur.id, teamId: cur.team_id, taskName: cur.name, assigneeId: cur.assignee_id,
      origin: cur.origin, businessType: cur.business_type, businessId: cur.business_id,
    }
  }

  const r = await lucidDb.transaction(runInTransaction)
  const { status } = r

  // 事件与扇出一律 commit 后发（事务内发 = 消费方读到未提交数据）
  // P1 即时通知：人工核验判定升级 → task:escalated（NotifyListener 消费；惰性注册保底非 HTTP 进程）
  if (status === 'escalated') {
    registerNotifyListener()
    const escalatePayload: TaskEscalatedPayload = {
      instanceId: r.instanceId, teamId: r.teamId, taskName: r.taskName,
      assigneeId: r.assigneeId, reason: `连续 ${r.newReject} 次核验不通过`,
      actorId: actor.id,
    }
    await emitter.emit('task:escalated', escalatePayload)
  }
  // Phase 6：人工核验通过 → 视为任务完成
  if (status === 'verified') {
    emitTaskCompleted({
      instanceId: r.instanceId,
      teamId: r.teamId,
      completedBy: Number(actor.id),
      completedByList: [], // manualVerify 不累计会签列表
      origin: r.origin,
      businessType: r.businessType,
      businessId: r.businessId,
      completedAt: ts,
    })
  }
  // 关注扇出：核验人自动进关注列表 + 通知角色人∪关注人。
  // escalated 不发——上面已 emit task:escalated 给责任人，同一次处置收两条属重复触达。
  if (status !== 'escalated') {
    await emitEntityProgress({
      entityType: 'task',
      entityId: r.instanceId,
      teamId: r.teamId,
      actorId: Number(actor.id),
      kind: 'verify',
      from_status: r.fromStatus,
      to_status: status,
    })
  }
  return { instance_id: r.instanceId, status }
}

// ── 统计 ────────────────────────────────────────────────
export async function statsTasks(teamId: number, dateStr?: string) {
  const date = dateStr || now().slice(0, 10)
  // 不用 SQL DATE()——due_at 存的是带时区偏移的串（如 2026-08-17T18:00:00+08），DATE() 会判成 NULL。
  // （缺卡/迟到语义由 statsPunches 独立承载，D6 双轨防打架）。
  const rows = (await alive(
    TaskInstances.query().where('team_id', teamId).whereNot('origin', 'punch'),
  ).limit(CAP.TASK_SCAN))
    .filter((r: TaskInstances) => dateOf(r.due_at) === date)

  // 已关闭任务退出统计口径：关闭=这条不做了，
  // 仍计入分母会让「关得越多完成率越低」，管理层看到的数据失真。
  const countable = rows.filter((r: TaskInstances) => r.status !== 'closed')

  const total = countable.length
  const verified = countable.filter((r: TaskInstances) => r.status === 'verified').length
  const pending = countable.filter((r: TaskInstances) => r.status === 'pending' || r.status === 'rejected').length
  const escalated = countable.filter((r: TaskInstances) => r.status === 'escalated').length
  const submitted = countable.filter((r: TaskInstances) => r.status === 'submitted').length
  const rejected = countable.filter((r: TaskInstances) => (r.reject_count || 0) > 0).length

  return {
    date,
    total,
    verified,
    pending,
    submitted,
    escalated,
    rejected,
    complete_rate: total ? Math.round((verified / total) * 1000) / 10 : 0,
    escalate_rate: total ? Math.round((escalated / total) * 1000) / 10 : 0,
  }
}

/** 基础 verify（保留旧签名供内部用，人工核验请用 manualVerifyInstance）。
 *  verify_history 是整列 JSON 读-改-写 ⇒ 实例行 FOR UPDATE，否则并发核验互相吞留痕 */
export async function verifyInstance(instanceId: number, teamId: number, result: Record<string, unknown>, actor: Actor) {
  return lucidDb.transaction(async (tx) => {
    const inst = await TaskInstances.query({ client: tx as never })
      .where('id', instanceId).where('team_id', teamId).forUpdate().first()
    if (!inst) throw err.notFound('任务不存在')
    if (inst.deleted_at) throw err.badRequest('任务已删除')

    inst.verify_history = await pushVerifyHistory(inst.verify_history, {
      at: now(),
      by: actor.id,
      ...result,
    }, teamId)
    inst.updated_at = now()
    const before = inst.toJSON()
    inst.useTransaction(tx as never)
    await inst.save()
    await audit(actor, 'task_instance.verify', 'task_instances', instanceId, before, inst.toJSON(), tx)
    return { instance_id: instanceId, verify_count: parseHistory(inst.verify_history).length }
  })
}


/** 按模板 code 创建任务实例（Phase 1：打卡/排班域统一入口，禁裸 new TaskInstances）。
 *  - 按 code 定位模板；不存在 → 404
 *  - 仅接受 SYSTEM_ACTOR 或 owner/manager（门禁 requireScheduleManage） */
export async function createInstanceFromTemplate(
  teamId: number,
  code: string,
  params: {
    businessType?: string
    businessId?: number | null
    name?: string
    available_at?: string | null
    due_at?: string | null
    assigneeIds?: number[]
    creatorId?: number | null
    origin?: string
    mode?: number
    allowEarlyOverride?: boolean | null
  },
  actor: Actor = SYSTEM_ACTOR,
  trx?: unknown
): Promise<TaskInstances> {
  // 权限门禁：SYSTEM_ACTOR 绕过；普通用户需 task.manage
  if (!isSystemActor(actor)) await requireScheduleManage(actor, teamId)

  const tpl = await TaskTemplates.query().where('code', code).first()
  if (!tpl) throw err.notFound(`模板不存在（code=${code}）`)

  const inst = new TaskInstances()
  inst.team_id = teamId
  inst.template_id = tpl.id
  inst.business_type = params.businessType ?? null
  inst.business_id = params.businessId ?? null
  inst.name = params.name ?? tpl.name
  // 实例快照列（task_instances.rule_text / threshold）保留但不再从模板继承——
  inst.rule_text = null
  inst.threshold = null
  inst.description = tpl.description
  inst.assignee_id = null
  inst.assignee_ids = JSON.stringify(params.assigneeIds ?? [])
  inst.available_at = params.available_at ?? null
  inst.due_at = params.due_at ?? null
  inst.status = 'pending'
  inst.reject_count = 0
  inst.notified = false
  inst.completed_at = null
  inst.completed_by = JSON.stringify([])
  inst.mode = params.mode ?? Number(tpl.mode ?? 2)
  inst.priority = tpl.priority ?? 'P2'
  inst.origin = params.origin ?? tpl.origin ?? 'manual'
  inst.target = tpl.target
  inst.role_id = tpl.role_id ?? null
  // 清单归属按 task_gen 口径继承模板：模板挂了清单就进清单，没挂就没有。
  inst.task_list_id = tpl.task_list_id ?? null
  inst.checkpoint_photos = null
  inst.client_token = null
  inst.photo_file_id = null
  inst.image_url = null
  inst.ai_result = null
  inst.verify_history = JSON.stringify([])
  inst.escalated_at = null
  inst.note = null
  inst.creator_id = params.creatorId === undefined ? (actor.id > 0 ? actor.id : null) : (params.creatorId || null)
  inst.allow_early = params.allowEarlyOverride ?? tpl.allow_early ?? false
  inst.created_at = now()
  inst.updated_at = now()
  if (trx) inst.useTransaction(trx as never)
  await inst.save()

  await audit(actor, 'task_instance.create', 'task_instances', inst.id, null, inst.toJSON(), trx)
  return inst
}

/** 重置 notified 状态（rescheduleInstance 内部用）——改时间后需重新提醒 */
function resetNotifiedIfNeeded(inst: TaskInstances, before: unknown): void {
  if (inst.notified || inst.notified !== (before as Record<string, unknown>).notified) {
    inst.notified = false
  }
}

/** 改任务时间（Phase 1：排班变更联动用）。仅改时间字段，拒绝改内容；status!=='pending' 直接拒绝。
 *  - 接受 SYSTEM_ACTOR 或 owner/manager
 *  - 重置 notified=false（改时间到更早时需重新提醒） */
export async function rescheduleInstance(
  teamId: number,
  instanceId: unknown,
  changes: { available_at?: string | null; due_at?: string | null },
  actor: Actor = SYSTEM_ACTOR,
  trx?: unknown,
): Promise<TaskInstances> {
  if (!isSystemActor(actor)) await requireScheduleManage(actor, teamId)

  const inst = await getInstance(teamId, instanceId, trx)
  if (inst.status !== 'pending') throw err.badRequest(`仅 pending 状态可改时间（当前=${inst.status}）`)
  const before = inst.toJSON()

  if ('available_at' in changes) inst.available_at = changes.available_at ?? null
  if ('due_at' in changes) inst.due_at = changes.due_at ?? null
  resetNotifiedIfNeeded(inst, before)
  inst.updated_at = now()
  if (trx) inst.$trx = trx as never
  await inst.save()

  await audit(actor, 'task_instance.reschedule', 'task_instances', inst.id, before, inst.toJSON(), trx)
  return inst
}

/** 同步任务分配人（Phase 1：次日排班变更 → HANDOVER_COUNTERSIGN 会签人重算，D9）。
 *  - 接受 SYSTEM_ACTOR 或 owner/manager
 *  - 仅改 assignee_ids，不改其他字段（原「entity_follows 的关注名单一律不动」一句
 *    〔 平台化·follow 域删除〕随关注面删除作废） */
export async function syncAssignees(
  teamId: number,
  instanceId: unknown,
  userIds: number[],
  actor: Actor = SYSTEM_ACTOR,
  trx?: unknown,
): Promise<TaskInstances> {
  if (!isSystemActor(actor)) await requireScheduleManage(actor, teamId)

  const inst = await getInstance(teamId, instanceId, trx)
  const before = inst.toJSON()
  inst.assignee_ids = JSON.stringify(userIds)
  inst.assignee_id = null
  inst.updated_at = now()
  if (trx) (inst as { $trx: unknown }).$trx = trx
  await inst.save()

  await audit(actor, 'task_instance.sync_assignees', 'task_instances', inst.id, before, inst.toJSON(), trx)
  return inst
}

// ── softDelete（Phase 1 已支持 SYSTEM_ACTOR） ────────────────────────────
/**
 * 软删任务（旧端 lib/tasks/instance.js:233 del）
 * —— 门禁「仅创建人」（注意不是 canManageInstance：负责人无权删），返回 { instance_id, deleted: true }。
 */
export async function softDeleteInstance(instanceId: unknown, teamId: number, actor: Actor, trx?: unknown) {
  const inst = await getInstance(teamId, instanceId, trx)
  if (!isSystemActor(actor) && (!inst.creator_id || Number(inst.creator_id) !== Number(actor.id))) {
    throw err.forbidden('仅创建人可删除任务')
  }
  const before = inst.toJSON()
  inst.deleted_at = now()
  inst.updated_at = now()
  if (trx) inst.$trx = trx as never
  await inst.save()
  await audit(actor, 'task_instance.delete', 'task_instances', inst.id, before, inst.toJSON(), trx)
  return { instance_id: inst.id, deleted: true }
}
