// app/services/lib/task-lists.ts — 任务清单（看板/list）服务层
//
// 从 TaskService 拆出（巨型文件行数棘轮 `test_architecture.py::test_file_size_ratchets` 口径＝
// DP-01 God class 只减不增、新内容落新文件）。实例侧仍留在 TaskService，
// 它经 `getList` 反向引用本模块（校验清单归属），本模块不 import TaskService（无环）。
import TaskLists from '../../models/TaskLists.js'
import { TaskListTransformer } from '../../transformers/task.js'
import { err, now, type Actor } from '../util.js'
import { audit } from '../audit.js'
import { CAP } from './limits.js'
import lucidDb from '@adonisjs/lucid/services/db'
import {
  requireRoleManageAny,
  requireScheduleManage,
  requireTeamAccessForActor,
} from './task-auth.js'

const CUSTOM_FIELD_TYPES = ['single_select', 'multi_select', 'member', 'datetime', 'number', 'text']

/** 清单行出网形状：走 TaskListTransformer 白名单，与 TaskService.withDocId 的 TaskLists 分支同一条。 */
function toListDoc(list: TaskLists): Record<string, unknown> {
  return TaskListTransformer.item(list) as unknown as Record<string, unknown>
}

/** 是否全局清单行（全局档：`team_id` 空 + `scope='global'`，两者缺一即按坏行拒认）。 */
function isGlobalList(list: TaskLists | null): boolean {
  return !!list && list.team_id === null && list.scope === 'global'
}

// ── TaskLists（看板/任务列表） ─────────────────────────────
/**
  * 建清单。`teamId` 空 = 全局清单（对所有店可见可挑）：
 *  · 有 team_id → requirePerm task.manage（与 registry 的 `['store','perm']` 同一道闸，语义不变）；
 *  · 空 → requireAnyPerm role.manage（仅老板），落 `team_id=null` + `scope='global'`。
 * 形态照 task_templates 全局档先例（`canon team_scoped` 仍为 true，全局语义只在本服务解，租户机制零改）。
 */
export async function createList(teamId: number | null, data: Record<string, unknown>, actor: Actor) {
  const name = typeof data.name === 'string' ? data.name.trim() : ''
  if (!name) throw err.badRequest('列表名称必填')
  const global = teamId === null
  if (global) await requireRoleManageAny(actor)
  else await requireScheduleManage(actor, teamId as number)

  const list = await TaskLists.create({
    team_id: teamId,
    scope: global ? 'global' : 'store',
    name: name.slice(0, 50),
    icon: typeof data.icon === 'string' ? data.icon.slice(0, 20) : null,
    members: Array.isArray(data.members) ? JSON.stringify(data.members) : null,
    custom_fields: Array.isArray(data.custom_fields) ? JSON.stringify(data.custom_fields) : null,
    created_by: actor.id,
    created_at: now(),
    updated_at: now(),
    deleted_at: null,
  })
  await audit(actor, 'task_list.create', 'task_lists', list.id, null, list.toJSON())
  return { list_id: list.id, list: toListDoc(list) }
}

/**
 * 清单目录（供后台/小程序按清单分组与挑选）。 全局档三分支：
 *  · `teamId` 空（后台全店模式）＝平台级视图，仅老板，返回全部全局清单——照 listTemplates 同构；
 *  · `teamId` 有值＝本店清单 ∪ 全局清单（全局清单对所有店可挑，这是本批的唯一放开面）；
 *  · 店级路径的店铺访问围栏在此补回（auth 已由 `['store']` 降到 `['user']`，见 task-auth 注）。
 * ⚠ 目录**不按清单成员收窄**：`members` 只承载写角色
 *  （`listRole`→owner/editor，用于改清单/删清单/配字段），不承载可见性。
 *  现行 HTTP 路径（`TasksController.listList` 只把 actor 用于
 *  两通道闸）从不过滤，现网实况＝同店成员见本店全部清单。按2「任务可见权限保持
 *  不变」＝**实况即规范**，故本档不保留任何成员过滤分支，也不许后人「顺手补传 actor 去激活」——那是一次
 *  未授权的店员可见性收窄，且会直接打断小程序按清单分组（任务挂在"不该看见"的组里却仍出现在列表）。
 *  负例已钉在 `server/tests/task_list_global_scope.spec.ts` A7（店员店视角仍见本店全部清单）。
 */
export async function listLists(teamId: number | null, actor?: Actor) {
  if (teamId === null) {
    if (!actor) throw err.forbidden('无权访问全局清单')
    await requireRoleManageAny(actor)
  } else if (actor) {
    await requireTeamAccessForActor(actor, teamId)
  }
  // 两分支只差 where，故排序／上限走同一处（DP-04-B 撞闸收敛＝一枚 cap 替两枚，也消掉两个
  // 200 各自漂移的隐患）。where 用闭包形式而不用 `let q: any` 中转：后者会让契约生成器把
  // `task.list.list` 的出参推断压成 unknown（action-contract 基底无型判红）。
  const rows = await TaskLists.query()
    .where((b) => {
      if (teamId === null) b.where('scope', 'global')
      else b.where('team_id', teamId).orWhere('scope', 'global')
    })
    .orderBy('created_at', 'desc')
    .limit(CAP.TEAM_LIST)
  return rows.filter((l: TaskLists) => !l.deleted_at).map(toListDoc)
}

/** 清单内当前用户角色（旧端 base.js:277 listRole）。 */
function listRole(list: TaskLists, actorId: number): string | null {
  let members: unknown[]
  try { members = list.members ? JSON.parse(list.members) : [] } catch { members = [] }
  const hit = members.find((m) => m && Number((m as { user_id: unknown }).user_id) === Number(actorId))
  return hit ? ((hit as { role?: string }).role ?? null) : null
}

/**
 * 店级清单的写角色闸（owner／editor 才可动手）。CP-02-C 撞闸收敛＝「改清单」与「配字段」
 * 两处同判据共用一个拒绝点，文案仍由调用方给（枚数 −1，行为逐字不变）。
 */
function requireListWriteRole(role: string | null, msg: string) {
  if (role !== 'owner' && role !== 'editor') throw err.forbidden(msg)
}

/**
 * 写侧取清单（全局档；口径照全局模板同构 `disableTemplate` 的两通道判定）：
 *  · 带 team_id＝店视角 → 只许碰本店清单（碰全局清单 404，不留「店视角改全局」的跨范围写口子），
 *    并补回原 dispatch 的店围栏；
  *  · 不带 team_id＝后台全店模式 → 只许碰全局清单，且须 role.manage（仅后台可改）。
 */
async function getWritableList(teamId: number | null, listId: number, actor: Actor): Promise<TaskLists> {
  const list = await getList(teamId, listId)
  if (teamId === null) {
    if (!isGlobalList(list)) throw err.notFound('清单不存在')
    await requireRoleManageAny(actor)
  } else {
    if (list.team_id !== teamId) throw err.notFound('清单不存在')
    await requireTeamAccessForActor(actor, teamId)
  }
  return list
}

/**
 * 更新清单。全局清单走全店模式通道 + role.manage；店级清单保持 listRole owner/editor 判据。
 * `teamId` 空 + 目标是店级清单 → 404：不给「不带店就能改别店清单」的新通道。
 */
export async function updateList(teamId: number | null, listId: number, data: Record<string, unknown>, actor: Actor) {
  const list = await getWritableList(teamId, listId, actor)
  const globalPath = teamId === null
  if (!globalPath) {
    const role = listRole(list, actor.id)
    requireListWriteRole(role, '无权修改该清单')
  }
  const before = list.toJSON()

  if (typeof data.name === 'string' && data.name.trim()) list.name = data.name.trim().slice(0, 30)
  if (typeof data.icon === 'string') list.icon = data.icon.slice(0, 20)
  if (Array.isArray(data.members)) {
    // 全局清单的成员由老板侧自定（无店成员语义）；店级清单仍只有 owner 可改
    if (globalPath || listRole(list, actor.id) === 'owner') {
      list.members = JSON.stringify(data.members)
    }
  }
  list.updated_at = now()

  await list.save()
  await audit(actor, 'task_list.update', 'task_lists', listId, before, list.toJSON())
  return { list_id: listId, list: toListDoc(list) }
}

/**
 * 删除任务列表（软删）。全局清单 → 全店模式 + role.manage；店级清单 → 店围栏 + 「仅清单 owner
 * 可删」判据（旧端 list.js:151）。
 */
export async function deleteList(teamId: number | null, listId: number, actor: Actor) {
  const list = await getWritableList(teamId, listId, actor)
  if (teamId !== null && listRole(list, actor.id) !== 'owner') throw err.forbidden('仅清单所有者可删除')
  const before = list.toJSON()
  list.deleted_at = now()
  list.updated_at = now()
  await list.save()
  await audit(actor, 'task_list.delete', 'task_lists', listId, before, null)
  return { list_id: listId, deleted: true }
}

/**
 * 读取清单（校验归属 + 未软删，旧端 base.js:263 getList）。
 *  全局档：`scope='global'` 且 `team_id` 空的清单对所有店可见可挑，故放行；
 * 其余行仍须 `team_id === teamId`（他店清单 404）。
 * ⚠ 这里放开的是**清单本身**的可见性；清单内任务永远再按 `team_id` 过滤（见 TaskService.listTasksByList），
 * 2「任务可见权限保持不变」的红线就在这一层守住。
 */
export async function getList(teamId: number | null, listId: number): Promise<TaskLists> {
  const id = Number(listId)
  if (!Number.isInteger(id) || id < 1) throw err.notFound('清单不存在')
  const list = await TaskLists.find(id)
  if (!list || list.deleted_at) throw err.notFound('清单不存在')
  if (list.team_id === null) {
    if (list.scope !== 'global') throw err.notFound('清单不存在')
    return list
  }
  if (list.team_id !== teamId) throw err.notFound('清单不存在')
  return list
}

/** 清单自定义字段 upsert（JSON merge）——清单行 FOR UPDATE 串行化，防并发 upsert 互相整列覆盖 */
export async function upsertCustomField(teamId: number | null, listId: number, field: Record<string, unknown>, actor: Actor) {
  return lucidDb.transaction(async (tx) => {
    const id = Number(listId)
    const list = Number.isInteger(id) && id > 0
      ? await TaskLists.query({ client: tx as never }).where('id', id).forUpdate().first()
      : null
    if (!list || list.deleted_at) throw err.notFound('清单不存在')
    // 全局档：本动作 auth 为 `['user']`（全店模式不带店也要能配全局清单），
    // 写侧两通道同 getWritableList（这里因要持 FOR UPDATE 行锁，判据就地走同一对原子检查）：
    // 不带 team_id → 只碰全局清单 + role.manage；
    // 带 team_id → 只碰本店清单（碰全局即 404）+ 店围栏 + owner/editor 判据。
    if (teamId === null) {
      if (!isGlobalList(list)) throw err.notFound('清单不存在')
      await requireRoleManageAny(actor)
    } else {
      if (list.team_id !== teamId) throw err.notFound('清单不存在')
      await requireTeamAccessForActor(actor, teamId)
      const role = listRole(list, actor.id)
      requireListWriteRole(role, '无权配置清单字段')
    }
    if (!CUSTOM_FIELD_TYPES.includes(String(field.type))) throw err.badRequest('字段类型无效')
    const before = list.toJSON()

    let arr: unknown[]
    try { arr = list.custom_fields ? JSON.parse(list.custom_fields) : [] } catch { arr = [] }

    const idx = arr.findIndex((f) => f && (f as { key: unknown }).key === field.key)
    if (idx >= 0) {
      arr[idx] = { ...(arr[idx] as Record<string, unknown>), ...field }
    } else {
      arr.push(field)
    }
    list.custom_fields = JSON.stringify(arr)
    list.updated_at = now()
    list.useTransaction(tx as never)
    await list.save()
    await audit(actor, 'task_list.customField.upsert', 'task_lists', listId, before, list.toJSON(), tx)
    return { list_id: listId, custom_fields: arr }
  })
}
