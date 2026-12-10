// auth_extract_middleware.ts — 可选 token 提取（按会话 source 分派身份）
// 从 Authorization: Bearer <token> 解析 → 会话 → 对应身份表 → ctx.auth_user
// 无 token / token 无效 → ctx.auth_user = null，不阻断
//
// 会话来源决定查哪张账号表——
//   · platform       → platform_admins（平台账号，不隶属任何租户）
//   · tenant         → members（选中租户的成员行，会话绑定单租户）
//   · impersonation  → members（目标租户成员）+ readonly 标记
//   · c_*            → users（C 端独立 token，不落 admin_sessions）
//   · normal/invite  → users（兼容既有小程序登录腿）
// 解析出的会话挂 ctx.admin_session，供平台域鉴权与只读 impersonation 门禁读取。
import type { HttpContext } from '@adonisjs/core/http'
import type { NextFn } from '@adonisjs/core/types/http'
import type { CtxAuthUser } from '../api/ctx-auth.js'
import type { ResolvedSession } from '../auth/login-router.js'
import { resolveAdminSession, resolveCEndToken } from '../auth/login-router.js'
import PlatformAdmins from '../models/PlatformAdmins.js'
import Members from '../models/Members.js'
import Users from '../models/Users.js'
import { personMemberRowsByOpenid } from '../services/lib/member-identity.js'

// ctx 上 auth 槽的写入形状（读侧单源出口见 api/ctx-auth.ts；全仓写入点只有本文件）。
// 纯类型层断言，编译后与 `ctx.auth_user = …` 逐字等价。
type AuthSlot = {
  auth_user: CtxAuthUser | null
  admin_session?: ResolvedSession | null
}

/**
 * 单一身份域归一（middleware 一处归一）。
 *
 * 病根：`ctx.auth_user.id` 在全仓被当作 **`members.id`** 使用——业务表人员列
 *   （`created_by`／`approver_id`／`assignee_id`／`creator_id`）、owner 判据
 *   （`assertAnyTeamOwner(ctx.auth_user?.id)`）、rbac 取角色行，无一例外。
 *   而 legacy 腿（`auth.login`，source=normal/invite）注入的是 **Users 行**，其 `.id` 是
 *   `users.id`——与 `members.id` 取值域重叠但不同源 ⇒ 取不到席位、或撞上别人的席位。
 *
 * 解法：该微信在某租户**有 active 席位**时，一律以席位行充当 `auth_user`（`Members` 是
 *   `CtxAuthUser` 的结构超集，`nickname`／`display_name`／`avatar_url`／`phone`／`theme`
 *   同名列俱在，读侧零破损）；无席位（纯 C 端用户）保持 Users 行不变。
 *
 * 选行口径：会话带 `teamId` 取那一行；不带（legacy 腿恒 null）取 id 升序首个 active 行——
 *   与登录响应 `primaryTeamIdOf(memberRows)` 的「首个」同口径，一人多店时确定性一致。
 *
 * 不动 `admin_sessions.user_id`：会话行仍记 users.id（多态列，已 `no_db_fk`），
 *   归一只是**读侧**把身份解析到席位行，不改写侧。
 */
async function seatOfOpenid(
  openid: string | null | undefined,
  teamId: number | null,
): Promise<Members | null> {
  const rows = await personMemberRowsByOpenid(openid)
  const active = rows.filter((r) => r.status === 'active')
  if (!active.length) return null
  if (teamId != null) return active.find((r) => Number(r.team_id) === Number(teamId)) ?? null
  return active[0] ?? null
}

/** 按会话身份类型回查对应账号表，注入完整模型实例（controller 读 nickname/display_name 等不受损）。
 *  Users 腿先过 `seatOfOpenid` 归一（见上）；`c_` token 腿不经本函数，保持 Users 行。 */
async function identityOf(session: ResolvedSession): Promise<CtxAuthUser | null> {
  if (session.identityKind === 'platform_admin') {
    const admin = await PlatformAdmins.find(session.userId)
    return admin ? (admin as unknown as CtxAuthUser) : null
  }
  if (session.identityKind === 'member') {
    const member = await Members.find(session.userId)
    return member ? (member as unknown as CtxAuthUser) : null
  }
  const user = await Users.find(session.userId)
  if (!user) return null
  const seat = await seatOfOpenid(user.openid, session.teamId)
  return (seat ?? user) as unknown as CtxAuthUser
}

export default class AuthExtractMiddleware {
  async handle(ctx: HttpContext, next: NextFn) {
    const slot = ctx as unknown as AuthSlot
    slot.auth_user = null
    slot.admin_session = null

    const authHeader = ctx.request.header('authorization')
    if (authHeader && authHeader.startsWith('Bearer ')) {
      const token = authHeader.slice(7).trim()
      if (token) {
        if (token.startsWith('c_')) {
          // C 端独立 token：HMAC 自描述，不落 admin_sessions
          const cEnd = resolveCEndToken(token)
          if (cEnd) {
            const user = await Users.find(cEnd.userId)
            if (user && user.status === 'active') {
              slot.auth_user = user as unknown as CtxAuthUser
              slot.admin_session = {
                source: 'c', identityKind: 'c_user', userId: user.id, teamId: null,
                readonly: false, scope: 'c', adminSessionId: null,
              }
            }
          }
        } else {
          const session = await resolveAdminSession(token)
          if (session) {
            const identity = await identityOf(session)
            if (identity) {
              slot.auth_user = identity
              slot.admin_session = session
            }
          }
        }
      }
    }

    await next()
  }
}
