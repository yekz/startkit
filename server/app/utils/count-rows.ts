// utils/count-rows.ts — 计数下推 SQL 的唯一实现（PD-06-A）
// 背景：仓库里多处「只数个数」的调用写成 `(await X.query()...exec()).length`，
// 把整批行（含全部列）读进内存再丢弃；表大即热路径成本。统一收成一枚走
// `COUNT(*)` 的出口，调用方只换出口、不换谓词 ⇒ 返回数字等价于逐行 `.exec()).length`。
//
// 双取原因同 `services/LendingService.ts` 对 `sum(... as total)` 的处理：
// Lucid 版本差异常把聚合结果落在 `$extras.total` 或顶层 `total` 两处之一，任一为空按 0。

/** 把任意「已带好谓词的查询器」当 `COUNT(*)` 数一遍，返回行数。 */
export async function countRows(query: { count(expression: string): Promise<unknown> }): Promise<number> {
  const res = (await query.count('* as total')) as Array<{ total?: number | string; $extras?: { total?: number | string } }>
  const first = res[0]
  return Number(first?.$extras?.total ?? first?.total ?? 0)
}
