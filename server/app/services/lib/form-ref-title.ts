// form-ref-title.ts — form_submissions.ref_type → 业务行（可读标题 + 归属人）映射单源（老板全局数据视图的 `ref_title`／`submitter_name` 两键）
//
// 表驱动：每枚 ref_type 一条 spec（归属模型 + select 列白名单 + 标题与归属人构造），禁散进 controller。
// 一趟 whereIn 同时取标题与归属人，禁拆成两次查询（N+1）。

//   · 任意型查无该行（业务单已物理删/软删后 scope 过滤）同样回落 `#<ref_id>`，禁报错。
//   · 归属人列各表不同名（user_id／created_by／requested_by／assignee_id），只做服务端内部回落，
//     不出网（created_by/updated_by 属内部审计列，禁进 DTO）。
import TaskInstances from '../../models/TaskInstances.js'

/** 本文件对模型的用法只有一条链：按 id 批量取指定列（whereIn+select 两法）。
 *  六型各为独立 Lucid 模型类，联合起来不便直调 query()，故按该链收敛形签
 *  （手法同 services/lib/ActivityFeed.ts 的并轨形签收敛，禁回落 any）。 */
type RefRowsQuery = PromiseLike<Array<Record<string, unknown>>> & {
  select(...columns: string[]): PromiseLike<Array<Record<string, unknown>>>
}
type RefModel = {
  query(): { whereIn(column: string, values: readonly unknown[]): RefRowsQuery }
}

/** 唯一的形签收敛位：模型类只在这里被视作 RefModel，其余读法走类型直读 */
function asRefModel(model: typeof TaskInstances): RefModel {
  return model as unknown as RefModel
}

type RefSpec = {
  /** Lucid 模型静态面，按本文件实际用法收敛（见上方 RefModel） */
  model: RefModel
  /** select 列白名单（含 id） */
  pick: string[]
  /** 从裸行构造标题；返回空串/ null 视同无标题，走回落 */
  title: (row: Record<string, unknown>) => string | null
  /** 业务行归属人 user id；0/ null 视同无归属人，提交人回落不成立 */
  actor?: (row: Record<string, unknown>) => number
}

const SPECS: Record<string, RefSpec> = {
  task_instance: {
    model: asRefModel(TaskInstances),
    pick: ['id', 'name', 'assignee_id', 'creator_id'],
    title: (r) => str(r.name),
    actor: (r) => num(r.assignee_id) || num(r.creator_id),
  },
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v !== '' ? v : null
}

function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

export type RefInfo = {
  /** ref_type → (ref_id → 标题)；无 spec 型不出现在结果里 */
  titles: Map<string, Map<number, string>>
  /** ref_type → (ref_id → 归属人 user id)；列缺失或值 ≤0 的行不进结果 */
  actors: Map<string, Map<number, number>>
}

/** ref_type 分组批量回读业务行的标题与归属人；每型一条 whereIn（禁 N+1） */
export async function resolveRefInfo(
  rows: Array<{ ref_type: string; ref_id: number }>,
): Promise<RefInfo> {
  const idsByType = new Map<string, Set<number>>()
  for (const r of rows) {
    if (!SPECS[r.ref_type]) continue
    const id = Number(r.ref_id)
    if (!Number.isFinite(id) || id <= 0) continue
    let bucket = idsByType.get(r.ref_type)
    if (!bucket) {
      bucket = new Set()
      idsByType.set(r.ref_type, bucket)
    }
    bucket.add(id)
  }

  const titles = new Map<string, Map<number, string>>()
  const actors = new Map<string, Map<number, number>>()
  await Promise.all(
    [...idsByType].map(async ([refType, ids]) => {
      const spec = SPECS[refType]
      if (!spec) return
      const found: Array<Record<string, unknown>> = await spec.model
        .query()
        .whereIn('id', [...ids])
        .select(...spec.pick)
      const tMap = new Map<number, string>()
      const aMap = new Map<number, number>()
      for (const row of found) {
        const id = Number(row.id)
        const t = spec.title(row)
        if (t) tMap.set(id, t)
        const a = spec.actor ? spec.actor(row) : 0
        if (a) aMap.set(id, a)
      }
      titles.set(refType, tMap)
      actors.set(refType, aMap)
    }),
  )
  return { titles, actors }
}
