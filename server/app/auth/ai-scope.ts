// app/auth/ai-scope.ts — 鉴权子模块（AI 问答作用域店集）
// 无可见行的用户（含只有 owner_id、未落成员行的店老板）作用域为空集 —— fail-closed，不做全平台回退。
import type { AuthCtx } from './scope.js'

import { getVisibleTeamIds } from './visible-teams.js'
import { activeTeamIdsAmong } from '../services/lib/team-snapshot.js'

/**
 * ctx.state 上本文件唯一的 memo 键视图。为何要转达：AuthCtxState 把 memo 键的值面声明为 unknown
 * （同一枚袋里各文件缓存的条目类型不同），本键写入的是 number[] ⇒ 两侧不同源，按本文件键清单收窄。
 * 键的存在性由下面的 `if (memo[cacheKey])` 真值判定守卫，视图只定值形状。
 */
interface AiScopeMemo { _cachedAiScope: number[] }

export async function resolveAiScope(ctx: AuthCtx): Promise<number[]> {
  // 只作「有登录身份」的存在性判定；成员行与可见集一律由 getVisibleTeamIds 按 openid 锚解析
  const actor = ctx.auth_user
  if (actor?.id == null && !actor?.openid) return []

  const memo = (ctx.state || (ctx.state = {})) as unknown as AiScopeMemo // 双段转达：袋值面 unknown，本键写入 number[]
  const cacheKey = '_cachedAiScope'
  if (memo[cacheKey]) return memo[cacheKey]

  const white = await getVisibleTeamIds(ctx)
  const out = [...new Set(white.map((v) => v.team_id).filter(Boolean))]
  if (!out.length) {
    memo[cacheKey] = []
    return []
  }
  const activeIds = new Set(await activeTeamIdsAmong(out))
  const result = out.filter((id) => activeIds.has(id))
  memo[cacheKey] = result
  return result
}