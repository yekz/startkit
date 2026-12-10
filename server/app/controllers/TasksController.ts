// TasksController.ts — Phase 3g Service 三层
import type { HttpContext } from '@adonisjs/core/http'
import * as Svc from '../services/TaskService.js'
import * as ListSvc from '../services/lib/task-lists.js'
import * as CommentSvc from '../services/lib/task-comments.js'
import { err } from '../services/util.js'
import { toPositiveInt } from '../utils/to-int.js'
import { validateSchema } from '../validators/validate.js'
import { inEnum } from '../services/lib/canon-enums.js'
import {
  taskTeamSchema, taskTeamMessages,
  tplDisableSchema, tplDisableMessages,
  memberUserSchema, memberUserMessages,
  submitTaskSchema, submitTaskMessages,
  escalateHandleSchema, escalateHandleMessages,
  manualVerifySchema, manualVerifyMessages,
  batchCloseSchema, batchCloseMessages,
} from '../validators/tasks.js'
import { actionBody } from '../api/action-body.js'
import { TaskInstanceRowTransformer } from '../transformers/task-row.js'
import { taskCustomFieldUpsertMessages, taskCustomFieldUpsertSchema, taskTemplateListSchema } from '../validators/tasks.js'

type Actor = { id: number; openid: string }
async function getTeam(body: Record<string, unknown>): Promise<number> {
  // P2-22：入参形态校验走 Vine（错误码 400 与旧手写一致）
  const data = await validateSchema(taskTeamSchema, body, taskTeamMessages)
  return data.team_id as number
}

/** 店铺 ID 可空版本：task.template.list / upsert 的「全店模式」team_id 为空是合法输入，
 *  由 Service 走平台级权限（requireAnyPerm role.manage）判定，而不是在这直接 400。 */
function getTeamOrNull(body: Record<string, unknown>): number | null {
  const s = Number(body.team_id)
  return Number.isInteger(s) && s > 0 ? s : null
}

/**
 * 店铺范围 + 管理态解析（task.list 跨店聚合）。
 * - 不传 team_id（或 -1 哨兵）：聚合所有可见店；管理态 = 任一可见店持 task.manage
 *   （resolveTeamContext 的 owner/逐店权限判定），老板「全部店铺」即全量可见。
 * - 传了具体店：不在可见白名单内 → 空结果（非 400）；管理态按该店的有效权限单独判，
 *   避免「在 A 店是老板、在 B 店仅为店员」时跨店授权放大。
 */
async function resolveTeamScope(
  body: Record<string, unknown>,
  actor: Actor
): Promise<{ teamIds: number[]; isAdmin: boolean }> {
  const ctx = { state: {}, auth_user: { id: actor.id } }
  const { resolveTeamContext } = await import('../auth/visible-teams.js')
  const { team_ids, is_admin } = await resolveTeamContext(ctx, ['task.manage'])
  const requested = getTeamOrNull(body)
  if (requested && requested !== -1 /* '__all__' sentinel */) {
    if (!team_ids.includes(requested)) return { teamIds: [], isAdmin: false }
    const { effectivePermsForTeam } = await import('../auth/rbac.js')
    let isAdmin: boolean
    try { isAdmin = (await effectivePermsForTeam(ctx, requested)).includes('task.manage') } catch { isAdmin = false }
    return { teamIds: [requested], isAdmin }
  }
  return { teamIds: team_ids, isAdmin: is_admin }
}

/**
 * 任务实例 ID 取值。
 * dispatch 的 ACTION_ID_PARAM 只登记了 task.detail/update/complete/restart/delete，
  * task.assignee.* / task.follower.* / task.comment.* 这 6 个 action 没登记 → params.id 恒为空，
  * 故这里显式回落到具名键 instance_id / task_id。
  * 「传了但查不到 → 404 / 没传 → 400」的区分交给 Service.getInstance。
 */
function instanceIdOf(params: Record<string, unknown>, body: Record<string, unknown>): unknown {
  const raw = params?.id ?? body.instance_id ?? body.task_id
  return raw === undefined || raw === null || raw === '' ? undefined : raw
}

// ── TaskTemplates ───────────────────────────────────────
export async function tplList({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // 契约接线：本 action 的 schema 在此有运行期消费方（对象载荷下全放行，非对象载荷 400）
  await validateSchema(taskTemplateListSchema, body)
  const r = await Svc.listTemplates(getTeamOrNull(body), auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: { templates: r } })
}
export async function tplDisable({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // P2-22：team_id + template_id 走 Vine（错误码 400 与旧手写一致）
  const data = await validateSchema(tplDisableSchema, body, tplDisableMessages)
// team_id 可空（空 = 全局模板路径），权限在 service disableTemplate 分支判定
  const teamId = getTeamOrNull(data)
  const templateId = data.template_id as number
  const enabled = data.enabled !== false
  const r = await Svc.disableTemplate(teamId, templateId, enabled, auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
export async function tplUpsert({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const r = await Svc.upsertTemplate(getTeamOrNull(body), body, auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}

// ── TaskLists ───────────────────────────────────────────
//  全局清单批：这五个动作的 auth 由 `['store']`/`['store','perm']` 降到 `['user']`，
// 因为「team_id 空 = 全局清单/全店模式」是合法输入（店围栏步会硬挡成 400）；店铺访问围栏
// 与 task.manage / role.manage 判定全部下沉 services/lib/task-lists.ts（照 task.template.* 先例）。
// 因此控制器一律用 getTeamOrNull，并把 auth_user 传进服务。
export async function listCreate({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const r = await ListSvc.createList(getTeamOrNull(body), body, auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
export async function listList({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const r = await ListSvc.listLists(getTeamOrNull(body), auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: { lists: r } })
}
export async function listUpdate({ params, request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const r = await ListSvc.updateList(getTeamOrNull(body), Number(params.id), body, auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
export async function listDelete({ params, request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const r = await ListSvc.deleteList(getTeamOrNull(body), Number(params.id), auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
export async function listCustomField({ params, request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // 契约接线：本 action 的 schema 在此有运行期消费方（对象载荷下全放行，非对象载荷 400）
  await validateSchema(taskCustomFieldUpsertSchema, body, taskCustomFieldUpsertMessages)
  const field = (body.field as Record<string, unknown>) || body
  if (!field || typeof field.key !== 'string') throw err.badRequest('自定义字段 key 必填')
  const r = await ListSvc.upsertCustomField(getTeamOrNull(body), Number(params.id), field, auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
export async function listTasks({ params, request, response }: HttpContext) {
  const body = actionBody(request)
  // Service 已返回 { instances, total, page, page_size }，再包一层 instances 会让响应体多套一层
  // page/page_size 原样透传：数值归一收归 normalizePagination 单源（Service 内部调用，
  // 非法/缺省回落 1/20 并夹 max=100），控制器不做二次容错。
  const r = await Svc.listTasksByList(
    await getTeam(body),
    Number(params.id),
    body.page,
    body.page_size,
  )
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}

// ── TaskInstances ────────────────────────────────────────
export async function instanceCreate({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const r = await Svc.createInstance(await getTeam(body), body, auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
export async function instanceList({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // page/page_size/completed/relation 全部透传 Service，过滤在 SQL 层（分页前）完成；
  // 店铺范围与管理态由 resolveTeamScope 统一解析（单店按该店权限，聚合按任一可见店）。
  //   白名单收敛为 mine/created 两值，端上仍送 following 时静默降级为「不过滤」。
  const relation = body.relation === 'mine' || body.relation === 'created'
    ? (body.relation as 'mine' | 'created')
    : undefined
  const completed = body.completed === undefined || body.completed === null || body.completed === ''
    ? undefined
    : body.completed === true || body.completed === 'true'
  const timeScope = body.time_scope === 'today' ? ('today' as const) : undefined
  // 日期筛选：admin-web 实例 tab 的日期框送 `date`，本行是服务端消费方。口径与 relation／origin 同款＝
  //   `YYYY-MM-DD` 白名单归一，非法形态静默降级为「不过滤」（可选查询参数不收紧成 400）；
  //   合法值由 Service 下沉成 due_at 当日窗 [date 00:00, 次日 00:00)，**在分页前过滤**
  //   （端上本地过滤只会截出误导的子集）。
  const dateFilter = typeof body.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.date)
    ? body.date
    : undefined
  //   非法值静默降级为「不过滤」——与 relation 同款口径（可选查询参数不是必填业务字段，
  //   不引入 Vine 必填 schema 以免把「不传也合法」变成校验分支）。
  const origin = inEnum('task_instance_origin', body.origin) ? (body.origin as string) : undefined
  const scope = await resolveTeamScope(body, auth_user)
  const r = await Svc.listInstances(scope.teamIds, auth_user, {
    assigneeId: toPositiveInt(body.assignee_id) ?? undefined,
    status: typeof body.status === 'string' ? body.status : undefined,
    includeDeleted: body.include_deleted === 'true',
    page: toPositiveInt(body.page) ?? undefined,
    pageSize: toPositiveInt(body.page_size) ?? undefined,
    relation,
    completed,
    isAdmin: scope.isAdmin,
    timeScope,
    date: dateFilter,
    origin,
  })
  // Service 已返回 { instances, total, page, page_size, overdue_count, today_count }，不可再包一层
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
export async function instanceDel({ params, request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const r = await Svc.softDeleteInstance(instanceIdOf(params, body), await getTeam(body), auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
export async function instanceUpdate({ params, request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const r = await Svc.updateInstance(await getTeam(body), instanceIdOf(params, body), body, auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
export async function instanceComplete({ params, request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const r = await Svc.completeInstance(
    await getTeam(body), instanceIdOf(params, body), auth_user,
    undefined, undefined,
    body.early_confirm === true,
    typeof body.early_reason === 'string' ? body.early_reason : undefined,
  )
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
export async function instanceRestart({ params, request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const r = await Svc.restartInstance(await getTeam(body), instanceIdOf(params, body), auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}

// ── Task: today / detail ─────────────────────────────────
export async function today({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const dateStr = typeof body.date === 'string' && body.date ? body.date : undefined
  // Service 签名是 (teamIds, actor, dateStr?, isAdmin)，actor 必须是身份对象而非裸 id。
  // 响应体本身就是 { date, pending, today_list, overdue_count, verify_count }，再包 { instances } 会丢键。
  // 用 resolveTeamScope 一并拿管理态，供 verify_count（待核验计数）判定。
  const scope = await resolveTeamScope(body, auth_user)
  const r = await Svc.listTodayInstances(scope.teamIds, auth_user, dateStr, scope.isAdmin)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
export async function detail({ params, request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // getInstanceDetail(teamId, instanceId, actor)：漏传 actor → canViewInstance 里 actor.id TypeError
  const r = await Svc.getInstanceDetail(await getTeam(body), instanceIdOf(params, body), auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}

// ── Assignees ────────────────────────────────────────────
export async function assigneeAdd({ params, request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // P2-22：team_id + user_id 走 Vine（错误码 400 与旧手写一致）
  const data = await validateSchema(memberUserSchema, body, memberUserMessages)
  const userId = data.user_id as number
  const r = await Svc.addAssignee(data.team_id as number, instanceIdOf(params, body), userId, auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
export async function assigneeRemove({ params, request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // P2-22：team_id + user_id 走 Vine（错误码 400 与旧手写一致）
  const data = await validateSchema(memberUserSchema, body, memberUserMessages)
  const userId = data.user_id as number
  const r = await Svc.removeAssignee(data.team_id as number, instanceIdOf(params, body), userId, auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}

// ── Comments ─────────────────────────────────────────
export async function commentAdd({ params, request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const content = (body.content as string) || ''
  const replyTo = toPositiveInt(body.reply_to)
  //  图片方案：images 透传到统一 CommentsService（「文字与图片至少一项」由 service 判 400）
  const images = Array.isArray(body.images) ? (body.images as string[]) : []
  const r = await CommentSvc.addComment(await getTeam(body), instanceIdOf(params, body), content, replyTo, auth_user, images)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
export async function commentList({ params, request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // Service 返回 { comments }；可见性门禁（canViewInstance）在 Service 内
  const r = await CommentSvc.listComments(await getTeam(body), instanceIdOf(params, body), auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}

// ── submit（实例提交，核心闭环） ─────────────────────────
export async function submit({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // P2-22：team_id + instance_id 走 Vine（错误码 400 与旧手写一致）
  const data = await validateSchema(submitTaskSchema, body, submitTaskMessages)
  const teamId = data.team_id as number
  const instanceId = data.instance_id as number
  const r = await Svc.submitInstance(teamId, instanceId, body, auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}

// ── 批量关闭（管理端多选，方案）────────────────
export async function batchClose({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const data = await validateSchema(batchCloseSchema, body, batchCloseMessages)
  const teamId = data.team_id as number
  const instanceIds = data.instance_ids as number[]
  const note = typeof data.note === 'string' && data.note ? data.note : null
  const r = await Svc.batchCloseInstances(teamId, instanceIds, note, auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}

// ── escalate 系列 ────────────────────────────────────────
export async function escalateList({ request, response }: HttpContext) {
  const body = actionBody(request)
  const r = await Svc.listEscalations(await getTeam(body))
  // 批L-5（，④「接生产＋剔敏感列同批一起做」）：本族未经 decorateInstance，
  // 出网改走 transformers/task-row.ts 的 40 键白名单＝client_token／ai_result／verify_history 不再外漏。
  return response.status(200).json({ code: 0, msg: 'ok', data: { escalated: TaskInstanceRowTransformer.collection(r) } })
}
export async function escalateHandle({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // P2-22：team_id + instance_id + action 走 Vine（错误码 400 与旧手写一致）
  const data = await validateSchema(escalateHandleSchema, body, escalateHandleMessages)
  const teamId = data.team_id as number
  const instanceId = data.instance_id as number
  const action = data.action as string
  const r = await Svc.handleEscalation(teamId, instanceId, action, body, auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}

// ── 人工核验完整版 ───────────────────────────────────────
export async function manualVerify({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // P2-22：team_id + instance_id 走 Vine（错误码 400 与旧手写一致）
  const data = await validateSchema(manualVerifySchema, body, manualVerifyMessages)
  const teamId = data.team_id as number
  const instanceId = data.instance_id as number
  const passed = data.passed === true
  const note = typeof data.note === 'string' ? data.note : null
  const r = await Svc.manualVerifyInstance(teamId, instanceId, passed, note, auth_user)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}

// ── 统计 ────────────────────────────────────────────────
export async function stats({ request, response }: HttpContext) {
  const body = actionBody(request)
  const dateStr = typeof body.date === 'string' && body.date ? body.date : undefined
  const r = await Svc.statsTasks(await getTeam(body), dateStr)
  return response.status(200).json({ code: 0, msg: 'ok', data: r })
}
