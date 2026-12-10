// transformers/admin-session-user.ts — Users 行 → 后台会话「当前用户」出网视图
//
// 【取数】
//   `server/app/controllers/admin-auth.ts:86-94`（issueSession，供 checkLoginQr:181 / devQuickLogin:205）
//   `server/app/controllers/admin-auth.ts:218-226`（me）
//   两处同形手拼：
//     查到用户 → `{ openid: user.id, nickname, display_name: …||'', avatar_url, phone: …||'' }`
//     查不到   → `{ openid: userId }`   ← **只含 openid 一键**（issueSession 的兜底分支）
//   两条硬事实，契约必须照抄、不可写成「理想五键结构」：
//     ① 键名 `openid` 承载的是 `users.id`（**number**），不是微信 openid 串——
//        前端 `api/types.ts:37 UserInfo.openid: string` 与实际 wire 漂移，
//        且该漂移已被前端注释点名（`pages/ApprovalView.vue:1057`「admin.me 的 user.openid 实为 users.id」）；
//     ② 兜底分支只出 `openid` ⇒ 其余四键在类型上必须可选（写成必填即契约撒谎）。
//   `admin.me` 另有一处差异：用户行缺失时 `user: null`（:226），而 checkLoginQr/devQuickLogin
//   走 issueSession，同情形下仍出 `{ openid }` 对象——两 action 的 `user` 位不可共用一个必填形态。
//
// 【白名单 = 当前出网全集（5 键）；前端零改动，删列会破坏页面】
// 【当前白名单保留的列与剔除判据】
//   grep 口径：`grep -rn "<键名>" admin-web/src miniprogram` + 会话对象访问级 `auth.user?.键名` 复核
//   · `phone` —— 员工手机号（PII）。会话面上的消费方**零**：admin-web 全仓读 `auth.user` 的只有
//     `layouts/AdminLayout.vue:415`(display_name/nickname)、`:201`(openid)、
//     `pages/ApprovalView.vue:1029,1058,1184`(openid)；`\.phone` 的 2 处命中分属
//     `SettingsView.vue:544`（admin.userList 行）与 `RegionDashboardView.vue:1088`（成员行），非本投影。
//   · `avatar_url` —— 云存储对象路径。会话面同样零消费（`\.avatar_url` 命中全在
//     `UserBadge.vue` / `SettingsView.vue` 的他域行上）；顶栏头像走的是别的取数面。
//   保留列证据：`openid`/`display_name`/`nickname` 三条均有上表实名消费方。
//
// 约束（base.ts 三条硬约束）：纯函数、零 DB 查询、零 HttpContext；字段逐个显式声明，禁 `...rest`。
import { BaseTransformer } from './base.js'

/**
 * 读取面：controller 手拼前的 Users 行取值（`openid` 位即 users.id）。
 * 四展示键声明为可选，正是为了能用 plain object 复现「查无用户 → 只给 openid」那条兜底形态。
 */
export type AdminSessionUserRow = {
  /** 真实承载 users.id */
  openid: number
  nickname?: string | null
  display_name?: string | null
  avatar_url?: string | null
  phone?: string | null
}

/** 后台会话的当前用户出网视图（键名集合：查到 = 5 键，查不到 = 仅 openid） */
export interface AdminSessionUserDTO {
  /** ⚠️ 实为 users.id（number），非微信 openid 串——照抄 wire，禁在契约层「改名/改类型」 */
  openid: number
  nickname?: string
  display_name?: string
  avatar_url?: string | null
  phone?: string
}

class _AdminSessionUserTransformer extends BaseTransformer<AdminSessionUserRow, AdminSessionUserDTO> {
  item(src: AdminSessionUserRow): AdminSessionUserDTO {
    const out: AdminSessionUserDTO = { openid: src.openid }
    // 兜底分支（用户行缺失）= 源上只有 openid：此时四键**恒缺席**，不得补 null/''，
    // 否则出网键集合比真实 wire 多四键，前端 `user.display_name || user.nickname` 的回退链会改判。
    if (src.display_name === undefined && src.nickname === undefined
      && src.avatar_url === undefined && src.phone === undefined) {
      return out
    }
    out.nickname = src.nickname ?? ''
    out.display_name = src.display_name ?? ''
    out.avatar_url = src.avatar_url ?? null
    out.phone = src.phone ?? ''
    return out
  }
}

export const AdminSessionUserTransformer = new _AdminSessionUserTransformer()
