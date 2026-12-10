// services/lib/task-visibility.ts — 任务域「可见性／归属／完成态」SQL 谓词单源（第四期审计 DP-01-A）
//
// 落点在此而非 `TaskService.ts` 内部：这四枚谓词原本是列表函数体内的闭包 `const`，
// 既不可 import 也不可单测 ⇒ 「谁能在列表里看到这条任务」的权威表达没法被第二条读
// `task_instances` 的路径复用（第四期审计 DP-01 判据①，`ask-context` / `PunchListener`
//
// 口径三条（改本件必须同时看懂这三面，禁只按字符串增删）：
//   1. `assignee_ids`／`completed_by` 落库为 `JSON.stringify(number[])`，成员判定走
//      `JSON_CONTAINS`。两列是 TEXT 而非 JSON 列，库里一枚非法 JSON 会让裸 `JSON_CONTAINS`
//      抛 3141——现形形态只兜 NULL（`COALESCE(<列>, '[]')`），脏值免疫（`JSON_VALID` 前置）
//      属另一格，七枚裸腿由守卫 `tests/test_grant_json_predicate.py` ③ 名册逐枚在册。
//   2. 空 `assignee_ids` 回退旧列 `assignee_id`（历史单负责人行），故「负责人」判定恒为
//      「JSON 命中 OR 旧列命中」两腿，禁只留 JSON 腿（会漏掉存量单负责人任务）。
//
// 占位符枚数与顺序＝调用方绑参顺序，禁在不改调用点的情况下增删 `?`。
// 本件只出 SQL 片段与子句构造器，不连库、不查模型、不做权限判定（判定入口在 `lib/task-auth.ts`）。

/** 可见性子句的最小方法面（同 alive/enabledOnly 垫片家族）：链式返回 this，禁落 any。 */
export interface TaskFilterClause {
  where(...args: unknown[]): this
  whereIn(column: string, values: readonly unknown[]): this
  whereRaw(...args: unknown[]): this
  orWhere(...args: unknown[]): this
  orWhereRaw(...args: unknown[]): this
}

/** JSON 数组列含某 id 的谓词；占位符一枚＝该 id。 */
export const hasJsonId = (col: string) =>
    `COALESCE(JSON_CONTAINS(COALESCE(${col}, '[]'), CAST(? AS JSON)), 0) = 1`

/**
 * 人员列的作用域：单枚 `members.id`，或**同一人在各店的席位集合**。
 *
 * 「我负责的／我创建的」在跨店视图里必须按**人**算，不能按**席位**算：人员列（`creator_id`／
 * `assignee_ids`）落的是成员行主键，同一个人在三家店就是三个互相不同的主键；而会话的
 * `actor.id` 只是「该微信首个 active 席位」那一枚。拿它单独比对，本人在别店的任务一律漏掉
 * （身份腿迁移后的回归，见 `tests/task_list_cross_team.spec.ts`）。
 */
export type IdScope = number | readonly number[]

const scopeOf = (ids: IdScope): number[] =>
  (Array.isArray(ids) ? ids : [ids as number])
    .map((x) => Number(x))
    .filter((n) => Number.isFinite(n) && n > 0)

/** 旧列单负责人腿（口径 2 的回退面）：`assignee_ids` 为空数组时按 `assignee_id` 相等命中。 */
export const matchLegacyAssignee = (b: TaskFilterClause, id: number) => {
  b.whereRaw("JSON_LENGTH(COALESCE(assignee_ids, '[]')) = 0").where('assignee_id', id)
}

/** assigneeIdsOf 的 SQL 等价：assignee_ids 命中；为空数组时回退旧列 assignee_id。收单枚或席位集合。 */
export const matchAssignee = (b: TaskFilterClause, ids: IdScope) => {
  const scope = scopeOf(ids)
  // 空集＝不可能命中（禁退化成「不过滤」，那会把全店任务放给一个没有席位的人）
  if (!scope.length) { b.whereRaw('1 = 0'); return }
  if (scope.length === 1) {
    const id = scope[0] as number
    b.whereRaw(hasJsonId('assignee_ids'), [id])
    b.orWhere((x: TaskFilterClause) => {
      matchLegacyAssignee(x, id)
    })
    return
  }
  b.where((y: TaskFilterClause) => {
    for (const id of scope) {
      y.orWhereRaw(hasJsonId('assignee_ids'), [id])
      y.orWhere((x: TaskFilterClause) => {
        matchLegacyAssignee(x, id)
      })
    }
  })
}

/** isCompleted 的 SQL 等价：completed_at 已置，或会签（mode=1）全员已签署。 */
export const COMPLETED_EXPR = `(
    completed_at IS NOT NULL
    OR (mode = 1 AND (
      (JSON_LENGTH(COALESCE(assignee_ids, '[]')) > 0
        AND COALESCE(JSON_CONTAINS(COALESCE(completed_by, '[]'), assignee_ids), 0) = 1)
      OR (JSON_LENGTH(COALESCE(assignee_ids, '[]')) = 0
        AND assignee_id IS NOT NULL
        AND COALESCE(JSON_CONTAINS(COALESCE(completed_by, '[]'), CAST(assignee_id AS JSON)), 0) = 1)
    ))
  )`
