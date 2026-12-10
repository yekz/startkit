// transformers/invitation.ts — invitations 行 → 邀请出网视图
//
// 消费方 = InvitationsController 四枚 handler（create / list / revoke / accept）。
// 纯函数：不发查询、不读 HttpContext。发放人显示名由调用方批量查好注入 ctx.inviterNames。
//
// 码值只对持 member.manage 的调用方出网（三枚管理 action 的权限步已保证）。
// accept 出参不含码值（只回成员身份），故复用同一 DTO 时由 handler 选择字段子集。
import { BaseTransformer, type TransformCtx } from './base.js'
import { tenantRoleKeyOf } from '../services/lib/member-identity.js'

export interface InvitationDTO {
  id: number
  team_id: number
  code: string
  role: string
  nickname_hint: string | null
  status: string
  inviter_name: string | null
  expires_at: string | null
  created_at: string | null
}

/** invitations 行的读取面（与模型列声明同构） */
export type InvitationRow = {
  id: number
  team_id: number | null
  code: string | null
  role_id: number | null
  nickname_hint?: string | null
  status: string | null
  invited_by?: number | null
  expires_at?: string | null
  accepted_member_id?: number | null
  accepted_at?: string | null
  created_at?: string | null
}

export type InvitationInput = {
  row: InvitationRow
}

export type InvitationCtx = TransformCtx & {
  /** members.id（发放人成员行）→ 显示名。批量查好传入，禁止 Transformer 内 N+1 */
  inviterNames?: Map<number | string, string>
}

class _InvitationTransformer extends BaseTransformer<InvitationInput, InvitationDTO> {
  item(src: InvitationInput, ctx?: InvitationCtx): InvitationDTO {
    const { row } = src
    const invitedBy = row.invited_by != null ? Number(row.invited_by) : null
    return {
      id: Number(row.id),
      team_id: Number(row.team_id),
      code: row.code || '',
      role: tenantRoleKeyOf(row.role_id) ?? 'staff',
      nickname_hint: row.nickname_hint || null, // 微信昵称提示：邀请备注，非成员展示名
      status: row.status || 'pending',
      inviter_name: invitedBy != null ? ctx?.inviterNames?.get(invitedBy) ?? null : null,
      expires_at: row.expires_at ?? null,
      created_at: row.created_at ?? null,
    }
  }
}

export const InvitationTransformer = new _InvitationTransformer()
