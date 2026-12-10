// server/app/services/lib/query-rows.ts — 原生查询 / 聚合查询结果行的单源读取形状
//
// 为什么存在：`db.rawQuery()` 与 `.count('alias')` 的返回行在 knex/Lucid 类型面里落回宽类型
// （raw 结果无泛型可推断），每个读取点各自补一句 `type AggregateRow = ...` 会重复且漂移——
// 同一事实被重复声明多份且互不相同，属漂移源。本文件是这些行的**唯一**声明处，
// 读取点只 `import type` 并做断言，禁再自造同族副本。
//
// 纪律：只声明本仓真实读取到的列，禁加 `[key: string]` 索引签名（那等于把形状还原成 any 袋）；
// 新增列前先确认有读取点，避免声明一堆没人读的字段。
import type { ResultSetHeader } from 'mysql2'

/** `rawQuery` 返回的单行视图：列值在驱动层是 number|string 混合，读取点自己收窄 */
export type RawRow = Record<string, unknown>

/** `rawQuery` 返回的行数组（全仓姿势＝`const [rows] = await db.rawQuery(...)` 解构首元） */
export type RawRows = RawRow[]

/**
 * 聚合 / 计数行：`COUNT(*) AS total` 一类既可能是别名列、也可能落进 Lucid 的 `$extras` 袋；
 * mysql2 下计数值可能是字符串，故数值列一律 `number | string`，由读取点 `Number()` 收口。
 */
export type AggregateRow = {
  $extras?: Record<string, number | string | undefined>
  total?: number | string
  cnt?: number | string
  ref_count?: number | string
  purpose_id?: number | null
}

/**
 * 写语句结果（INSERT 取 `insertId`、UPDATE/DELETE 取 `affectedRows`）。
 * 单源取 mysql2 的驱动声明，本仓不再抄一遍字段表。
 */
export type WriteResult = ResultSetHeader
