// app/auth/ai-perms.ts — AI 问答上下文的权限解析
//
// 【为什么独立成文件】
//   ① 可测试：Controller 的导出面受 ACTION_META 守卫约束，不宜为测试外挂非 action 导出；
//   ② 可复用：AI 之外任何「需要知道请求方在某店实际权限」的场景都能直接调它。
//
// 【取值口径：perms 的来源】
//   `ctx.auth_user` 是 Users 模型实例，其上**没有 perms 字段**——权限由 team-access 注入
//   `ctx.state.perms`。必须读 `ctx.state.perms`：从 `ctx.auth_user` 取 perms 会拿到 undefined →
//   恒空集 → ask-context.isAdminRole() 恒 false → AI 永远按「非管理员」口径组织上下文。
//
// 【口径】
//   - 显式单店（teamId 非空）→ rbac.effectivePermsForTeam（owner 返回 ALL_PERMS，成员走角色授权）；
//   - 全局模式（teamId 为空，多店）→ 取**所有可见店权限的交集**（fail-closed：
//     任一可见店无该权限即不成立，避免拿 A 店的 task.manage 去渲染 B 店数据）。

import type { AuthCtx } from './scope.js'

/** 最小上下文契约：只取 AuthCtx 的 auth_user 与 state 两槽（其余字段不关心，避免与 HttpContext 强耦合）。
 *  形状单源 = AuthCtx ⇒ 与 rbac.effectivePermsForTeam 的入参型双向可赋值，调用点不需 cast。 */
export type AiPermsCtx = Pick<AuthCtx, 'auth_user' | 'state'>

/**
 * 解析请求方的实际权限集合。
 *
 * @param ctx            已注入 auth_user 的上下文
 * @param teamId        显式店铺 ID；null = 全局模式（问全部可见店）
 * @param visibleTeamIds 全局模式下的可见店集合（单店模式下忽略）
 */
export async function resolveAiPerms(
  ctx: AiPermsCtx,
  teamId: number | null,
  visibleTeamIds: number[] = [],
): Promise<string[]> {
  // 只作「有登录身份」的存在性判定；成员行与权限点一律由 effectivePermsForTeam 按 openid 锚解析
  if (ctx?.auth_user?.id == null && !ctx?.auth_user?.openid) return []

  const state = ctx.state

  // 已有「同店」注入则零开销复用；不同店（或全局模式）不复用，防拿错店的权限
  if (teamId != null && state?.teamId === teamId && Array.isArray(state.perms) && state.perms.length) {
    return state.perms as string[]
  }

  const targets = teamId != null ? [teamId] : visibleTeamIds
  if (!targets.length) return []

  const { effectivePermsForTeam } = await import('./rbac.js')
  // 各店互不依赖 → 并发解析，避免全局模式下的串行放大
  const lists = await Promise.all(targets.map((sid) => effectivePermsForTeam(ctx, sid)))
  const first = lists[0] ?? []
  if (lists.length === 1) return first
  // 交集：全局模式下「每家可见店都有」才算有
  return lists.reduce((acc, list) => acc.filter((p) => list.includes(p)), first)
}
