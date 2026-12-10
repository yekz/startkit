// app/services/lib/task-auth.ts — 任务域「服务内权限闸」单源
//
// 落点在此而非 TaskService 内部：`task.list.*` 五个动作的 auth 已由 `['store']`/`['store','perm']`
// 降到 `['user']`（全局清单路径不带 team_id 是合法输入，dispatch 的店围栏步硬要 data.team_id 会 400），
// 被拿掉的围栏与服务内权限点判定要在 TaskService 与 lib/task-lists.ts 两侧共用一份判据
//（2「权限保持不变，只是多了个清单的组织逻辑」）。
import type { Actor } from '../util.js'

/** rbac 的 requirePerm / requireAnyPerm 吃的是旧端 ctx 形态，服务层按同构造一个。 */
export function ctxOf(actor: Actor) {
  return { state: {}, auth_user: { id: actor.id } }
}

/** 取当前用户在该店的有效权限点（旧端 ctx.perms 的等价物）。 */
export async function permsFor(actor: Actor, teamId: number): Promise<string[]> {
  const { effectivePermsForTeam } = await import('../../auth/rbac.js')
  return effectivePermsForTeam({ state: {}, auth_user: { id: actor.id } }, teamId)
}

/** 旧端 routes/task.js:162 —— 模板 upsert 在 handler 内 requirePerm('task.manage', teamId)。 */
export async function requireScheduleManage(actor: Actor, teamId: number): Promise<void> {
  const { requirePerm } = await import('../../auth/rbac.js')
  await requirePerm(ctxOf(actor), 'task.manage', teamId)
}

/** 旧端 routes/task.js:118 —— 无 team_id 的全局档视图走 requireAnyPerm('role.manage')。 */
export async function requireRoleManageAny(actor: Actor): Promise<void> {
  const { requireAnyPerm } = await import('../../auth/rbac.js')
  await requireAnyPerm(ctxOf(actor), 'role.manage')
}

/**
 * 店铺访问围栏（全局清单批）：auth 降到 `['user']` 后，店级路径在此按同判据补回
 * dispatch 层那道 `requireTeamAccess`——照 BoxService 服务内调用先例。
 */
export async function requireTeamAccessForActor(actor: Actor, teamId: number): Promise<void> {
  const { requireTeamAccess } = await import('../../auth/team-access.js')
  await requireTeamAccess(ctxOf(actor) as never, teamId)
}
