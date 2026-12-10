// services/lib/limits.ts — 查询硬上限的具名单源（DP-04-B 收口件）
//
// 三位以上的行数上限一律在此登记具名常量，调用点只写 CAP.*；
// 上限命中即代表结果被截断，业务侧需感知时用 capRows 的 truncated 标记，
// 禁止在查询点散落魔法数造成静默截断。
export const CAP = {
  ROLE_LIST: 200,
  BULK_SCAN: 5000,
  AI_HISTORY: 200,
  TASK_PAGE: 100,
  TASK_SCAN: 500,
  TEAM_BATCH: 1000,
  AI_TEAM_BATCH: 1000,
  BACKUP_WINDOW: 200,
  COMMENT_LIST: 200,
  TEAM_LIST: 200,
  FLOW_LIST: 100,
  SCHEMA_VERSION: 100,
} as const

/** 对查询构造器施加具名硬上限（链式返回原构造器）。 */
export function applyCap<T extends { limit(n: number): T }>(q: T, cap: number): T {
  return q.limit(cap)
}

/** 内存结果的截断判定：行数达到上限即视为 truncated。 */
export function capRows<T>(rows: readonly T[], cap: number): { rows: T[]; truncated: boolean } {
  return { rows: rows.slice(0, cap), truncated: rows.length > cap }
}