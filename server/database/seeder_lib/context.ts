// database/seeders/lib/context.ts
// 造数共享上下文 —— 各层之间传递已生成实体的索引，供后续层建立引用。
// 文档：docs/方案/-测试数据全量重构方案.md
import type { Baseline } from './baseline.js'

export interface LeaveRef {
  id: number
  teamId: number
  memberId: number
  status: string
  startDate: string
  endDate: string
  days: number
}

export interface ExpenseRef {
  id: number
  teamId: number
  memberId: number
  status: string
}

export interface SwapRef {
  id: number
  teamId: number
  fromUserId: number
  toUserId: number
  status: string
}

export interface TaskInstanceRef {
  id: number
  teamId: number
  status: string
  dueAt: Date
  assigneeIds: number[]
}

export interface SeedCtx {
  base: Baseline
  rnd: () => number
  /** 今天 00:00 */
  today: Date
  /** 时间窗起点 = today - 30 天 */
  pastStart: Date
  /** 时间窗终点 = today + 14 天 */
  futureEnd: Date

  // ── 产出索引 ──
  taskListIdsByTeam: Map<number, number[]>
  taskTemplateIdsByTeam: Map<number, number[]>

  taskInstances: TaskInstanceRef[]

  /** approved 请假覆盖：'YYYY-MM-DD' → userId 集合（R-SCHD-5/8/9 依据） */



  /** 日志收集 */
  log: (msg: string) => void
}



