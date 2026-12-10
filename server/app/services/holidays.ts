// services/holidays.ts — 国家法定节假日（纯函数，无 I/O）
// 数据单一事实源 = canon.d/data.holidays.yaml（经 canon_schema 校验），
//   由 tools/gen_holidays_js.py 生成 server/app/services/lib/canon-holidays.generated.ts，
// 年度维护：每年国务院放假安排公布后，更新 canon.d/data.holidays.yaml 并重跑
//   `python tools/gen_holidays_js.py`，本文件逻辑零改动。
// 语义：statutory=法定节假日（放假）；makeup=调休补班（周末上班）。

import { HOLIDAYS } from './lib/canon-holidays.generated.js'
import { isWeekend } from '@app/common'

/** 由 canon 单一事实源构建「年份 → 该类型日期 Set」映射。 */
function buildYearMap(type: 'statutory' | 'makeup'): Record<string, Set<string>> {
  const map: Record<string, Set<string>> = {}
  for (const [year, entries] of Object.entries(HOLIDAYS)) {
    map[year] = new Set(entries.filter((e) => e.type === type).map((e) => e.date))
  }
  return map
}

const STATUTORY_BY_YEAR = buildYearMap('statutory')
const MAKEUP_BY_YEAR = buildYearMap('makeup')

function yearOf(dateStr: string): string {
  return (dateStr || '').slice(0, 4)
}

/** 是否法定节假日（放假）。未登记年份返回 false（不误判不编造）。 */
export function isStatutoryHoliday(dateStr: string): boolean {
  return (STATUTORY_BY_YEAR[yearOf(dateStr)] || new Set()).has(dateStr)
}

/** 是否调休补班（周末上班）。未登记年份返回 false。 */
export function isMakeupWorkday(dateStr: string): boolean {
  return (MAKEUP_BY_YEAR[yearOf(dateStr)] || new Set()).has(dateStr)
}

/** 法定节假日名（非节假日返回空串）。 */
export function holidayName(dateStr: string): string {
  const entries = HOLIDAYS[yearOf(dateStr)] || []
  const hit = entries.find((e) => e.date === dateStr && e.type === 'statutory')
  return hit ? hit.name : ''
}

/**
 * 人流日判断（硬规则引擎 peak 字段消费）：
 *   周末 **或** 法定节假日（statutory），但调休补班（makeup）**不算**人流日。
 *   未登记年份回退为仅判周末（不误判不编造）。
 */
export function isPeakDay(dateStr: string): boolean {
  const year = yearOf(dateStr)
  const hasData = STATUTORY_BY_YEAR[year] !== undefined || MAKEUP_BY_YEAR[year] !== undefined
  if (hasData) {
    if (isMakeupWorkday(dateStr)) return false
    if (isStatutoryHoliday(dateStr)) return true
  }
  // 周末判定不在此重算：isWeekend 单源 = @app/common（三端共享，直接取用）
  return isWeekend(dateStr)
}