// services/wechat-auth.ts — 小程序 code2session 认证服务（E-17 专用）
// 职责：wx.login 的 code → openid（调微信 jscode2session）。
// 凭据来源（ConfigService，DB → env fallback）：
//   - 生产：DB 已配置或 env WECHAT_APPID/WECHAT_SECRET 注入 → 走真实 code2session
//   - 开发/测试：显式非生产环境（NODE_ENV=development|test）+ DB/env 均为占位或双空 → 降级
//   - 测试专用：WECHAT_MOCK=1（测试 bootstrap 强制注入）→ 强制降级
// 降级面限定为「显式非生产环境」：不得仅凭凭据形态判定，
// 否则生产漏配凭据时同样命中降级，等于无凭据即可伪造任意身份登录。
import logger from '@adonisjs/core/services/logger'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { err } from './util.js'
import { isRealOpenid } from './openid.js'
import { wechatAppId, wechatAppSecret } from './ConfigService.js'

// 幂等加载 server/.env（兼容既有 env 注入方式）
const require = createRequire(import.meta.url)
const __dirname = dirname(fileURLToPath(import.meta.url))
try {
  require('dotenv').config({ path: join(__dirname, '../../.env'), override: false })
} catch (e) { logger.debug({ err: e }, '[wechat-auth] dotenv 不可用（测试桥环境），按既有 env 继续') }

const DEV_SECRET_PLACEHOLDER = 'dev_secret'
const DEV_APPID_PLACEHOLDER = 'wx_dev_appid'

/**
 * 是否显式的非生产环境。
 * 口径与 admin.devQuickLogin 一致（AUD-P5-3）：NODE_ENV **缺失或漏配一律视为生产**（fail-closed）。
 * 用「=== 'development' || === 'test'」而非「!== 'production'」正是为此——
 * 后者在 NODE_ENV 未设置时会误判为开发环境，让降级路径在生产容器里生效。
 */
function isNonProdEnv(): boolean {
  const env = process.env.NODE_ENV
  return env === 'development' || env === 'test'
}

/**
 * 解析微信登录凭据（异步，ConfigService → env fallback）。
 * DB 值空时回退 env，env 也空则返回空串（由调用方决定是否 fail-loud）。
 */
export async function getWechatCreds(): Promise<{ appid: string; secret: string }> {
  const appid = await wechatAppId()
  const secret = await wechatAppSecret()
  return { appid, secret }
}

/**
 * 是否为降级模式（code 原样当 openid，不真调微信）。
 *
  * 降级 = 无凭据即可伪造任意身份，故必须严格限定在测试/开发面。
  * 条件 `(!appid && !secret)` 在生产同样成立——canon `wechat.app_id` /
 * `wechat.app_secret` 的默认值就是空串，一旦生产漏配 env/DB，任何人传「目标用户的 openid
 * 字符串或数字 id」即可登录成该用户（AuthController.login 的三重匹配兜底命中），构成账号接管。
  * 现行口径：WECHAT_MOCK=1（Japa/CI 显式注入）恒允许；占位凭据与「双空」仅限显式非生产环境。
 */
export function isDevCreds(secret: string, appid: string): boolean {
  if (process.env.WECHAT_MOCK === '1') return true
  if (!isNonProdEnv()) return false
  return secret === DEV_SECRET_PLACEHOLDER
    || appid === DEV_APPID_PLACEHOLDER
    || (!appid && !secret)
}

/**
 * code → openid。
 * - 降级路径（dev/test）：code.trim() 直接作为 openid（测试可控，不发微信请求）
 * - 生产路径：真实调 jscode2session；失败/无 openid/形态异常 → 401
 */
export async function code2session(code: string): Promise<string> {
  const trimmed = (code || '').trim()
  if (!trimmed) {
    throw err.badRequest('缺少微信登录 code')
  }

  // 先拿凭据（可能是 DB 的，可能是 env fallback 的）
  const { appid, secret } = await getWechatCreds()

  // Mock/降级判定前置：mock 模式无需真实凭据存在也可工作（Japa 子进程不带 .env）
  if (isDevCreds(secret, appid)) {
    return trimmed
  }

  // 走到这里 = 生产（或非生产但凭据齐全）→ 凭据缺失必须 fail-loud，不得静默降级
  if (!appid || !secret) {
    throw err.badRequest('服务端未配置微信登录（wechat.app_id / wechat.app_secret）')
  }

  // 真实 code2session
  const url =
    'https://api.weixin.qq.com/sns/jscode2session' +
    `?appid=${encodeURIComponent(appid)}&secret=${encodeURIComponent(secret)}` +
    `&js_code=${encodeURIComponent(trimmed)}&grant_type=authorization_code`
  let data: Record<string, unknown>
  try {
    const res = await fetch(url)
    data = (await res.json()) as Record<string, unknown>
  } catch (e) {
    // 真因（DNS/TLS/超时/上游非 JSON）只存在于 e，丢弃后线上只剩「微信登录服务不可用」
    // 一句对外文案，无从判是网络断了还是凭据被换。故在此落详情日志（对外文案仍固定）。
    // 禁把 url 入日志：jscode2session 的 query 带 appsecret 明文。
    // 可安全落 err —— fetch 失败的 message 为 'fetch failed'，其 cause 只含 hostname/syscall，
    // stack 是调用点，三者均不含 query string（守卫用例 ⑧ 钉住这一条）。
    logger.error({ err: e, appid }, '[wechat] code2session 请求失败（详情仅入日志，对外固定文案）')
    throw err.server('微信登录服务不可用')
  }
  const openid = typeof data.openid === 'string' ? data.openid : ''
  if (!openid) {
    const errmsg = typeof data.errmsg === 'string' ? data.errmsg : '未知错误'
    throw err.unauthorized('微信登录失败: ' + errmsg)
  }
  // 形态校验：标准微信 openid 恒为 `o` + 27 位 base64url。
  // 复用 services/openid.ts 的单一事实源（铁律 2.6，禁在此重写第二份正则）——
  // 该判据已在生产库实测（5 行真实登录凭据均 28 位）。
  // 非该形态即拒绝：挡住「上游返回异常值被当作可信身份落库/命中存量行」的路径。
  if (!isRealOpenid(openid)) {
    logger.error('[wechat-auth] code2session 返回的 openid 形态异常，已拒绝（长度=%d）', openid.length)
    throw err.unauthorized('微信登录失败: 凭据形态异常')
  }
  return openid
}
