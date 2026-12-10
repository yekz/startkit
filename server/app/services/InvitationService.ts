// services/InvitationService.ts — 邀请链路业务层
//
// 分层：
//   权限（member.manage / 登录态）在 dispatch 层 `registry.ts::checkActionAuth`。
//   本层只做「租户归属 + 状态机 + 落库」。发放与接受必须同租户，故每枚读写都带 team_id 谓词。
//
// 状态机（canon.d/data.enums.yaml::invitation_status）：
//   pending --accept--> accepted
//   pending --revoke--> revoked
//   pending --过期-----> expired（惰性翻转；cleanup_pending_invites.task.ts 兜底）
//
// 码：6 位数字，crypto 随机源；冲突重试 CODE_RETRY_MAX 次。
// 有效期：INVITE_TTL_DAYS 天。
import crypto from 'node:crypto'
import db from '@adonisjs/lucid/services/db'
import logger from '@adonisjs/core/services/logger'
import Invitations from '../models/Invitations.js'
import Members from '../models/Members.js'
import Teams from '../models/Teams.js'
import { err, east8ToMs, now } from './util.js'
import { roleIdOfTenantRole, tenantRoleKeyOf } from './lib/member-identity.js'
import type { TenantRoleKey } from './lib/member-identity.js'

/** 邀请有效期（天）。旧成员级邀请码 TTL 是 10 分钟（cleanup_pending_invites 仍管 pending 成员行），
 *  入伙码面向「当面交予本人」，7 天为产品口径（与 seeder 的 NOW()+7 DAY 一致）。 */
export const INVITE_TTL_DAYS = 7

/** 码冲突重试上限 */
export const CODE_RETRY_MAX = 8

/** MySQL DATETIME 比较用的东八区墙钟串（where 子句不走 Lucid prepare，禁传 ISO） */
function sqlNow(): string {
  return now().slice(0, 19).replace('T', ' ')
}

/** 生成 6 位数字码（首位非 0 便于口头传达） */
export function genInviteCode(): string {
  return String(crypto.randomInt(100000, 1000000))
}

/** 失效判据：无 expires_at 视为长期有效（历史行），否则按墙钟比较 */
export function isExpired(row: { expires_at?: string | null }, atMs = Date.now()): boolean {
  const ms = east8ToMs(row.expires_at ?? null)
  return ms != null && ms <= atMs
}

/** 发放人显示名批量解析（members.id → 名）。空集返回空 Map。 */
export async function inviterNamesOf(rows: Invitations[]): Promise<Map<number, string>> {
  const ids = [...new Set(rows.map(r => Number(r.invited_by)).filter(n => Number.isFinite(n) && n > 0))]
  const out = new Map<number, string>()
  if (ids.length === 0) return out
  const members = await Members.query().whereIn('id', ids).limit(ids.length)
  for (const m of members) {
    out.set(Number(m.id), m.display_name || m.nickname || `成员${m.id}`)
  }
  return out
}

export type CreateInvitationInput = {
  teamId: number
  role: TenantRoleKey
  nicknameHint?: string | null
  /** 发放人成员行 id（members.id）；调用方已由 requireTeamAccess 解析 */
  inviterMemberId: number | null
}

/**
 * 创建邀请。同店 + 同角色已有未过期 pending 行时复用（不重复出码）。
 * 复用行的 nickname_hint 以本次入参为准（空则不覆盖）。
 */
export async function createInvitation(input: CreateInvitationInput): Promise<{ row: Invitations; reused: boolean }> {
  const roleId = roleIdOfTenantRole(input.role)
  const hint = input.nicknameHint?.trim() || null // 微信昵称提示：邀请备注，非成员展示名

  const existing = await Invitations.query()
    .where('team_id', input.teamId)
    .where('role_id', roleId)
    .where('status', 'pending')
    .where(q => q.whereNull('expires_at').orWhere('expires_at', '>', sqlNow()))
    .orderBy('id', 'desc')
    .first()
  if (existing) {
    if (hint && hint !== existing.nickname_hint) { // 微信昵称提示：邀请备注，非成员展示名
      existing.nickname_hint = hint // 微信昵称提示：邀请备注，非成员展示名
      await existing.save()
    }
    return { row: existing, reused: true }
  }

  const expiresAt = new Date(Date.now() + INVITE_TTL_DAYS * 24 * 60 * 60 * 1000).toISOString()

  for (let attempt = 0; attempt < CODE_RETRY_MAX; attempt++) {
    const code = genInviteCode()
    const taken = await Invitations.query().where('code', code).first()
    if (taken) continue
    const row = await Invitations.create({
      team_id: input.teamId,
      code,
      role_id: roleId,
      nickname_hint: hint,
      status: 'pending',
      invited_by: input.inviterMemberId,
      expires_at: expiresAt,
      accepted_member_id: null,
      accepted_at: null,
      created_at: now(),
    })
    return { row, reused: false }
  }
  throw err.server('邀请码生成失败，请重试')
}

/** 惰性过期：把本店到期 pending 行翻成 expired，回翻转行数 */
export async function expireTeamInvitations(teamId: number): Promise<number> {
  const res = await Invitations.query()
    .where('team_id', teamId)
    .where('status', 'pending')
    .whereNotNull('expires_at')
    .where('expires_at', '<=', sqlNow())
    .update({ status: 'expired' })
  return Number(res ?? 0)
}

/** 列表单屏上限。超限必须显式告警（DP-04-B：禁裸字面量、禁静默截断）。 */
const LIST_CAP = 100

/** 列表：先惰性过期，再按状态读，created_at 降序，单屏上限 LIST_CAP */
export async function listInvitations(teamId: number, status: string): Promise<Invitations[]> {
  await expireTeamInvitations(teamId)
  const rows = await Invitations.query()
    .where('team_id', teamId)
    .where('status', status)
    .orderBy('created_at', 'desc')
    .orderBy('id', 'desc')
    .limit(LIST_CAP)
  if (rows.length >= LIST_CAP) {
    logger.warn({ team_id: teamId, status, cap: LIST_CAP }, 'invitation.list 命中单屏上限，结果已截断')
  }
  return rows
}

/** 撤销：只允许 pending。行不存在 404，非 pending 400。 */
export async function revokeInvitation(teamId: number, invitationId: number): Promise<Invitations> {
  const row = await Invitations.query().where('id', invitationId).where('team_id', teamId).first()
  if (!row) throw err.notFound('邀请不存在')
  if (row.status !== 'pending') throw err.badRequest('该邀请不可撤销')
  if (isExpired(row)) {
    row.status = 'expired'
    await row.save()
    throw err.badRequest('该邀请已过期')
  }
  row.status = 'revoked'
  await row.save()
  return row
}

export type AcceptResult = {
  teamId: number
  memberId: number
  role: string
  alreadyMember: boolean
}

/**
 * 接受邀请（持码人视角；actee 不是本店成员，权限闸在 handler 的 row 定域）。
  * 按判定顺序执行；第 7–10 步在同一事务内。
 */
export async function acceptInvitation(user: { id: number; openid: string }, rawCode: string): Promise<AcceptResult> {
  const code = String(rawCode ?? '').trim()
  if (!/^\d{6}$/.test(code)) throw err.badRequest('邀请码格式不正确')

  const invitation = await Invitations.query().where('code', code).first()
  if (!invitation) throw err.notFound('邀请码不存在')

  if (invitation.status === 'accepted') throw err.badRequest('邀请码已被使用')
  if (invitation.status === 'revoked') throw err.badRequest('邀请码已撤销')
  if (invitation.status === 'expired' || isExpired(invitation)) {
    if (invitation.status === 'pending') {
      invitation.status = 'expired'
      await invitation.save()
    }
    throw err.badRequest('邀请码已过期')
  }
  if (invitation.status !== 'pending') throw err.badRequest('邀请码不可用')

  const teamId = Number(invitation.team_id)
  const team = await Teams.query().where('id', teamId).first()
  if (!team) throw err.badRequest('店铺不可用')
  if (team.status !== 'active') throw err.badRequest('店铺不可用')

  const roleKey = tenantRoleKeyOf(invitation.role_id)
  if (!roleKey || roleKey === 'owner') throw err.badRequest('邀请角色无效')

  return db.transaction(async (trx) => {
    const locked = await Invitations.query({ client: trx })
      .where('id', invitation.id)
      .where('team_id', teamId)
      .forUpdate()
      .first()
    if (!locked) throw err.notFound('邀请码不存在')
    if (locked.status !== 'pending') throw err.badRequest('邀请码不可用')

    const existing = await Members.query({ client: trx })
      .where('team_id', teamId)
      .where('openid', user.openid)
      .forUpdate()
      .first()

    // 已是本店在职/待加入成员：不消耗码，直接回身份
    if (existing && (existing.status === 'active' || existing.status === 'pending')) {
      return { teamId, memberId: Number(existing.id), role: tenantRoleKeyOf(existing.role_id) ?? roleKey, alreadyMember: true }
    }

    const stamp = now()
    let memberId: number
    if (existing) {
      // 历史离职/移出行：复用（uk_members_openid_team 一店一人一行，不能新建）
      existing.status = 'active'
      existing.role_id = invitation.role_id
      existing.joined_at = stamp
      existing.left_at = null
      existing.removed_at = null
      existing.updated_at = stamp
      await existing.save()
      memberId = Number(existing.id)
    } else {
      const created = await Members.create({
        team_id: teamId,
        openid: user.openid,
        role_id: invitation.role_id,
        status: 'active',
        nickname: null,
        display_name: null,
        avatar_url: null,
        phone: null,
        perf_review_enabled: true,
        invited_by: invitation.invited_by,
        invited_at: invitation.created_at,
        joined_at: stamp,
        created_at: stamp,
        updated_at: stamp,
      }, { client: trx })
      memberId = Number(created.id)
    }

    locked.status = 'accepted'
    locked.accepted_member_id = memberId
    locked.accepted_at = stamp
    await locked.save()

    return { teamId, memberId, role: roleKey, alreadyMember: false }
  })
}
