// utils/to-int.ts — F1 入参 id 容错（，E-23 全面去 _id 化）
// 背景：旧前端/旧测试契约传 `team_id: "1"`（数字字符串），新后端 AppBaseModel 数字主键。
// `typeof x === 'number'` 严格守卫拒收字符串 → 单店过滤静默失效（admin-web 挂机主因之一）。
// 统一放宽为「number 或数字字符串 → 正整数 number；其余类型/NaN/0/负/浮点 → null」。
//
// 用法：按原守卫 fallback 语义套用
//   fallback null      → const id = toPositiveInt(body.team_id)
//   fallback undefined → const id = toPositiveInt(body.team_id) ?? undefined
//   不引入脏数据：'abc'/0/null/undefined/浮点 一律拒绝，与旧行为（拒收）对齐。

/** 宽松正整数解析：number / 数字字符串 → 整数且 > 0 才收；其余 → null */
export function toPositiveInt(x: unknown): number | null {
  if (typeof x !== 'number' && typeof x !== 'string') return null
  if (typeof x === 'string' && x.trim() === '') return null
  const n = Number(x)
  return Number.isInteger(n) && n > 0 ? n : null
}

/** 宽松整数解析（保留 0 语义）：供 parent_id=0 表示「根节点/清空父级」等特殊场景 */
export function toIntInclZero(x: unknown): number | null {
  if (typeof x !== 'number' && typeof x !== 'string') return null
  if (typeof x === 'string' && x.trim() === '') return null
  const n = Number(x)
  return Number.isInteger(n) ? n : null
}

/**
 * team_id 三态判读（「全店缺省档」入参口径，乙）。
 * - 正整数 → 'one'：只看该店
 * - 有值而非正整数 → 'invalid'：**调用方必须 400**——把它读成 'all' 等于把范围从一家店
 *   静默放大到全部可见店（脏值 fail-closed，同本文件头注「不引入脏数据」口径）
 */
export type TeamScope =
  | { state: 'all' }
  | { state: 'one'; teamId: number }
  | { state: 'invalid' }

export function readTeamScope(raw: unknown): TeamScope {
  if (raw === undefined || raw === null) return { state: 'all' }
  if (typeof raw === 'string' && raw.trim() === '') return { state: 'all' }
  const id = toPositiveInt(raw)
  return id === null ? { state: 'invalid' } : { state: 'one', teamId: id }
}
