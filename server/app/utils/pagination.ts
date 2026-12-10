/**
 * utils/pagination.ts — 分页参数归一化（全仓唯一实现）
 *
 * 统一边界：page ≥ 1；pageSize ∈ [options.min, options.max]
 * 默认边界：pageSize 20 ∈ [1, 200]（普通列表场景）
 *
 * 各调用方统一走本实现，避免分页边界出现多套口径。
 */

export interface PaginationOptions {
  /** pageSize 默认值（缺省 20） */
  default?: number
  /** pageSize 上限（缺省 200） */
  max?: number
  /** pageSize 下限（缺省 1） */
  min?: number
}

export interface PaginationResult {
  page: number
  pageSize: number
  skip: number
  limit: number
}

/**
 * 从原始 body 参数归一化分页三元组。
 * 任何非法值（NaN / 负数 / 非整数字符串）都回落到安全默认，不抛错。
 */
export function normalizePagination(
  pageRaw: unknown,
  sizeRaw: unknown,
  options: PaginationOptions = {}
): PaginationResult {
  const { default: defSize = 20, max = 200, min = 1 } = options

  const page = Math.max(1, Number(pageRaw) || 1)
  const rawSize = Number(sizeRaw)
  const size = Number.isFinite(rawSize) && rawSize > 0 ? rawSize : defSize
  const pageSize = Math.min(max, Math.max(min, Math.floor(size)))

  return { page, pageSize, skip: (page - 1) * pageSize, limit: pageSize }
}
