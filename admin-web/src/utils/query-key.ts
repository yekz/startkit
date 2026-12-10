// utils/query-key.ts — TanStack Query key 约定
// 单一约定：key = [action, params]，失效按 action 模块前缀匹配
// 例：qk('item.list', { team_id, page }) → ['item.list', { team_id, page }]
//     qk('item.list') → ['item.list']
// 失效示例：invalidateQueries(qkPrefix('task')) → 失效 'task' 与 'task.*' 全部查询

import type { Query } from '@tanstack/vue-query'

export type QueryKey = ReadonlyArray<unknown>

/** 构造 query key — action 名 + 可选参数对象 */
export function qk(action: string, params?: Record<string, unknown>): QueryKey {
  return params ? ([action, params] as const) : ([action] as const)
}

/**
 * 构造 mutation 成功后的失效过滤器 — 按 action 模块前缀失效。
 * TanStack 的 queryKey 过滤是逐元素部分匹配：{ queryKey: ['task'] } 匹配不到
 * ['task.list', …]（首元素是整串 'task.list'，非 'task'）＝静默 no-op；
 * 故返回 predicate 按字符串前缀匹配：首元素 === 前缀，或以其 + '.' 开头（包住全部子 action，不误伤同前缀异域）。
 * 用法：queryClient.invalidateQueries(qkPrefix('task'))
 */
export function qkPrefix(modulePrefix: string): { predicate: (query: Query) => boolean } {
  return {
    predicate: (query) => {
      const head = query.queryKey[0]
      return typeof head === 'string' && (head === modulePrefix || head.startsWith(modulePrefix + '.'))
    },
  }
}
