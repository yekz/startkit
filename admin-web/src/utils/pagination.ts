// utils/pagination.ts — 分页条窗口算法单源（各列表页共用这一份，改动只追这一个文件）
export interface PageItem {
  type: 'page'
  value: number
  isActive: boolean
}
export interface EllipsisItem {
  type: 'ellipsis'
}

/** 当前页 ±2 ＋首末页，中间断档用省略号；pageCount 恒 ≥1（空表也留一页，避免分页条闪没） */
export function pageItems(cur: number, pageCount: number): Array<PageItem | EllipsisItem> {
  const pages = Math.max(1, pageCount)
  const set = new Set<number>([1, pages])
  for (let p = cur - 2; p <= cur + 2; p++) if (p >= 1 && p <= pages) set.add(p)
  const sorted = [...set].sort((a, b) => a - b)
  const items: Array<PageItem | EllipsisItem> = []
  let prev = 0
  for (const p of sorted) {
    if (prev && p - prev > 1) items.push({ type: 'ellipsis' })
    items.push({ type: 'page', value: p, isActive: p === cur })
    prev = p
  }
  return items
}
