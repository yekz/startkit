// transformers/approval-flow.ts — ApprovalFlows 行 → approval_flow.* 出网视图（裸模型出网收口·批I）
//
// 职责：ApprovalFlows 行 → approval_flow.* 出网视图（显式白名单出网）。收口站点：
//   · services/ApprovalFlowService.ts::listFlows / ::show / ::update / ::rollback / ::historyFlow
//     各响应一律经本层白名单投影，禁直吐裸模型行或 `...row.toJSON()` 裸展开。
//
// 白名单口径 = 显式列字段，不用 `...rest`。出网剔除 4 列：`created_by`／
// `updated_by`／`created_at`／`updated_at`＝纯审计列。判据＝唯一消费面 admin-web
// ApprovalFlowView.vue:334 的本地 interface 只声明 8 键（不含这四列）、miniprogram 对该域零调用；
// 写侧（create/update/rollback/snapshot）照常落这些列。
//
// 契约真相复用 `wire.ts::ApprovalFlowRowDTO`（approval_flow.list/show/update/rollback 已落籍 EXACT_OUT_TYPES，
// 本文件不再声明第二份字段表；parsedDefinition 在该 DTO 上是**可选键**——list 行不带（前端
// ApprovalFlowView.vue:418 自会 `row.parsedDefinition ?? safeParseDef(row.definition)` 回退），
// show/update/rollback 行必带，语义＝解析后 definition，JSON.parse 失败 = null）。
//
// 约束（base.ts 三条硬约束）：纯函数、零 DB 查询、零 HttpContext；字段逐个显式声明，禁 `...rest`。
import { BaseTransformer } from './base.js'
import type { ApprovalFlowRowDTO, ApprovalFlowVersionRowDTO } from './wire.js'

/** ApprovalFlows 行的读取面（与模型列声明同构，测试可直接喂 plain object）
 *  `created_by`／`updated_by`／`created_at`／`updated_at` 四列留在读取面（＝模型现状形状），
 *  但已不在出网白名单内——投影层不再取它们，测试可继续喂真值以证「有值也不得出网」。 */
export type ApprovalFlowRow = {
  id: number
  team_id: number | null
  business_type: string
  name: string
  version: number
  /** booleanColumns 成员：模型 after:find/fetch 钩子已 cast 为 boolean */
  is_active: boolean
  definition: string
  created_by: number | null
  updated_by: number | null
  created_at: string | null
  updated_at: string | null
}

/** detail 视图 = 11 列全量 + parsedDefinition（键恒存在，解析失败 = null） */
export type ApprovalFlowDetailDTO = ApprovalFlowRowDTO & { parsedDefinition: unknown }

/** definition 列 → parsedDefinition（JSON.parse 失败 = null） */
function parseDefinition(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

class _ApprovalFlowTransformer extends BaseTransformer<ApprovalFlowRow, ApprovalFlowRowDTO> {
  /** approval_flow.list 行：列白名单 7 键（不含 4 枚审计列），不带 parsedDefinition 键 */
  item(src: ApprovalFlowRow): ApprovalFlowRowDTO {
    return {
      id: src.id,
      team_id: src.team_id ?? null,
      business_type: src.business_type,
      name: src.name,
      version: src.version,
      is_active: src.is_active,
      definition: src.definition,
    }
  }

  /** show/update/rollback 行：item() 的 7 键 + parsedDefinition（共 8 键，该键恒存在） */
  detail(src: ApprovalFlowRow): ApprovalFlowDetailDTO {
    return {
      id: src.id,
      team_id: src.team_id ?? null,
      business_type: src.business_type,
      name: src.name,
      version: src.version,
      is_active: src.is_active,
      definition: src.definition,
      parsedDefinition: parseDefinition(src.definition),
    }
  }
}

export const ApprovalFlowTransformer = new _ApprovalFlowTransformer()

/** ApprovalFlowVersions 行的读取面（模型现状形状：被剔的四列仍在，喂真值以证不得出网） */
export type ApprovalFlowVersionRow = {
  id: number
  flow_id: number
  team_id: number | null
  business_type: string
  name: string
  version: number
  definition: string
  created_by: number | null
  created_at: string | null
}

/**
 * 版本快照投影（approval_flow.history）＝5 键白名单。
 * 剔 `team_id`／`business_type`／`name`（快照期对主表的冗余复制，回滚只读 definition／version）
 * 与 `created_by`（裸 FK）；判据＝该面两端零消费点，服务端仅断言 id／version／definition。
 */
class _ApprovalFlowVersionTransformer extends BaseTransformer<ApprovalFlowVersionRow, ApprovalFlowVersionRowDTO> {
  item(src: ApprovalFlowVersionRow): ApprovalFlowVersionRowDTO {
    return {
      id: src.id,
      flow_id: src.flow_id,
      version: src.version,
      definition: src.definition,
      created_at: src.created_at ?? null,
    }
  }
}

export const ApprovalFlowVersionTransformer = new _ApprovalFlowVersionTransformer()
