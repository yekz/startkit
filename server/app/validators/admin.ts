// validators/admin.ts — 后台域入参 schema（P2-22 全量接入）
// 对齐 AdminController 手写校验：
//   devQuickLogin: user_id 整数≥1（'缺少有效的 user_id'）
// 宽容守卫留 Controller：loginQr/checkLoginQr（String() 强转）、
//   regionCreate（String() 强转）、regionUpdate/SetTeam/Grant（Number() || 0 falsy）、
//   paginate/errorLogList 过滤参数（typeof 宽松）。
import vine from '@vinejs/vine'

export const devQuickLoginSchema = vine.object({
  // 新腿：微信 openid（loginQr 下发的 dev_users 用它）。与 user_id 至少给一个，缺两个由 handler 返回 400。
  openid: vine.string().trim().minLength(1).maxLength(128).optional(),
  user_id: vine.number().withoutDecimals().range([1, 2147483647]).optional(),
  // 批 L-29 越键收敛：读点＝`controllers/admin-auth.ts:203`
  //   从原始 body 读 device_id（设备指纹，devQuickLogin 审计腿）。端上真送＝
  //   `admin-web/src/pages/LoginView.vue` 快捷登录。运行期语义＝「任意值」，取 any；
  //   本 schema 在运但取值仍走原始 body，零收紧。
  device_id: vine.any().optional(),
})

export const devQuickLoginMessages = {
  'openid.string': '缺少有效的 openid',
  'openid.minLength': '缺少有效的 openid',
  'openid.maxLength': '缺少有效的 openid',
  'user_id.number': '缺少有效的 user_id',
  'user_id.withoutDecimals': '缺少有效的 user_id',
  'user_id.range': '缺少有效的 user_id',
} as const

// ── P2-3 类型契约扩展──
//   logout/me: 无入参（从 token/session 解析）
export const adminNoArgSchema = vine.object({})
export const adminNoArgMessages = {} as const

// admin.logout（批 L-29 越键收敛 ）：读点＝`controllers/admin-auth.ts:236`
//   从原始 body 读 `token`（显式指定要注销的 token；缺省时由 session 解析兜底）。
//   端上真送＝`admin-web/src/teams/auth.ts` 退出登录。⚠️ 不与 admin.me 共用 adminNoArgSchema——
//   me 真无入参，污染共用表即给 me 的 `in` 凭空添一枚死键。handler 在 admin-auth.ts:436 做 validateSchema；
//   logout 与 me 用不同 schema 避免给 me 添死键。
export const adminLogoutSchema = vine.object({
  token: vine.any().optional(),
})
export const adminLogoutMessages = {} as const

// 阶段 2 多租户选择/切换：入参具名键绑定（契约生成器据此产出精确 in，避免落裸基底）。
// handler 内以 String()/toPositiveInt() 自行校验，schema 只作三端类型面绑定（同 admin.logout 先例）。
export const selectTenantSchema = vine.object({
  select_key: vine.string(),
  team_id: vine.number().withoutDecimals().range([1, 2147483647]),
})
export const selectTenantMessages = {} as const

export const switchTenantSchema = vine.object({
  token: vine.string(),
  team_id: vine.number().withoutDecimals().range([1, 2147483647]),
})
export const switchTenantMessages = {} as const

export const ADMIN_ACTIONS = {
  'admin.devQuickLogin': devQuickLoginSchema,
  'admin.logout': adminLogoutSchema,
  'admin.me': adminNoArgSchema,
  'admin.selectTenant': selectTenantSchema,
  'admin.switchTenant': switchTenantSchema,
} as const
