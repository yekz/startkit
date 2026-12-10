// validators/auth.ts — 认证域入参 schema（P2-22 全量接入）
// 对齐 AuthController 手写校验：
//   login: code 必填（'缺少登录 code'）—— typeof 严格 string + trim + 非空
// 宽容守卫留 Controller：nickname/avatar_url/phone（typeof 检查 + 长度截断）、
//   setTheme 动态消息（'未知主题: ' + theme 拼接值）、confirmLoginQr String() 强转。
import vine from '@vinejs/vine'

export const loginSchema = vine.object({
  code: vine.string().trim().minLength(1),
  // 批 L-29 越键收敛：读点＝`AuthController.ts:103`
  //   从原始 body 读 avatar_url（首登带头像，typeof string 才 trim+截断落库）。
  //   端上真送＝`miniprogram/utils/avatar-upload.ts`。运行期语义＝「任意值、由 controller
  //   归一」，取 any；本 schema 在运（:96 validateSchema）但取值仍走原始 body，零收紧。
  avatar_url: vine.any().optional(),
  // 批 L-40 A 档落籍：读点＝`AuthController::login` 的 `typeof data.nickname === 'string'`（trim＋截 32，
  //   送昵称才覆写、空串保持原值）。发送面＝`server/tests/action_fail_closed.spec.ts` 与 `c2_purpose_rename_contract` 族腿。
  //   运行期语义＝「任意值、由 controller 归一」，取 any；本 schema 在运零收紧、零新 400。
  nickname: vine.any().optional(),
})

export const loginMessages = {
  'code.required': '缺少登录 code',
  'code.string': '缺少登录 code', // 非 string → 旧代码同口径视为缺失
  'code.minLength': '缺少登录 code',
} as const

// 阶段 2 第 2 片：C 端分包独立登录腿（auth.cLogin）。入参与 auth.login 同款（{code} + 可选资料），
// 但返回 c_ HMAC 独立 token、不写 admin_sessions；绑 schema 仅作三端类型面精确 in 绑定。
export const cLoginSchema = vine.object({
  code: vine.string().trim().minLength(1),
  avatar_url: vine.any().optional(),
  nickname: vine.any().optional(),
})
export const cLoginMessages = {
  'code.required': '缺少登录 code',
  'code.string': '缺少登录 code',
  'code.minLength': '缺少登录 code',
} as const

// ── P2-3 类型契约扩展──
//   me: 无入参（AuthController.me 从 token/session 解析）
export const meSchema = vine.object({})
export const meMessages = {} as const

export const AUTH_ACTIONS = {
  'auth.login': loginSchema,
  'auth.cLogin': cLoginSchema,
  'auth.me': meSchema,
} as const
