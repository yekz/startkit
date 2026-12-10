// transformers/team-member.ts — 成员行 → member.list 出网视图
//
// 出处：《三端契约层引入方案》§3 阶段一 Step 2 点名项（`TeamMemberTransformer`，
// member 域是 Top-2 热点里唯一没有 Transformer 的）。消费方 = `TeamMembersController`
// 的 list 双路径（单店 / 跨店聚合）。
//
// 契约真相复用 `wire.ts::TeamMemberListRowDTO`（三端 action-contract 的 member.list 出参），
// 本文件不再声明第二份字段表。
//
// 纯函数：不发 DB 查询——`perf_review_enabled` 与离场时刻都长在成员行上（一行＝一个微信在
//   一个租户的身份），租户内可见字段一律从 `row` 取，无需再关联 C 端注册行。
import { BaseTransformer, type TransformCtx } from './base.js'
import type { TeamMemberListRowDTO } from './wire.js'
import { isRealOpenid } from '../services/openid.js'
import { tenantRoleKeyOf } from '../services/lib/member-identity.js'

/** member.list 出参 = wire 契约同一款（禁在此重列字段，防两表各漂） */
export type TeamMemberDTO = TeamMemberListRowDTO

/** members 行的读取面（与模型的列声明同构） */
export type TeamMemberRow = {
  id: number
  team_id: number | null
  openid: string | null
  role_id: number | null
  status: string | null
  nickname: string | null
  display_name: string | null
  avatar_url: string | null
  phone: string | null
  perf_review_enabled?: boolean | null
  invited_at?: string | null
  joined_at?: string | null
  left_at?: string | null
  removed_at?: string | null
}

/** 转换输入：成员行本身即完整身份档，无外部关联腿 */
export type TeamMemberInput = {
  row: TeamMemberRow
}

/** 转换上下文：invite_code 透出闸＝按店谓词（跨店聚合逐店 member.manage 门控） */
export type TeamMemberCtx = TransformCtx & {
  canSeeInviteCode?: boolean | ((teamId: number) => boolean)
}

class _TeamMemberTransformer extends BaseTransformer<TeamMemberInput, TeamMemberDTO> {
  item(src: TeamMemberInput, _ctx?: TeamMemberCtx): TeamMemberDTO {
    const { row } = src
    const pending = row.status === 'pending'

    const dto: TeamMemberDTO = {
      id: row.id,
      team_id: Number(row.team_id),
      // 人员列取值域＝members.id：身份行本身就是「人」
      user_id: row.id,
      role: tenantRoleKeyOf(row.role_id) ?? 'staff',
      status: row.status ?? '',
      // 展示名长在成员行上（每租户一份），未入伙行给占位文案
      nickname: row.nickname || (pending ? '待加入' : '微信用户'),
      display_name: row.display_name || '',
      avatar_url: row.avatar_url || '',
      // 头像临时链接：本地库无签名换链，与 avatar_url 同值（两端各自的读法不同，故双键出网）
      avatar_temp_url: row.avatar_url || '',
      phone: row.phone || null,
      // 未绑微信判据 = services/openid.ts（占位行的假值形态同样算未绑，可取绑定码）
      has_wechat: isRealOpenid(row.openid),
      openid: row.openid || '',
      invited_at: row.invited_at ?? null,
      joined_at: row.joined_at ?? null,
      removed_at: row.removed_at ?? null,
      // 离场时刻优先读专列 `left_at`；历史行只在 removed_at 上留痕，故回落它
      left_at: row.left_at ?? (row.status === 'left' ? row.removed_at ?? null : null),
      // 成员行即租户绑定，「主租户」恒等于本行 team_id
      primary_team_id: row.team_id != null ? Number(row.team_id) : null,
      /** 是否参与业绩考核（人级一档，长在成员行上，取值域＝本租户内）：
       *  后台与小程序员工档案的开关读的就是它，缺键＝已关的人刷新后显示成已开（会撒谎的开关），故恒回。 */
      perf_review_enabled: row.perf_review_enabled !== false,
    }
    return dto
  }
}

export const TeamMemberTransformer = new _TeamMemberTransformer()
