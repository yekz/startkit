// transformers/admin-config-item.ts — 配置中心行 → admin.configList 出网视图
//
// 【取数与装配】
//   取数：`server/app/services/ConfigService.ts:212-218 configListWithValues()`
//         —— 返回类型已由该函数**显式标注**（13 键里 min/max/multiple_of 为条件键，:253-255 三处
//         条件展开），这是本 action 的 out 强度最高的证据形态。
//   脱敏与装配：`server/app/controllers/admin-config.ts:158-166`
//         `{ ...c, is_sensitive: sensitive, current: 掩码, default: 掩码 }`
//
// 【本文件只做「键集合白名单」，不做脱敏】
//   掩码实现位单源留在 `admin-config.ts:143-148 maskValue()`（长度≤16 全掩、更长留前4后4），
//   且其真实 wire 行为已被 HTTP 级红线守卫 `server/tests/config_sensitive_mask.spec.ts` 覆盖
//
//   ⇒ 本 Transformer 刻意**不复制** maskValue：第二份掩码实现＝漂移风险源；输入即 sanitized 行。
//
// 【当前白名单保留的列与剔除判据】
//   grep 口径：`grep -rn "<键名>" admin-web/src miniprogram` + 成员访问级复核
//   · `sensitive` —— 与 `is_sensitive` **同值重复键**（前者来自 `...c` 透传，后者是对外契约名）。
//     对外契约名）。消费方只读 `is_sensitive`：`SettingsView.vue` 2 处；成员访问级
//     `\.sensitive\b`（排除 `is_sensitive`/`sensitive_types`）在 admin-web/src 与 miniprogram **零命中**；
//     前端 `ConfigItem`（`SettingsView.vue:675-681`）也只声明 `is_sensitive?`。
//   · 值面（非键）敏感告警：`current`/`default` 承载凭据**掩码后**形态，仍属出网最敏感位；
//     任何后续改动须保持 backup.manage 门槛（`registry.ts:428`）不放宽。
//   保留列证据：`key`/`default`/`current`/`type`/`description`/`category`/`is_custom`/`min`/`max`/
//     `multiple_of`/`is_sensitive` 全部在 `SettingsView.vue:675-681 ConfigItem` 声明并驱动渲染
//     （名级 49 命中全为他域字段），保留。
//
// 约束（base.ts 三条硬约束）：纯函数、零 DB 查询、零 HttpContext；字段逐个显式声明，禁 `...rest`。
import { BaseTransformer } from './base.js'

/** 读取面：已过 maskValue 的 configList 行（条件键 min/max/multiple_of 缺席即不出网，禁补 null） */
export type AdminConfigItemRow = {
  key: string
  default: unknown
  current: unknown
  type: string
  description: string
  category: string
  is_custom: boolean
  source: 'db' | 'env' | 'default'
  /** canon 显式敏感标记（SSOT = canon.d/config.yaml `sensitive: true`） */
  sensitive: boolean
  is_sensitive: boolean
  min?: number
  max?: number
  multiple_of?: number
}

/** admin.configList 的 `configs` 单元出网视图（10 必填 + 3 条件键） */
export interface AdminConfigItemDTO {
  key: string
  /** 脱敏后默认值：敏感键为 `***` 或 `前4***后4`，非敏感键为 canon 原值（string/number/boolean/数组） */
  default: unknown
  /** 脱敏后当前值，形态同上 */
  current: unknown
  /** canon 声明类型（number/string/boolean/array…） */
  type: string
  description: string
  /** 分组键，标题文案读顶层 `categories` */
  category: string
  /** 是否被覆盖（source ≠ 'default'） */
  is_custom: boolean
  source: 'db' | 'env' | 'default'
  sensitive: boolean
  is_sensitive: boolean
  min?: number
  max?: number
  multiple_of?: number
}

class _AdminConfigItemTransformer extends BaseTransformer<AdminConfigItemRow, AdminConfigItemDTO> {
  item(src: AdminConfigItemRow): AdminConfigItemDTO {
    const out: AdminConfigItemDTO = {
      key: src.key,
      default: src.default,
      current: src.current,
      type: src.type,
      description: src.description,
      category: src.category,
      is_custom: src.is_custom,
      source: src.source,
      sensitive: src.sensitive === true,
      is_sensitive: src.is_sensitive === true,
    }
    // 条件键与 admin-config.ts 的 `...(reg.min != null ? {min} : {})` 同形：
    // 未声明域约束的键**整键缺席**，不得吐 null（前端 Input 的 min/max/step 判据是 `!= null`）。
    if (src.min != null) out.min = src.min
    if (src.max != null) out.max = src.max
    if (src.multiple_of != null) out.multiple_of = src.multiple_of
    return out
  }
}

export const AdminConfigItemTransformer = new _AdminConfigItemTransformer()
