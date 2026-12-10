// services/openid.ts — 微信 openid 形态判据（占位用户识别的单一事实源）
//
// 不变式（占位承载）：users.openid 为 NOT NULL + UNIQUE(uk_users_openid)——空串只占一个
// 唯一键位（第二行即 1062 整句回滚），NULL 被列约束直接 1048，「空值即占位」结构性不可用。
// 故占位只能以互不相同的假值族承载，现役两族：
//   · `o_fake_*` = 种子/邀请占位用户（database/seeders/01_BaselineSeeder.ts）
//   · `o_fk_*`   = 影子账号让位占位（UserController.bind FK 降级分支）
// 新增假值族须同步登记本文件 + 守卫 tests/test_placeholder_openid_carrier.py，守卫强制一致。
//
// 判据：标准微信 openid = `o` + 27 位 base64url 字符（共 28 位）；非标准形态一律视为占位用户。
// 实测（生产库 10 行）：真实登录凭据 5 行均为 28 位；假值 4 行 13 位、1 行 14 位。
//
// 消费方：TeamMembersController（has_wechat 出参）/ UserController（bindCode 放行、bind 反查 holder）
//         / wechat-auth（jscode2session 形态校验）。形态检测逻辑只许在本文件实现，消费方一律 import。

const WECHAT_OPENID_RE = /^o[A-Za-z0-9_-]{27}$/

/** 是否标准微信 openid（= 真实登录凭据）。 */
export function isRealOpenid(v: unknown): boolean {
  return typeof v === 'string' && WECHAT_OPENID_RE.test(v)
}

/** 是否占位用户（未绑真实微信，可生成绑定码）。非标准形态（含空串 / NULL / 假值）即占位。 */
export function isPlaceholderOpenid(v: unknown): boolean {
  return !isRealOpenid(v)
}

// ── dev 登录根因 ──────────────────────────────────────────
// `wx.login` 返回的是**一次性临时 code**（`0` 开头的长串），不是 openid。
// dev 降级路径 `code2session` 不得把 code 原样当 openid 返回：AuthController.login 会拿它
// upsert users ⇒ 每次 wx.login 的 code 都不同，每次登录新建一行空白号。
// 本判据把「一次性 code」与「可持久 openid」分开，防垃圾号入库。
const WECHAT_LOGIN_CODE_RE = /^0[0-9A-Za-z_-]{19,}$/

/** 是否微信 wx.login 的一次性临时 code（不可当作持久 openid 落库）。 */
export function isWechatTempLoginCode(v: unknown): boolean {
  return typeof v === 'string' && WECHAT_LOGIN_CODE_RE.test(v)
}

/**
 * dev 降级登录归一化的固定身份标识：所有一次性 wx.login code 收敛到同一枚，
 * 使 dev 登录复用同一行账号，不再随每次登录长出新垃圾号。
 * 不是真实微信 openid（isRealOpenid=false），故不会与真实登录凭据混淆。
 */
export const DEV_LOGIN_OPENID = 'devtest-openid'
