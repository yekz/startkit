// AuthController.ts — Phase 1 auth 模块
// RESTful 路由：
//   POST   /api/auth/login               ← 小程序登录（body 传 openid）
//   GET    /api/auth/me                  ← 当前用户信息（需 auth）
//   PUT    /api/auth/theme               ← 主题切换（需 auth）
//   POST   /api/auth/confirm-login-qr    ← 扫码登录确认（需 auth）
// 出网投影单源＝transformers/auth-session-user.ts（login／inviteLogin／me 三腿的会话 user 块 16 键，
//   键名册与判据见 server/tests/auth_session_user.spec.ts）。本文件禁再逐枚手挑该块出网键。
//   三腿的 `teams` 位单源＝transformers/admin-console-team.ts（由 auth/admin-console.ts::collectTeams 产出）。
import type { HttpContext } from '@adonisjs/core/http'
import crypto from 'node:crypto'
import { Users, Members, AdminSessions, qMembers, qUsers, qAdminLoginQrs } from '../services/lib/model-access.js'
import { systemDefaultTheme, systemInviteCode } from '../services/ConfigService.js'
import { now, err, east8ToMs } from '../services/util.js'
import { code2session } from '../services/wechat-auth.js'
import { isWechatTempLoginCode, DEV_LOGIN_OPENID } from '../services/openid.js'
import { routeLoginByOpenid, loginCEndUser } from '../auth/login-router.js'
import { audit } from '../services/audit.js'
import { getVisibleTeamIds } from '../auth/visible-teams.js'
import { canAccessAdminConsole, collectTeams } from '../auth/admin-console.js'
import { validateSchema } from '../validators/validate.js'
import { loginSchema, loginMessages, cLoginSchema, cLoginMessages } from '../validators/auth.js'
import { actionBody } from '../api/action-body.js'
import { AuthSessionUserTransformer } from '../transformers/auth-session-user.js'
import { usersRowOfActor } from '../services/lib/member-identity.js'

// ── 常量 ──
const SESSION_TTL_DAYS = 7

/**
 * 该微信名下全部 active 身份行（`members`），按 id 升序。
 * 一个微信在多个租户就是多行，角色各行自持；首行即该微信最早绑定的租户（会话默认落点）。
 * 身份行由 openid 关联，与 users 行（C 端注册面）之间没有外键——登录腿只认 openid。
 */
async function activeMemberRowsOf(openid: string | null | undefined): Promise<Members[]> {
  if (!openid) return []
  return await qMembers()
    .where('openid', openid)
    .where('status', 'active')
    .orderBy('id', 'asc')
    .exec()
}

/** 会话默认租户＝首条 active 身份行的 team_id；无身份行即 null（未入伙）。 */
function primaryTeamIdOf(rows: readonly Members[]): number | null {
  const first = rows[0]
  return first && first.team_id != null ? Number(first.team_id) : null
}

/**
 * 生效主题读身份行（`members.theme`，一行一租户）：默认租户行优先，其次本人任一已设行。
 * 全部为空即返回 null，由调用方回落系统默认主题。
 */
function themeOfMemberRows(rows: readonly Members[]): string | null {
  for (const r of rows) {
    if (r.theme) return r.theme
  }
  return null
}

/**
 * 手选主题刷本人全部在册身份行——主题是人的一次选择，跨租户保持一致；
 * 无身份行（未入伙）即无可落，云端不记，下次登录仍回落系统默认。
 */
async function persistThemeOfMemberRows(rows: readonly Members[], theme: string): Promise<void> {
  if (!rows.length) return
  await qMembers()
    .whereIn('id', rows.map((r) => r.id))
    .update({ theme, updated_at: now() })
}

/** 与 AdminController SESSION_TTL_DAYS 语义一致（近 7 天） */
function addDaysIso(days: number): string {
  return new Date(Date.now() + days * 24 * 3600 * 1000).toISOString()
}

// >>> GEN:BLOCK theme-whitelist
/** 主题白名单（SSOT = canon.d/design.yaml themeRegistry，由 tools/gen_theme_code.py 发射，禁手改） */
const THEME_WHITELIST = new Set([
  'signal-ink',
  'red-obsidian',
  'olive',
  'black-red',
  'red-maple',
  'neutral',
  'hello-kitty',
  'my-melody',
  'kuromi',
  'linabell',
  'little-prince',
  'doraemon',
  'labubu',
  'snoopy',
  'zhang-linghe',
  'liu-yuning',
  'red-reef',
  'gold-velvet',
  'signal-glow',
  'warm-seal',
  'warm-aurora',
  'aurora',
  'seal-red',
  'rose-mist',
  'duotone',
  'warm-white',
])
// <<< GEN:BLOCK theme-whitelist

// ── login ──────────────────────────────────────────────
/**
 * 小程序登录（E-17）：code2session 换 openid → upsert users → 签 token 写 admin_sessions。
 * 输入 body: { code, nickname?, avatar_url? }  （只接受 code2session 的 code，不接受 openid 直传；手机号只由资料面写）
 * 返回: { token, user_id, is_new, user, teams }
 * visible teams 计算已实现（getVisibleTeamIds + collectTeams，与 me 同口径）。
 */
export async function login({ request, response }: HttpContext) {
  const body = actionBody(request)

  // P2-22：code 必填走 Vine（错误码 400 与旧手写一致）
  const data = await validateSchema(loginSchema, body, loginMessages)
  const code = data.code as string

  // code2session：生产走微信 jscode2session，开发/测试降级（见 wechat-auth.ts）
  const codeOpenid = await code2session(code)
  // wx.login 的一次性 code 不是 openid，必须归一化到固定 dev 身份后复用同一行账号，
  // 否则每次 wx.login 都新建一行空白号；真实微信 openid（o + 27 位）不受影响。
  const resolvedOpenid = isWechatTempLoginCode(codeOpenid) ? DEV_LOGIN_OPENID : codeOpenid

  const nickname = typeof data.nickname === 'string' ? data.nickname.trim().slice(0, 32) : ''
  const avatarUrl = typeof data.avatar_url === 'string' ? data.avatar_url.slice(0, 500) : ''

  // upsert（多通道）：
  //  1) 先按真实 openid 字符串精确匹配（生产微信 code2session 返回 "oYV...";appid 不变即命中存量）
  //  2) 数值兜底：按 openid = Number(resolvedOpenid) 查（fixture 播种时 openid=id 的形态）
  //  3) 再按 id = Number(resolvedOpenid) 查（openid 列为空的存量）
  //  4) 都没找到 → 新建（存真实 openid，保证下次登录可再次 string 命中 upsert）
  let user: Users | null = await qUsers().where('openid', resolvedOpenid).first()
  if (!user) {
    const numCid = Number(resolvedOpenid)
    if (Number.isFinite(numCid) && numCid > 0) {
      user = await qUsers().where('openid', numCid).first()
      if (!user) {
        user = await Users.find(numCid)
        // 仅当存量行 openid 为空时才回填（不得覆写真实微信 openid，否则下次 string 命中失败会重复建号）
        if (user && !user.openid) user.openid = String(user.id)
      }
    }
  }
  const isNew = !user
  const nowStr = now()

  // 用户读-改-写同一事务：并发首登只落一行，profile 回填与 last_login_at 不撕裂。
  user = await Users.transaction(async (trx) => {
    if (user) {
      user.last_login_at = nowStr
      if (!user.openid) user.openid = String(user.id)
      if (nickname) user.nickname = nickname
      if (avatarUrl) user.avatar_url = avatarUrl
      await user.useTransaction(trx).save()
      return user
    }
    // 新建：存真实 openid（resolvedOpenid）——同步回填 id，保证下次登录可 string 命中 upsert；
    // 不再覆写为 user.id（那会丢失真实 openid，导致每次登录都新建）。API 响应仍返回 openid=userId，前端契约不变。
    return Users.create({
      openid: resolvedOpenid,
      nickname: nickname || '微信用户',
      avatar_url: avatarUrl || '',
      phone: '',
      status: 'active',
      display_name: nickname || '微信用户',
      created_at: nowStr,
      updated_at: nowStr,
      last_login_at: nowStr,
    }, { client: trx })
  })

  // 资料完整度（新用户必填）：profile_complete = 昵称非默认占位「微信用户」。
  // 必须在「建/更新用户之后」计算（否则已建用户本次补昵称不反映到响应）。
  // ⚠️ 头像不参与该判定：头像必填由**前端提交校验**强制（chooseAvatar + utils/avatar-upload.ts::uploadAndSaveAvatar），
  // 后端只判昵称非占位（防「跳过资料直接进」）；含头像判定会把仅缺头像的存量老用户误拦为引导态。
  const profileComplete = !!(user && user.nickname && user.nickname !== '微信用户')

  const userId = user.id

  const token = crypto.randomBytes(24).toString('hex')
  await AdminSessions.create({
    token_hash: crypto.createHash('sha256').update(token).digest('hex'),
    user_id: userId,
    created_at: nowStr,
    expires_at: addDaysIso(SESSION_TTL_DAYS),
  })

  // 审计
  await audit(
    { user_id: userId },
    'auth.login',
    'users',
    userId,
    user ? { last_login_at: isNew ? undefined : (user as unknown as { $original?: Record<string, unknown> }).$original?.last_login_at } : null,
    { last_login_at: nowStr },
  )

  // 建店引导标记：是否已加入至少一家 active 店铺（读身份行，openid 是登录腿唯一的锚）
  const memberRows = await activeMemberRowsOf(user.openid)
  const primaryTeamId = primaryTeamIdOf(memberRows)

  // 可见店铺 + 授权判定（登录响应并入 teams，前端免 auth.me）
  // 身份锚只认 openid：本腿 `userId` 是 users.id，与 members.id 取值域重叠但不同源
  const pseudoCtx = { auth_user: { id: userId, openid: user.openid ?? undefined }, state: {} }
  const visible = await getVisibleTeamIds(pseudoCtx)
  const teams = await collectTeams(visible)
  const canAdmin = await canAccessAdminConsole({ id: userId, openid: user.openid })
  const theme = themeOfMemberRows(memberRows) || (await systemDefaultTheme(primaryTeamId))

  return response.status(200).json({
    code: 0,
    msg: 'ok',
    data: {
      token,
      user_id: userId,
      // openid 字段承载**用户主键**身份（INTEGER users.id）。
      // 与 code2session 返回的微信 openid 字符串解耦——测试 fixture INTEGER 化后 OWNER=1，
      // 此处必须返回数字 1 而非字符串 "1"，否则
      // `assert.strictEqual(r.openid, w.owner)` 判不中（'1' !== 1）。
      openid: userId,
      is_new: isNew,
      // 资料完整度（新用户必填）：false 时前端须强制填头像/昵称（不可跳过）。
      profile_complete: profileComplete,
      has_team: memberRows.length > 0,
      authorized: visible.length > 0,
      primary_team_id: primaryTeamId,
      theme,
      teams,
      user: AuthSessionUserTransformer.item({
        id: userId,
        nickname: user.nickname,
        display_name: user.display_name,
        avatar_url: user.avatar_url,
        phone: user.phone,
        status: user.status,
        primary_team_id: primaryTeamId,
        created_at: user.created_at,
        profile_complete: profileComplete,
        theme,
        last_login_at: nowStr,
        can_admin_console: canAdmin,
      }),
    },
  })
}

// ── cLogin（C 端分包独立登录，阶段 2 第 2 片，方案 §七） ──────
/**
 * C 端独立登录腿：与 auth.login 完全解耦（不改 B 端 17 页现役 syt_token 入口）。
 * 入参 {code}；仅纯 C 端身份（routeLoginByOpenid===c_end）签发 c_ HMAC 独立 token，
 * **不写 admin_sessions**；user 为最小投影，前端只读 token 亦可。
 */
export async function cLogin({ request, response }: HttpContext) {
  const body = actionBody(request)
  const data = await validateSchema(cLoginSchema, body, cLoginMessages)
  const code = data.code as string

  const codeOpenid = await code2session(code)
  // 与 auth.login 同源：wx.login 的临时 code 不是持久 openid，须归一化到固定 dev 身份。
  const resolvedOpenid = isWechatTempLoginCode(codeOpenid) ? DEV_LOGIN_OPENID : codeOpenid
  const nickname = typeof data.nickname === 'string' ? data.nickname.trim().slice(0, 32) : ''
  const avatarUrl = typeof data.avatar_url === 'string' ? data.avatar_url.slice(0, 500) : ''

  const result = await loginCEndUser(resolvedOpenid, { nickname, avatar_url: avatarUrl })
  if (!result) {
    // 命中平台/租户身份或账号停用：一律不发 C 端 token（fail-closed）
    return response.status(200).json({ code: 403, msg: '该账号不可用于 C 端登录', data: null })
  }

  await audit(
    { user_id: result.user.id },
    'auth.cLogin',
    'users',
    result.user.id,
    null,
    { method: 'c_wx_login' },
  )

  return response.status(200).json({
    code: 0,
    msg: 'ok',
    data: {
      token: result.token,
      user: {
        id: result.user.id,
        nickname: result.user.nickname,
        display_name: result.user.display_name,
        avatar_url: result.user.avatar_url,
      },
    },
  })
}

// ── me ─────────────────────────────────────────────────
/**
 * 当前用户信息（需 auth middleware）。
 * visible teams 计算已实现（getVisibleTeamIds + collectTeams）。
 */
export async function me({ response, auth_user }: HttpContext & { auth_user: Users }) {
  // 【身份域归一】该微信名下有租户席位时，中间件注入的 `auth_user` 是 **Members 行**（`.id` = members.id）。
  //   而会话 user 块的 `id`／`user_id`／`openid` 三枚别名按契约恒等于 **users.id**（登录两腿就按 users.id 发），
  //   直接透传 `auth_user.id` 会让「同一个人 login 拿 5、me 拿 3」——同一用户两条腿两个主键，
  //   端上按 user_id 做的缓存/比对全部错位。故回查恒走单源 `usersRowOfActor`（按 openid 锚）。
  const user = await usersRowOfActor(auth_user)
  if (!user) throw err.notFound('用户不存在')

  const memberRows = await activeMemberRowsOf(user.openid ?? auth_user.openid)
  const primaryTeamId = primaryTeamIdOf(memberRows)
  const visible = await getVisibleTeamIds({ auth_user, state: {} })
  const teams = await collectTeams(visible)
  const canAdmin = await canAccessAdminConsole({ id: user.id, openid: user.openid })
  const theme = themeOfMemberRows(memberRows) || (await systemDefaultTheme(primaryTeamId))

  return response.status(200).json({
    code: 0,
    msg: 'ok',
    data: {
      user: AuthSessionUserTransformer.item({
        id: user.id,
        nickname: user.nickname,
        display_name: user.display_name,
        avatar_url: user.avatar_url,
        phone: user.phone,
        status: user.status,
        primary_team_id: primaryTeamId,
        created_at: user.created_at,
        profile_complete: !!(user.nickname && user.nickname !== '微信用户'),
        theme,
        last_login_at: user.last_login_at,
        can_admin_console: canAdmin,
      }),
      teams,
      primary_team_id: primaryTeamId,
    },
  })
}

// ── setTheme ───────────────────────────────────────────
/**
 * 主题切换（需 auth middleware）。
 * Phase 1 最简单闭环——验证 middleware + controller + Lucid 全链路。
 */
export async function setTheme({ request, response, auth_user }: HttpContext & { auth_user: Users }) {
  const body = actionBody(request)
  const theme = String(body.theme || '').trim()
  if (!THEME_WHITELIST.has(theme)) {
    throw err.badRequest('未知主题: ' + theme)
  }

  // 主题落在身份行（一行一租户），故先取本人在册身份行作为写与审计的落点
  const memberRows = await activeMemberRowsOf(auth_user.openid)
  const before = { theme: themeOfMemberRows(memberRows) }
  await persistThemeOfMemberRows(memberRows, theme)

  await audit(
    { user_id: auth_user.id },
    'auth.setTheme',
    'members',
    // 无在册身份行时写空串：audit 经 toScalarNum 归一为 null，落库 target_id 口径不变
    memberRows[0]?.id ?? '',
    before,
    { theme },
  )

  return response.status(200).json({
    code: 0,
    msg: 'ok',
    data: { theme },
  })
}

// ── confirmLoginQr ─────────────────────────────────────
/**
 * 扫码登录确认（需 auth middleware）。
 * 小程序端调用：前端展示后台登录码 → 用户扫码 → 本接口标记 confirmed。
 * canAccessAdminConsole 权限判定已实现（后台管理面鉴权）。
 */
export async function confirmLoginQr({ request, response, auth_user }: HttpContext & { auth_user: Users }) {
  const body = actionBody(request)
  const code = String(body.code || '').trim().toUpperCase()
  if (!code) throw err.badRequest('缺少登录码')

  // admin_login_qrs.user_id 的取值域＝**persona（users.id）**：领取票据的 checkLoginQr 与
  // selectTenant 都按 users.id → openid 做分流（auth/login-router.ts::qrConfirmerOpenid）。
  // auth_user 在有席位时是席位行（members.id 域），故先还原 persona 再落库——
  // 否则 rec.user_id 落到席位号，老板确认后也领不到后台 token。
  const persona = await usersRowOfActor(auth_user)
  const personId = persona?.id != null ? Number(persona.id) : Number(auth_user.id)

  const rec = await qAdminLoginQrs().where('code', code).first()

  if (!rec) throw err.badRequest('登录码无效，请在电脑上刷新二维码')
  if (rec.status === 'confirmed') {
    return response.status(200).json({ code: 0, msg: 'ok', data: { ok: true, already: true } })
  }
  if (rec.status === 'rejected') throw err.badRequest('该登录请求已被拒绝')
  if (rec.status !== 'pending') throw err.badRequest('登录码已失效')
  const nowMs = Date.now()
  const expMs = east8ToMs(rec.expires_at)
  if (expMs !== null && expMs < nowMs) {
    rec.status = 'expired'
    await rec.save()
    throw err.badRequest('登录码已过期')
  }

  // 阶段 2（方案 §三硬约束 2）：后台登录资格按登录分流判定——
  // 命中 platform_admins / members 才是后台身份；命中 users（C 端，scope=c）一律拒绝。
  // 不再用 canAccessAdminConsole(users.id)（members.id 与 users.id 取值域重叠会误判）。
  const loginRoute = await routeLoginByOpenid(auth_user.openid)
  const backendIdentity = loginRoute.kind === 'platform'
    || loginRoute.kind === 'tenant_single'
    || loginRoute.kind === 'tenant_select'
  if (!backendIdentity) {
    rec.status = 'rejected'
    rec.user_id = personId
    await rec.save()
    await audit(
      { user_id: auth_user.id },
      'auth.confirmLoginQr',
      'admin_login_qrs',
      rec.id,
      { status: 'pending', user_id: null },
      { status: 'rejected', user_id: personId },
    )
    throw err.forbidden('暂无后台登录权限')
  }

  rec.status = 'confirmed'
  rec.user_id = personId
  await rec.save()

  await audit(
    { user_id: auth_user.id },
    'auth.confirmLoginQr',
    'admin_login_qrs',
    rec.id,
    { status: 'pending', user_id: null },
    { status: 'confirmed', user_id: personId },
  )

  return response.status(200).json({ code: 0, msg: 'ok', data: { ok: true } })
}

// ── inviteLogin ────────────────────────────────────────
/**
 * 邀请口令快速登录（公开，无需 auth middleware）。
 * 输入（body）：{ code } —— 用户输入的邀请口令
 * 匹配成功 → 直接以叶子烟（user_id=6）身份登录，返回与 auth.login 同构响应。
 * ⚠️ 关键：**不更新叶子烟的 openid/任何字段**——仅以他的身份建 session。
 *   叶子烟本人的 openid 保持原值不变，避免被口令登录覆盖导致真实用户登录失败。
 * 安全：口令来自 canon.d/config.yaml 注册 system.invite_code，后台 Config 页面可改可删。
 */
const INVITE_TARGET_USER_ID = 6 // 叶子烟（seeder 固定）
export async function inviteLogin({ request, response }: HttpContext) {
  const body = actionBody(request)
  const code = String(body.code || '').trim()

  // 口令配置未设置或为空 → 禁用
  const configured = await systemInviteCode()
  if (!configured) throw err.badRequest('邀请登录未启用')
  if (!code) throw err.badRequest('请输入邀请口令')

  // 常量时间比较（防时序攻击）——长度不等直接拒绝（timingSafeEqual 要求同长）
  if (code.length !== configured.length || !crypto.timingSafeEqual(Buffer.from(code), Buffer.from(configured))) {
    throw err.badRequest('邀请口令不正确')
  }

  const targetUser = await Users.find(INVITE_TARGET_USER_ID)
  if (!targetUser) throw err.badRequest('目标用户不存在')

  // 建 session（与 auth.login 同构；source='invite' 标记邀请口令登录）
  const nowStr = now()
  const token = crypto.randomBytes(24).toString('hex')
  await AdminSessions.create({
    token_hash: crypto.createHash('sha256').update(token).digest('hex'),
    user_id: INVITE_TARGET_USER_ID,
    created_at: nowStr,
    expires_at: addDaysIso(SESSION_TTL_DAYS),
    source: 'invite',
  })

  // 审计：记录谁（前端无 auth_user，留空 user_id）通过口令登录
  await audit(
    { user_id: INVITE_TARGET_USER_ID },
    'auth.inviteLogin',
    'users',
    INVITE_TARGET_USER_ID,
    null,
    { method: 'invite_code', invite_code_length: configured.length },
  )

  // 身份锚只认 openid（同上方 login 腿）：INVITE_TARGET_USER_ID 是 users.id
  const pseudoCtx = { auth_user: { id: INVITE_TARGET_USER_ID, openid: targetUser.openid ?? undefined }, state: {} }
  const visible = await getVisibleTeamIds(pseudoCtx)
  const teams = await collectTeams(visible)
  const canAdmin = await canAccessAdminConsole({ id: INVITE_TARGET_USER_ID, openid: targetUser.openid })

  const memberRows = await activeMemberRowsOf(targetUser.openid)
  const primaryTeamId = primaryTeamIdOf(memberRows)
  const profileComplete = !!(targetUser.nickname && targetUser.nickname !== '微信用户')
  const theme = themeOfMemberRows(memberRows) || (await systemDefaultTheme(primaryTeamId))
  return response.status(200).json({
    code: 0,
    msg: 'ok',
    data: {
      token,
      user_id: INVITE_TARGET_USER_ID,
      openid: INVITE_TARGET_USER_ID,
      is_new: false,
      profile_complete: profileComplete,
      has_team: memberRows.length > 0,
      authorized: visible.length > 0,
      primary_team_id: primaryTeamId,
      theme,
      teams,
      user: AuthSessionUserTransformer.item({
        id: INVITE_TARGET_USER_ID,
        nickname: targetUser.nickname,
        display_name: targetUser.display_name,
        avatar_url: targetUser.avatar_url,
        phone: targetUser.phone,
        status: targetUser.status,
        primary_team_id: primaryTeamId,
        created_at: targetUser.created_at,
        profile_complete: profileComplete,
        theme,
        last_login_at: nowStr,
        can_admin_console: canAdmin,
      }),
    },
  })
}
