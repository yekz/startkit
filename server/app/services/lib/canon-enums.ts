// canon-enums.ts — canon 枚举单一事实源的 server 端消费器（SSOT 铁律 2.6）
//
// 数据来源：canon-schema.generated.json（由 `python tools/canon_orchestrator.py --all`
// 从 canon.d/data.enums.yaml 生成）。本文件只做「读生成物 + 暴露取值」，不内联任何副本，
//
// 本消费器即为此补链。

import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

interface CanonEnum {
  initial: string
  terminal: string[]
  values: string[]
}

const jsonPath = fileURLToPath(new URL('./canon-schema.generated.json', import.meta.url))
const RAW = JSON.parse(readFileSync(jsonPath, 'utf-8')) as {
  enums?: Record<string, CanonEnum>
}
const ENUMS: Record<string, CanonEnum> = RAW.enums || {}

/**
 * 取 canon 枚举值域。
 * 未登记的 key 返回空数组（不编造、不静默放行）：调用方须自行决定兜底语义，
 * 与旧端 `ENUM_VALUES[k] || []` 口径一致。
 */
export function enumValues(key: string): string[] {
  return ENUMS[key]?.values || []
}

/** 判断某值是否属于 canon 枚举值域（未登记枚举恒 false，与旧侧 includes 口径一致）。 */
export function inEnum(key: string, value: unknown): boolean {
  return typeof value === 'string' && enumValues(key).includes(value)
}

/** 取枚举初始态（未登记返回 null）。 */
export function enumInitial(key: string): string | null {
  return ENUMS[key]?.initial ?? null
}
