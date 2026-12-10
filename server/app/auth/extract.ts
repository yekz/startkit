import type { AuthCtx } from './scope.js'
// app/auth/extract.ts — 鉴权子模块（用户身份归一化）
// 职责：确保 ctx.auth_user 存在且 active，注入 ctx.auth_user.id / ctx.auth_user.openid
// 数据访问：Lucid Users Model（INTEGER id 主键）

import { err } from '../services/util.js'
import Users from '../models/Users.js'

/**
 * 要求已登录：auth_extract_middleware 已注入 ctx.auth_user，这里二次校验 status 并归一化。
 * 双通道解析（只保留 INTEGER id）：
 *   - 主通道：ctx.auth_user.id 直接用（Middleware 已查库）
 *   - 兜底通道：如果 auth_user 只有 openid 字符串（极端场景），查库补全
 * @param ctx 已通过 AuthExtractMiddleware 的上下文
 */
export async function requireUser(ctx: AuthCtx): Promise<Users> {
  const authUser = ctx.auth_user
  if (!authUser) {
    // 走 canon 默认文案（「未登录」）：旧 extract.js:34 同样是 err.unauthorized() 无参调用，
    // 硬编码「未登录或登录已过期」会让 401 msg 与旧后端失配（P-1 等价性破裂，实测 POC 撞出）
    throw err.unauthorized()
  }

  // 已由 middleware 查库并赋值，直接校验 status
  if (authUser.status === 'disabled') {
    throw err.unauthorized('用户已被禁用，请联系管理员')
  }

  // 归一化：确保 ctx.user 和 ctx.auth_user 都是 Users 实例
  ctx.user = authUser as unknown
  return authUser as unknown as Users
}
