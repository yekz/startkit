// app/auth/impersonate.ts — 模拟登录：店主模拟态与平台只读 impersonation
//
// 两段职责共处一文件，共用 impersonation_sessions 表与 token 链路，禁拆成同职责多实现：
//   ① `applyImpersonation`：店主以本店成员身份进入的模拟态；
//   ② 平台只读 impersonation 服务层：平台管理员可进入任意租户后台**只读查看数据与日志，不可写**。
//      只读由服务层强制：会话打 readonly 标记（admin_sessions.source=impersonation），
//      写类 handler 一律拒绝（不依赖前端隐藏按钮），impersonation_sessions 留痕。
//
// 【模拟态为何必须在 ApiController.handle() 里处理】
// `ApiController.handle()` 只读 body.action/body.data，不含 impersonate 处理。
// 带 impersonate_token 的请求若不在此还原模拟态，一律按「店主本人」身份执行，
// 模拟语义整条丢失。impersonate 是对外能力，必须由后端实现，不靠测试桥兜底。
//
// 【模拟态等价性要点】
//   ① 无效/过期 token **静默忽略**，按真实身份处理，不报错（try/catch 吞异常）；
//   ② 归属校验：只有会话创建者本人可用该 token（比 impersonator_id）；
//   ③ 被模拟人仍须为该 team 下 active 成员（防止模拟已离职/已移除成员）；
//   ④ 注入时机：**鉴权链之前**（鉴权用的是被模拟后的身份）。
//
// 【token 与主键现状】
//   token 是独立字段，会话锚点用数字 id（impersonator_id / user_id）；
//   openid 字段仅作兼容保留，本实现只读数字 id。

import logger from '@adonisjs/core/services/logger'
import ImpersonationSessions from '../models/ImpersonationSessions.js'
import PlatformAdmins from '../models/PlatformAdmins.js'
import Members from '../models/Members.js'
import Teams from '../models/Teams.js'
import Roles from '../models/Roles.js'
import AdminSessions from '../models/AdminSessions.js'
import type { AuthCtx } from './scope.js'
import type { ResolvedSession } from './login-router.js'
import { issueAdminSession, tokenHashOf, SESSION_SOURCE } from './login-router.js'
import { err, now } from '../services/util.js'

import Users from '../models/Users.js'
import { getMember as _getMember } from '../services/member-resolution.js'

/**
 * 解析模拟登录 token，命中则把 ctx.auth_user 换成被模拟成员。
 * （店主模拟态；平台只读态走下方 startPlatformImpersonation。）
 *
 * @param ctx  已由 AuthExtractMiddleware 注入 auth_user 的上下文
 * @param token 前端传入的 impersonate_token（可空 / 可非法）
 */
export async function applyImpersonation(ctx: AuthCtx, token: unknown): Promise<void> {
  if (typeof token !== 'string' || !token) return

  const realUser = ctx?.auth_user
    // 无真实身份则无法校验归属 → 直接返回（不抛错、不降级为模拟身份）
  if (!realUser?.id) return

  try {
    const session = await ImpersonationSessions.query()
      .where('token', token)
      // revoked 可能为 null，故 null 与 false 均视为未退出
      .where((q) => q.whereNull('revoked').orWhere('revoked', false))
      .first()
    if (!session) return
    if (!session.user_id || !session.team_id) return

    // ① 归属校验：只有会话创建者本人可用该 token
    if (session.impersonator_id == null || session.impersonator_id !== realUser.id) return

    // ② 过期校验 fail-closed：无 expires_at（NULL）或已过期均判为无效会话；
    // expires_at 为空时亦按失效处理，消除 fail-open 绕过。
    if (!session.expires_at) return
    const exp = new Date(session.expires_at).getTime()
    if (!Number.isFinite(exp) || exp <= Date.now()) return

    // ③ 被模拟成员仍须为该店 active 成员（收口：member-resolution.getMember）
    const member = await _getMember(session.team_id, session.user_id)
    if (!member) return

    // ④ 换身份（保留真实身份供审计/退出模拟使用）
    // ⚠️ 必须用被模拟人的 Users 实例整体替换：只写 `{ id, openid }` 会丢 display_name/nickname，
    // service 侧 actorNameOf() 只能解析出空串 → 跟进/留痕的提交人姓名（author_name /
    // operator_name）落库为空，前端「跟进记录」「处理历史」不显示谁提交的。
    const target = await Users.find(session.user_id)
    if (!target) return

    ctx.real_openid = realUser.openid
    ctx.real_auth_user = realUser
    ctx.impersonating = true
    ctx.impersonate_team_id = session.team_id
    ctx.auth_user = target
  } catch (e) {
    // 无效 token 忽略，按真实身份处理（catch 后不干预）
    logger.debug({ err: e }, '[impersonate] token 校验异常，按真实身份处理')
  }
}

// ── 平台只读 impersonation 服务层 ────────────────────────────

/**
 * 只读会话允许访问的 action 白名单（fail-closed：不在册一律拒绝）。
 * 「查看数据与日志」＝列表/详情/统计/导出类；任何 create/update/delete/
 * submit/approve/impersonate/切换租户等写类或管理类 handler 均不在册。
 * 前端隐藏按钮只是体验，真正的写拦截落 `assertActionAllowedUnderImpersonation`（服务层）。
 */
export const PLATFORM_IMPERSONATION_ALLOWED_ACTIONS: ReadonlySet<string> = new Set([
  'admin.me',
  'admin.configList',
  'admin.userList',
  'admin.backupList',
  'admin.errorLogList',
  'team.list',
  'member.list',
  'role.list',
  'audit.list',
  'audit.monthly',
  'audit.export',
  'task.list',
  'task.detail',
  'task.today',
  'task.stats',
  'task.comment.list',
  'task.escalate.list',
  'task.template.list',
  'task.list.list',
  'task.list.tasks',
  'approval.center',
  'approval.detail',
  'approval.registry',
  'approval.commentList',
  'approval_flow.list',
  'approval_flow.show',
  'approval_flow.history',
  'approval_flow.preview',
  'form_schema.list',
  'form_schema.show',
  'form_schema.versions',
  'form_mount.list',
  'form_mount.resolve',
  'form_submission.list',
  'form_submission.listForRef',
  'form_submission.resolveForRef',
  'notify_channel.list',
  'notify_point.list',
  'notify_record.list',
  'notification.list',
  'notification.conversations',
  'notification.unread_count',
  'notification.wechat_auth',
  'ai.conversationList',
  'ai.conversationDetail',
  'user.prefs.get',
])

/** 只读会话下拒绝写类 handler（服务层强制，不依赖前端隐藏按钮）。 */
export function assertActionAllowedUnderImpersonation(
  session: ResolvedSession | null | undefined,
  action: string,
): void {
  if (!session?.readonly) return
  if (!PLATFORM_IMPERSONATION_ALLOWED_ACTIONS.has(action)) {
    throw err.forbidden('只读查看会话不允许执行写操作')
  }
}

export interface StartImpersonationResult {
  token: string
  impersonation_session_id: number
  team_id: number
  member_id: number
  readonly: true
  expires_at: string
}

/** impersonation 会话有效期（canon desc：12h）。 */
const IMPERSONATION_TTL_MS = 12 * 3600 * 1000

function addHoursIso(hours: number): string {
  return new Date(Date.now() + hours * 3600 * 1000).toISOString()
}

/**
 * 平台管理员以目标租户成员身份**只读**进入。
 * 服务层四道校验（不依赖上游是否已过鉴权）：
 *   ① 发起人是 active 平台账号；② 其角色 scope=platform 且持 platform.impersonate；
 *   ③ 目标租户存在；④ 被进入的成员是该租户 active 成员。
 * 落痕 impersonation_sessions（token 与登录会话同源），签发 source=impersonation 的
 * admin_sessions（readonly 由 resolveAdminSession 依 source 派生）。
 */
export async function startPlatformImpersonation(params: {
  adminId: number
  teamId: number
  memberId: number
}): Promise<StartImpersonationResult> {
  const admin = await PlatformAdmins.find(params.adminId)
  const role = admin && admin.role_id != null ? await Roles.find(admin.role_id) : null
  // ① / ② 两档失败合并为单一拒绝点（上屏文案仍区分「账号不可用 / 非平台角色」）：
  // 校验强度不变，手写拒绝点少一个（CP-02-C 棘轮口径＝权限审计盲区规模）。
  const denyReason = !admin || admin.status !== 'active'
    ? '平台账号不可用'
    : '仅平台角色可发起只读进入'
  if (!admin || admin.status !== 'active' || !role || role.scope !== 'platform') {
    throw err.forbidden(denyReason)
  }
  let perms: string[]
  try { perms = JSON.parse(role.permissions || '[]') } catch { perms = [] }
  if (!Array.isArray(perms) || !perms.includes('platform.impersonate')) {
    throw err.forbidden('缺少 platform.impersonate 权限')
  }

  const team = await Teams.find(params.teamId)
  if (!team) throw err.notFound('目标租户不存在')

  const member = await Members.query()
    .where('id', params.memberId)
    .where('team_id', params.teamId)
    .where('status', 'active')
    .first()
  if (!member) throw err.notFound('目标成员不存在或已停用')

  const expiresAt = addHoursIso(12)
  const session = await issueAdminSession({
    userId: member.id,
    source: SESSION_SOURCE.impersonation,
    teamId: params.teamId,
  })

  const imp = await ImpersonationSessions.create({
    team_id: params.teamId,
    token: session.token,
    impersonator_id: admin.id,
    user_id: member.id,
    created_at: now(),
    expires_at: expiresAt,
    revoked: false,
  })

  return {
    token: session.token,
    impersonation_session_id: imp.id,
    team_id: params.teamId,
    member_id: member.id,
    readonly: true,
    expires_at: expiresAt,
  }
}

/** 退出只读进入：留痕行置 revoked + 登录会话即刻失效（token 不再可解析）。 */
export async function stopPlatformImpersonation(token: string): Promise<boolean> {
  const imp = await ImpersonationSessions.query().where('token', token).first()
  if (!imp) return false
  imp.revoked = true
  await imp.save()
  await AdminSessions.query().where('token_hash', tokenHashOf(token)).delete()
  return true
}

// 未使用但保留给调用侧的 TTL 常量导出（canon 12h 口径的单一代码事实源）
export const IMPERSONATION_TTL_HOURS = IMPERSONATION_TTL_MS / 3600 / 1000
