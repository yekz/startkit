// transformers/admin-user-list.ts — Users 行 → 管理端用户列表视图
// 约束：纯函数，字段白名单显式声明（userList 响应结构对齐）
//       派生字段（member_team_count / primary_team_*）从调用方批量注入的 `ctx.memberRowsByOpenid`
//       计算——身份行（`members`）按 openid 关联到 C 端注册行，Transformer 内禁发查询。
import { BaseTransformer } from './base.js'
import type { TransformCtx } from './base.js'
import type Members from '../models/Members.js'
import type Users from '../models/Users.js'
/** 转换上下文扩展槽：openid → 该微信名下的全部身份行（调用方按 id 升序一次查好） */
interface AdminUserListCtx extends TransformCtx {
  memberRowsByOpenid?: Map<string, Members[]>
}

export interface AdminUserListDTO {
  id: number
  openid: string
  nickname: string
  display_name: string
  avatar_url: string | null
  phone: string | null
  status: string
  /** 主租户＝该微信最早绑定的那个在册租户（身份行 id 升序首行）；无在册行即 null */
  primary_team_id: number | null
  primary_team_name: string
  member_team_count: number
  created_at: string
  last_login_at: string | null
  profile_complete: boolean
  has_bind_code: boolean
  has_avatar: boolean
}

class _AdminUserListTransformer extends BaseTransformer<Users, AdminUserListDTO> {
  item(src: Users, ctx?: AdminUserListCtx): AdminUserListDTO {
    const rows = (src.openid ? ctx?.memberRowsByOpenid?.get(src.openid) : undefined) ?? []
    const activeRows = rows.filter((m) => m.status === 'active' && m.team_id != null)
    const primaryTeamId = activeRows.length ? Number(activeRows[0]?.team_id) : null
    return {
      id: src.id,
      openid: src.openid ?? '',
      nickname: src.nickname ?? '',
      display_name: src.display_name ?? '',
      avatar_url: src.avatar_url ?? null,
      phone: src.phone ?? null,
      status: src.status ?? 'active',
      primary_team_id: primaryTeamId,
      primary_team_name: primaryTeamId != null ? (ctx?.teamNames?.get(primaryTeamId) ?? '') : '',
      member_team_count: activeRows.length,
      created_at: src.created_at ?? '',
      last_login_at: src.last_login_at ?? null,
      profile_complete: !!(src.nickname && src.nickname !== '微信用户'),
      // 绑定码长在成员身份行上（未绑微信的占位身份行持码），故读本人任一在册身份行的码
      has_bind_code: activeRows.some((m) => !!(m.bind_code && m.bind_code !== '')),
      has_avatar: !!src.avatar_url,
    }
  }
}

export const AdminUserListTransformer = new _AdminUserListTransformer()
