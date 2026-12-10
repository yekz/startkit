// InvitationsController.ts — 邀请链路四枚 action
//
// action            auth / perms                         handler 内闸门
// invitation.create ['user','perm'] member.manage         requireTeamAccess（店围栏 + 发放人行）
// invitation.list   ['user','perm'] member.manage         requireTeamAccess
// invitation.revoke ['user','perm'] member.manage         requireTeamAccess + 行 team_id 谓词
// invitation.accept ['user'] gated row                    requireUser + 码归属/租户/状态机（服务层）
//
// dispatch 层已有权限步（registry.ts::checkActionAuth），本层再调 requireTeamAccess 是取
// 发放人成员行（members.id）并复核店围栏，不做第二套权限判定。
import type { HttpContext } from '@adonisjs/core/http'
import { actionBody } from '../api/action-body.js'
import { audit } from '../services/audit.js'
import { auditSnapshot } from '../services/lib/audit-snapshot.js'
import { err } from '../services/util.js'
import { requireTeamAccess } from '../auth/team-access.js'
import { requireUser } from '../auth/extract.js'
import { validateSchema } from '../validators/validate.js'
import {
  createInvitationSchema, createInvitationMessages,
  listInvitationsSchema, listInvitationsMessages,
  revokeInvitationSchema, revokeInvitationMessages,
  acceptInvitationSchema, acceptInvitationMessages,
} from '../validators/invitations.js'
import {
  createInvitation,
  listInvitations,
  revokeInvitation,
  acceptInvitation,
  inviterNamesOf,
} from '../services/InvitationService.js'
import { InvitationTransformer } from '../transformers/invitation.js'
import { Invitations } from '../services/lib/model-access.js'

type AuthedCtx = HttpContext & { auth_user: { id: number; openid?: string } }

export async function create(ctx: AuthedCtx) {
  const { request, response, auth_user } = ctx
  const data = await validateSchema(createInvitationSchema, actionBody(request), createInvitationMessages)
  const teamId = Number(data.team_id)
  const access = await requireTeamAccess(ctx as never, teamId)

  const { row, reused } = await createInvitation({
    teamId,
    role: data.role,
    nicknameHint: data.nickname_hint ?? null, // 微信昵称提示：邀请备注，非成员展示名
    inviterMemberId: access.member ? Number(access.member.id) : null,
  })
  const inviterNames = await inviterNamesOf([row])
  await audit({ user_id: auth_user.id }, 'invitation.create', 'invitations', row.id, null, auditSnapshot(row))

  return response.status(200).json({
    code: 0,
    msg: 'ok',
    data: { invitation: InvitationTransformer.item({ row }, { inviterNames }), reused },
  })
}

export async function list(ctx: AuthedCtx) {
  const { request, response } = ctx
  const data = await validateSchema(listInvitationsSchema, actionBody(request), listInvitationsMessages)
  const teamId = Number(data.team_id)
  await requireTeamAccess(ctx as never, teamId)

  const status = data.status ?? 'pending'
  const rows = await listInvitations(teamId, status)
  const inviterNames = await inviterNamesOf(rows)
  return response.status(200).json({
    code: 0,
    msg: 'ok',
    data: { invitations: InvitationTransformer.collection(rows.map(row => ({ row })), { inviterNames }) },
  })
}

export async function revoke(ctx: AuthedCtx) {
  const { request, response, auth_user } = ctx
  const data = await validateSchema(revokeInvitationSchema, actionBody(request), revokeInvitationMessages)
  const teamId = Number(data.team_id)
  await requireTeamAccess(ctx as never, teamId)

  const invitationId = Number(data.invitation_id)
  const before = await Invitations.find(invitationId)
  const row = await revokeInvitation(teamId, invitationId)
  const inviterNames = await inviterNamesOf([row])
  await audit({ user_id: auth_user.id }, 'invitation.revoke', 'invitations', row.id,
    auditSnapshot(before), auditSnapshot(row))

  return response.status(200).json({
    code: 0,
    msg: 'ok',
    data: { id: row.id, status: row.status, invitation: InvitationTransformer.item({ row }, { inviterNames }) },
  })
}

export async function accept(ctx: AuthedCtx) {
  const { request, response, auth_user } = ctx
  const data = await validateSchema(acceptInvitationSchema, actionBody(request), acceptInvitationMessages)
  const user = await requireUser(ctx as never)
  const openid = String(user.openid ?? '')
  if (!openid) throw err.badRequest('缺少微信身份，请重新登录')

  const result = await acceptInvitation({ id: Number(user.id), openid }, data.code)
  await audit({ user_id: auth_user.id }, 'invitation.accept', 'invitations', result.memberId, null, {
    team_id: result.teamId,
    member_id: result.memberId,
    role: result.role,
    already_member: result.alreadyMember,
  })

  return response.status(200).json({
    code: 0,
    msg: 'ok',
    data: {
      team_id: result.teamId,
      member_id: result.memberId,
      role: result.role,
      already_member: result.alreadyMember,
    },
  })
}
