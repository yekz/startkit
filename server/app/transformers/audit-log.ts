// transformers/audit-log.ts — AuditLogs 行 → audit.list 出网视图
//
// 出处：《三端契约层引入方案》阶段一「裸模型出网收口」（批L-8）。收口站点 =
//   controllers/AuditLogsController.ts::list 的 `data: { logs }`（Lucid 模型数组直返）。
//
// 剔除列（1 列）：`on_behalf_of`（模拟态真实发起人 FK）——唯一消费面 AuditView.vue 行内只绑
//   id／created_at／user_id／action／team_id／target_type／target_id；筛选在 SQL 侧完成
//   （AuditLogsController.ts:59-61），CSV 导出直读模型列（:82 toCsvRow），两端零读点。
// `before`／`after` 是审计 diff 本体＝该页的产品载荷，保留。
//
// 约束（base.ts 三条硬约束）：纯函数、零 DB 查询、零 HttpContext；字段逐个显式声明，禁 `...rest`。
import { BaseTransformer } from './base.js'
import type { AuditLogRowDTO } from './wire.js'
import type AuditLogs from '../models/AuditLogs.js'

class _AuditLogTransformer extends BaseTransformer<AuditLogs, AuditLogRowDTO> {
  item(src: AuditLogs): AuditLogRowDTO {
    return {
      id: src.id,
      team_id: src.team_id ?? null,
      user_id: src.user_id ?? null,
      action: src.action,
      target_type: src.target_type ?? null,
      target_id: src.target_id ?? null,
      before: src.before ?? null,
      after: src.after ?? null,
      created_at: src.created_at,
    }
  }
}

export const AuditLogTransformer = new _AuditLogTransformer()
