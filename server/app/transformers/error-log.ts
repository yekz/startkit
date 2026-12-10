// transformers/error-log.ts — ErrorLog 模型 → API 视图
// 约束：纯函数，字段白名单显式声明（errorLogList 响应结构对齐）
// 剔除面（4 列，零消费端）：`req_id`／`client_type`／`page` 三列在写入侧恒为 null
//   （services/lib/error-log-record.ts:49-51），`user_id` 是裸 FK 且 ErrorLogView.vue 用
//   `openid`＋team_name 定位；四列在两端 grep 零读点。
import { BaseTransformer } from './base.js'
import type ErrorLog from '../models/ErrorLog.js'

export interface ErrorLogDTO {
  id: number
  team_id: number | null
  team_name: string
  openid: string | null
  action: string
  message: string | null
  stack: string | null
  source: string | null
  client_source: string | null
  kind: string
  created_at: string
}

class _ErrorLogTransformer extends BaseTransformer<ErrorLog, ErrorLogDTO> {
  item(src: ErrorLog): ErrorLogDTO {
    // team_name 为调用方注入的临时键（模型未声明列）：交叠型收敛读取形状；team 为已声明关联
    const anySrc = src as ErrorLog & { team_name?: string | null }
    return {
      id: src.id,
      team_id: src.team_id ?? null,
      team_name: src.team_id !== null ? (src.team?.name ?? '') : (anySrc.team_name ?? ''),
      openid: src.openid ?? null,
      action: src.action,
      message: src.message ?? null,
      stack: src.stack ?? null,
      source: src.source ?? null,
      client_source: src.client_source ?? null,
      kind: src.kind,
      created_at: src.created_at,
    }
  }
}

export const ErrorLogTransformer = new _ErrorLogTransformer()
