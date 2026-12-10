// TeamMembersController.ts — 成员名册读侧单源（成员写面
// invite／join／add／remove／leave／rejoin／revoke／updateRole／update／setPrimary／
// impersonate／exitImpersonate 与加入码、模拟登录随产品面下线，本文件只余 `member.list`
// 一条读腿——它是保留面（小程序 app.ts 全局 userMap、s-member-picker、任务负责人候选、
// 后台 TaskView／VerifyView／teams/users.ts、服务端 TaskService 姓名派生）的成员名册来源。
import type { HttpContext } from '@adonisjs/core/http'
import { Members, qMembers } from '../services/lib/model-access.js'
import { err } from '../services/util.js'
import { requireTeamAccess } from '../auth/team-access.js'
import { getVisibleTeamIds } from '../auth/visible-teams.js'
import { TeamMemberTransformer } from '../transformers/team-member.js'
import type { TeamMemberDTO } from '../transformers/team-member.js'
import { actionBody } from '../api/action-body.js'
import { teamRowsByIds } from '../services/lib/team-snapshot.js'

export async function list(ctx: HttpContext & { auth_user?: { id: number; openid: string } }) {
  const { request, response, auth_user } = ctx
  const body = actionBody(request)
  const all = body.all === true || body.scope === 'all'
  //  统一接口参数（默认值=现状兼容）：include_owner 默认 true（管理页契约 owner+pending 照旧）；
  const includeOwner = body.include_owner !== false
  const onlyPrimary = body.only_primary === true

  /** 老板过滤 + 主店过滤（档位名 owner；成员行即租户绑定，主店恒等于本店 ⇒ 该过滤对租户内名册不裁任何人） */
  const filterMembers = (rows: TeamMemberDTO[]) =>
    rows.filter((m) => {
      if (!includeOwner && m.role === 'owner') return false
      if (onlyPrimary && m.user_id != null && m.primary_team_id != null && Number(m.primary_team_id) !== Number(m.team_id)) return false
      return true
    })

  if (all) {
    // 跨店聚合：白名单可见店（getVisibleTeamIds）+ 按店分组 + 逐店 member.manage 门控 invite_code
    const visible = await getVisibleTeamIds({ auth_user })
    const visibleIds = [...new Set(visible.map((v) => v.team_id).filter(Boolean))]
    if (!visibleIds.length) return response.status(200).json({ code: 0, msg: 'ok', data: { members: [], groups: [] } })

    const teams = await teamRowsByIds(visibleIds)
    const teamName: Record<number, string> = {}
    for (const s of teams) teamName[s.id] = s.name

    //  G-2：include_left=true 时包含已离职成员（默认行为不变）
    const includeLeft = body.include_left === true
    const members = await qMembers()
      .whereIn('team_id', visibleIds)
      .whereIn('status', includeLeft ? ['pending', 'active', 'left'] : ['pending', 'active'])
      .exec()

    // 逐店 member.manage 权限（invite_code 门控用）
    const permMap: Record<number, boolean> = {}
    for (const sid of visibleIds) {
      try {
        const access = await requireTeamAccess({ auth_user, state: {} }, sid)
        permMap[sid] = (access.perms || []).includes('member.manage')
      } catch {
        permMap[sid] = false
      }
    }

    const flat = filterMembers(await assembleMembers(members))
    const groups = visibleIds
      .filter((sid) => flat.some((m) => m.team_id === sid))
      .map((sid) => ({
        team_id: sid,
        team_name: teamName[sid] || '',
// 逐店 member.manage 门控透出——邀请弹层可选店过滤依据
        // （老板多店场景「＋ 邀请成员」需先选店；无管理权店不出现于可邀列表）。
        can_invite: permMap[sid] === true,
        members: flat.filter((m) => m.team_id === sid),
      }))
    return response.status(200).json({ code: 0, msg: 'ok', data: { members: flat, groups } })
  }

  const teamId = Number(body.team_id)
  if (!Number.isInteger(teamId) || teamId < 1) throw err.badRequest('无效店铺 ID')

  // 单店：requireTeamAccess（存在/active/在册）——本函数只取它的门禁，名册投影不再按权限点裁剪字段
  await requireTeamAccess({ auth_user, state: {} }, teamId)

  //  G-2：include_left=true 时包含已离职成员（admin 成员管理页「恢复在职」入口需要）；
  // 默认不传行为不变（小程序端不受影响）
  const includeLeft = body.include_left === true
  const members = await qMembers()
    .where('team_id', teamId)
    .whereIn('status', includeLeft ? ['pending', 'active', 'left'] : ['pending', 'active'])
    .exec()

  const result = filterMembers(await assembleMembers(members))
  return response.status(200).json({ code: 0, msg: 'ok', data: { members: result } })
}

/**
 * 成员组装（出网形状 = `transformers/team-member.ts` 的 TeamMemberDTO）：
 * joined_at||invited_at 升序 → Transformer 投影（E-6，对齐旧 member.js:361-427）。
 * 成员行自带展示面与业绩档，无需再关联 C 端注册行。
 */
async function assembleMembers(members: Members[]): Promise<TeamMemberDTO[]> {
  members.sort((a, b) => {
    const ta = a.joined_at || a.invited_at || ''
    const tb = b.joined_at || b.invited_at || ''
    return ta < tb ? -1 : ta > tb ? 1 : 0
  })

  return TeamMemberTransformer.collection(members.map((m) => ({ row: m })))
}






