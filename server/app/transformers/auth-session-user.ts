// transformers/auth-session-user.ts — 会话「当前用户」出网视图（auth.login／auth.inviteLogin／auth.me 三腿共用）
//
// 【出处（wire 核实 ，契约层 ③ 接线·auth 域收口）】
//   本文件＝`auth.login`／`auth.inviteLogin`／`auth.me` 三腿的 user 出网块单源（16 键同形，三腿共用）。
//   `server/app/controllers/AuthController.ts` 三处 leg 一律经 `AuthSessionUserTransformer.item()` 产出：
//   控制器只算派生位并拼 src，禁再逐枚手挑出网键。
//
// 【值语义（照真实 wire 声明，禁在契约层「改名／改类型」）】
//   · `user_id` 与 `openid` 是 `id`（= `users.id`）的兼容别名，前端统一读 `id`。出网恒为 **number**
//     （测试 fixture INTEGER 化后 OWNER=1，`assert.strictEqual(r.openid, w.owner)` 依赖该口径，写成 `'1'` 判不中）。
//     **真微信 openid 串（`users.openid` 列）不出网**：src 面上没有该列，由类型强制。
//   · `display_name` / `phone` = 空值兜底为空串（`|| ''`）；DB 里可为 null，出网恒为字符串，前端无 null 分支。
//   · `avatar_url` 照模型出 `string | null`（未设头像即 null）。
//   · `last_login_at`：登录两腿＝本次签 token 的时刻（字符串），`me`＝`users.last_login_at` 列原值（可空）。
//     三腿共用一枚形态 ⇒ 该键必须声明可空，写成必填即契约撒谎。
//   · `theme`：调用方按「用户列空则取系统默认」算好后注入，本层不查配置（base.ts 约束①）。
//   · `profile_complete`：与同一响应的顶层 `data.profile_complete` 同源（前端登录缓存写 `res.user` 后消费该键）。
//   · `can_admin_console`＝后台入口标志（判权单源＝`auth/admin-console.ts` 与
//     `auth/visible-teams.ts`，禁端上按角色猜）。
//     权限点同批下线，本视图 15 键降 14 键。
//   · 上述派生位（非模型列）一律由调用方算好经 src 注入，本层零查询。
//
// 【键序】声明顺序＝三条腿的出网键序，JSON 键序是端上快照断言的一部分，禁重排。
//
// 约束（base.ts 三条硬约束）：纯函数、零 DB 查询、零 HttpContext；字段逐个显式声明，禁 `...rest`。
import { BaseTransformer } from './base.js'

/**
 * 读取面：`Users` 模型行参与出网的那八列（`openid` 列不在其上＝真微信 openid 不出网的类型保证）。
 * `display_name` / `phone` 声明为可空以覆盖 DB 实况，兜底语义在本层 `item()` 里做一次。
 */
export type AuthSessionUserRow = {
  id: number
  nickname: string
  display_name: string | null
  avatar_url: string | null
  phone: string | null
  status: string
  primary_team_id: number | null
  created_at: string
}

/** 派生面：登录态与权限入口标志，由调用方（控制器腿）算好注入，本层零查询。 */
export type AuthSessionUserDerived = {
  profile_complete: boolean
  theme: string
  last_login_at: string | null
  can_admin_console: boolean
}

/** `item()` 的入参形态：模型行 ∪ 派生位（控制器把两者拼成一份传进来）。 */
export type AuthSessionUserSrc = AuthSessionUserRow & AuthSessionUserDerived

/** 会话出网的用户视图（14 键；三腿同形） */
export interface AuthSessionUserDTO {
  id: number
  /** = `id` 的别名 */
  user_id: number
  /** = `id` 的别名（number，非微信 openid 串） */
  openid: number
  nickname: string
  display_name: string
  avatar_url: string | null
  phone: string
  status: string
  profile_complete: boolean
  primary_team_id: number | null
  theme: string
  created_at: string
  last_login_at: string | null
  can_admin_console: boolean
}

class _AuthSessionUserTransformer extends BaseTransformer<AuthSessionUserSrc, AuthSessionUserDTO> {
  item(src: AuthSessionUserSrc): AuthSessionUserDTO {
    return {
      id: src.id,
      user_id: src.id,
      openid: src.id,
      nickname: src.nickname,
      display_name: src.display_name || '',
      avatar_url: src.avatar_url,
      phone: src.phone || '',
      status: src.status,
      profile_complete: src.profile_complete,
      primary_team_id: src.primary_team_id,
      theme: src.theme,
      created_at: src.created_at,
      last_login_at: src.last_login_at,
      can_admin_console: src.can_admin_console,
    }
  }
}

export const AuthSessionUserTransformer = new _AuthSessionUserTransformer()
