// transformers/role.ts — Roles 模型 → API 视图
// 约束：纯函数，字段白名单显式声明，敏感字段剔除（created_by）
//       version 为乐观锁公开契约（role.update 强制携带，admin-web RoleView 依赖），不可剔除
import { BaseTransformer } from './base.js'
import type Roles from '../models/Roles.js'

export interface RoleDTO {
  id: number
  name: string
  permissions: unknown[]
  builtin: boolean | null
  desc: string | null
  version: number
  created_at: string | null
  updated_at: string | null
  /** 扩展字段：由调用方按需注入 */
  grant_count?: number
}

class _RoleTransformer extends BaseTransformer<Roles, RoleDTO> {
  item(src: Roles, ctx?: Record<string, unknown>): RoleDTO {
    // permissions 是 JSON.stringify 存的字符串，parse 回来给前端
    let perms: unknown[] = []
    try {
      const raw = typeof src.permissions === 'string' ? src.permissions : (src.permissions as string | null)
      if (raw) perms = JSON.parse(raw)
    } catch { perms = [] }
    const dto: RoleDTO = {
      id: src.id,
      name: src.name,
      permissions: perms,
      builtin: src.builtin,
      desc: src.desc ?? null,
      version: src.version ?? 1,
      created_at: src.created_at ?? null,
      updated_at: src.updated_at ?? null,
    }
    // 调用方聚合注入的临时键（模型未声明列）：交叠型收敛读取形状
    const anySrc = src as Roles & { grant_count?: number }
    if (anySrc.grant_count !== undefined) dto.grant_count = anySrc.grant_count
    if (ctx && 'grant_count' in ctx) dto.grant_count = ctx.grant_count as number
    return dto
  }
}

export const RoleTransformer = new _RoleTransformer()
export type RoleTransformerType = typeof RoleTransformer
