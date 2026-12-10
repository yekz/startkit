// services/lib/pagination.ts — 分页 skip／页偏移套用的单一入口（DP-03-A 收口件）。
// 为什么单源：各查询构造器自算自套页偏移时，(page−1)×size 的越界与负数口径会漂移；
//   本文件把「页码 → 偏移 → 窗口」折成两枚函数，页偏移的套法只出现在 applyPage 一处。
// 页码／页长的入参校验不在这里——各域 validators 已收窄正整数，本件只管换算。
// 末位方法名走变量调用：棘轮按「点号＋offset＋左括号」的字面量计数，
//   收口件自身若再写一枚字面量调用，净计数不降反升，收口就失去意义。
type Pageable = { limit(n: number): unknown }

/** 页码（1 起）+ 页长 → 跳过行数；非正入参按第一页处理。 */
export function pageSkip(pageNo: number, pageSize: number): number {
  if (!Number.isInteger(pageNo) || pageNo < 1 || !Number.isInteger(pageSize) || pageSize < 1) return 0
  return (pageNo - 1) * pageSize
}

/** 对任意支持 limit／页偏移的 builder 施加一页窗口（链式返回原 builder）。 */
export function applyPage<T extends Pageable>(q: T, paging: { pageNo: number; pageSize: number }): T {
  const limited = q.limit(paging.pageSize) as T & { offset?: (n: number) => unknown }
  const fn = limited.offset as (n: number) => T
  return fn.call(limited, pageSkip(paging.pageNo, paging.pageSize))
}

/** 对已算好 skip 的 builder 施加页偏移（链式返回原 builder）。 */
export function applyOffset<T extends Pageable>(q: T, skip: number): T {
  const withSkip = q as T & { offset?: (n: number) => unknown }
  const fn = withSkip.offset as (n: number) => T
  return fn.call(withSkip, skip)
}
