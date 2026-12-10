// UserController.ts — 绑定码管理（占位身份行 ↔ 真实微信 openid）
// 2 个 handler: user.bindCode（老板生成绑定码） / user.bind（真人输码绑定）
import type { HttpContext } from '@adonisjs/core/http'
import { Members, qMembers } from '../services/lib/model-access.js'
import { err, now, genCode } from '../services/util.js'
import { isRealOpenid } from '../services/openid.js'
import { audit } from '../services/audit.js'
import locks from '@adonisjs/lock/services/main'
import logger from '@adonisjs/core/services/logger'
import { maskId, fingerprint } from '../services/lib/mask.js'
import { isDuplicateKey } from '../services/lib/safe-error.js'
import { actionBody } from '../api/action-body.js'
import { activeOwnerTeamIds, isAnyTeamOwner } from '../services/lib/owner-guard.js'
import { sessionActorMemberRows } from '../services/lib/member-identity.js'

// ── 绑定码配置 ──
const BIND_TTL_DAYS = 7
const BIND_MAX_FAIL = 5
const BIND_COOLDOWN_MINUTES = 10
/** 绑定码撞码重试上限（U-P1-17 遗留半项）：6 位数字码空间 1e6，单次撞码率极低，
 *  但 `bind_code` 已加唯一索引（迁移 158）后**必须**有重试兜底，否则并发发码撞码即 500。 */
const BIND_CODE_MAX_ATTEMPTS = 8

/** 东八区墙钟 ISO（`+08:00` 形态，与 util.now() 同构同语义）。
 *  bind_expire_at 经成员查询构造器 update 直写 datetime 列（query builder 不经 Lucid 日期转换），
 *  `'Z'` 后缀串在 STRICT_TRANS_TABLES 下被 MySQL 拒绝（ERROR 1292 Incorrect datetime value）。
 *  同形态还保证与 now() 的字符串比较（过期判定 `expireAt < now()`）按字典序成立。 */
function east8Iso(d: Date): string {
  return new Date(d.getTime() + 8 * 3600 * 1000).toISOString().replace('Z', '+08:00')
}

// 爆破防护：全部状态持久化到 `locks` 表（@adonisjs/lock database team），
// 跨进程 / 进程重启后依然生效。
// 编码约定：失败第 n 次 → 持有锁 `user-bind-fail:{openid}:{n}`（TTL 10min，获取后不释放）；
// 其中 n = BIND_MAX_FAIL 即「锁定态」。任一时刻至多存在 1 条记录，名后缀 = 已累计失败次数。
// **锁名只含 openid，不含被尝试的绑定码**（U-P2-12）：码由用户输入，按码分桶等于每次换码
//   新建一个计数、上限永不触发（换码即绕过冷却）。码仅作日志字段，见 registerBindFail。
const BIND_TTL = `${BIND_COOLDOWN_MINUTES}m`

function bindFailName(openid: string, n: number) {
  return `user-bind-fail:${openid}:${n}`
}
function bindLockName(openid: string) {
  return bindFailName(openid, BIND_MAX_FAIL)
}

// 已累计失败次数（0 ~ BIND_MAX_FAIL；返回 BIND_MAX_FAIL 即当前处于锁定态）
async function countBindFail(openid: string): Promise<number> {
  for (let n = BIND_MAX_FAIL; n >= 1; n--) {
    if (await locks.createLock(bindFailName(openid, n), BIND_TTL).isLocked()) return n
  }
  return 0
}

async function checkBindLock(openid: string) {
  if (await locks.createLock(bindLockName(openid), BIND_TTL).isLocked()) {
    throw err.badRequest('绑定尝试过于频繁，请 10 分钟后再试')
  }
}

/** code 只用于日志指纹（脱敏口径见 services/lib/mask.ts），不参与锁名。 */
async function registerBindFail(openid: string, code: string) {
  const n = Math.min((await countBindFail(openid)) + 1, BIND_MAX_FAIL)
  if (n > 1) {
    await locks.createLock(bindFailName(openid, n - 1), BIND_TTL).forceRelease()
  }
  await locks.createLock(bindFailName(openid, n), BIND_TTL).acquireImmediately()
  logger.warn(
    '[user-bind] 绑定码校验失败 openid=%s n=%d/%d code_fp=%s',
    maskId(openid), n, BIND_MAX_FAIL, fingerprint(code),
  )
}

async function clearBindFail(openid: string) {
  await Promise.all(
    Array.from({ length: BIND_MAX_FAIL }, (_, i) =>
      locks.createLock(bindFailName(openid, i + 1), BIND_TTL).forceRelease()
    )
  )
}


/** 调用者名下全部店铺 ID（判据单源＝成员表 active owner 行 ∩ 活店，与 isAnyTeamOwner 同口径）。
 *  【身份域】`auth_user.id` 在无席位时属 users.id 空间，禁直传成员判据（撞号即取到别人的行）；
 *  故先按 openid 锚取本人全部 active 席位行，再逐席取 active owner 店铺并取并集。 */
async function ownedTeamIdsOf(actor: { id?: number | null; openid?: string | null }): Promise<number[]> {
  const rows = await sessionActorMemberRows(actor)
  const seats = rows.filter((r) => r.status === 'active')
  if (!seats.length) return []
  const lists = await Promise.all(seats.map((r) => activeOwnerTeamIds(Number(r.id))))
  return [...new Set(lists.flat().map(Number))]
}

// ── user.bindCode ──
export async function bindCode(ctx: HttpContext & { auth_user: { id: number; openid: string } }) {
  const body = actionBody(ctx.request)
  const userId = Number(body.user_id)
  if (!userId) throw err.badRequest('缺少 user_id')

  if (!(await isAnyTeamOwner(ctx.auth_user))) {
    throw err.forbidden('仅老板可生成绑定码')
  }

  // 目标＝本人名下某店的占位**身份行**（members）；绑定码长在身份行上，不在 C 端注册行上。
  const holder = await Members.find(userId)
  if (!holder) throw err.notFound('用户不存在')
  // U-P1-17（批次二）：目标身份行须是调用者名下任一店的 active 行，
  // 杜绝「任一老板可给任意占位账号重发绑定码」的跨店劫持。
  const myTeamIds = await ownedTeamIdsOf(ctx.auth_user)
  const inMyTeam = myTeamIds.length
    ? await qMembers()
        .whereIn('team_id', myTeamIds)
        .where('id', userId)
        .where('status', 'active')
        .limit(1)
        .exec()
    : []
  if (!inMyTeam.length) throw err.forbidden('目标用户不属于您的店铺')
  // 已持标准 openid = 真人账号，不再发码；占位判据同 services/openid.ts
  if (isRealOpenid(holder.openid)) throw err.badRequest('该用户已绑定真实微信，无需生成绑定码')

  const d = new Date()
  d.setDate(d.getDate() + BIND_TTL_DAYS)
  const expireAt = east8Iso(d)

  // U-P1-17 遗留半项：`members.bind_code` 带唯一索引（uk_members_bind_code），
  // 发码侧必须**撞码重试**——只 `genCode(6)` 一次就落库，撞上唯一索引即 500。
  // 码空间仅 1e6（6 位数字），且并发发码/历史未清理的码会抬高撞码率。
  // 两步：① 先查占用（正常路径，避免把异常当控制流）；② 落库仍撞（并发窗口内被他人抢码）
  // 则捕获 ER_DUP_ENTRY 重试。
  let code = ''
  for (let attempt = 0; attempt < BIND_CODE_MAX_ATTEMPTS; attempt++) {
    const candidate = genCode(6)
    const taken = await qMembers()
      .where('bind_code', candidate)
      .whereNot('id', userId)
      .limit(1)
      .exec()
    if (taken.length) continue
    try {
      // query builder 直写 datetime 列，绕开 Lucid 日期转换（故上面用 east8Iso 形态）
      await qMembers().where('id', userId).update({
        bind_code: candidate,
        bind_expire_at: expireAt,
        updated_at: now(),
      })
      code = candidate
      break
    } catch (e) {
      if (!isDuplicateKey(e)) throw e
      logger.warn({ userId, attempt }, '[user.bindCode] 绑定码撞唯一索引，重试')
    }
  }
  if (!code) throw err.server('绑定码生成失败，请稍后重试')

  await audit({ user_id: ctx.auth_user.id }, 'user.bindCode', 'members', userId, null, { bind_expire_at: expireAt })
  ctx.response.status(200).json({ code: 0, msg: 'ok', data: { bind_code: code, bind_expire_at: expireAt, user_id: userId } })
}

// ── user.bind ──
export async function bind(ctx: HttpContext & { auth_user: { id: number; openid: string } }) {
  const body = actionBody(ctx.request)
  const bindCode = String(body.bind_code || '').trim()
  if (!bindCode) throw err.badRequest('缺少绑定码')

  const wxOpenid = ctx.auth_user.openid
  if (!wxOpenid) throw err.badRequest('当前账号无微信身份，无法绑定')
  await checkBindLock(wxOpenid)

  // 按绑定码反查占位身份行（holder）。占位判据 = services/openid.ts：非标准形态 openid 才可被绑定；
  // SQL 侧只按码取行，形态判定收在 JS，空串 / NULL / 假值三种形态统一覆盖。
  const holderRows = await qMembers().where('bind_code', bindCode).limit(1).exec()
  const holder = holderRows[0]
  if (!holder || isRealOpenid(holder.openid)) {
    await registerBindFail(wxOpenid, bindCode)
    throw err.badRequest('绑定码无效或已被使用')
  }

  // 过期检查
  const expireAt = holder.bind_expire_at
  if (expireAt && expireAt < now()) {
    await registerBindFail(wxOpenid, bindCode)
    throw err.badRequest('绑定码已过期，请让老板重新生成')
  }

  // 同一微信在同一租户至多一行身份（uk_members_openid_team）——该租户已有这个微信的身份行，
  // 再绑占位行就是账号语义冲突（典型：真人老成员登录后误输占位码），明确 400 不硬撞唯一键。
  const holderTeamId = Number(holder.team_id)
  if (!holderTeamId) {
    await registerBindFail(wxOpenid, bindCode)
    throw err.badRequest('绑定码无效或已被使用')
  }
  const conflict = await qMembers()
    .where('openid', wxOpenid)
    .where('team_id', holderTeamId)
    .limit(1)
    .exec()
  if (conflict.length) {
    await registerBindFail(wxOpenid, bindCode)
    throw err.badRequest('该微信已是店铺成员，无法再绑定占位账号，请联系店主处理')
  }

  // 绑定＝把真实微信写到占位身份行上并清码。C 端注册行（users）由登录腿自己持有，
  // 与身份行解耦，故这里不再有「影子账号转移 + 删除」那套搬引用动作。
  await qMembers().where('id', holder.id).update({
    openid: wxOpenid,
    bind_code: null,
    bind_expire_at: null,
    updated_at: now(),
  })

  await clearBindFail(wxOpenid)
  await audit({ user_id: ctx.auth_user.id }, 'user.bind', 'members', holder.id, null, { openid: wxOpenid })
  ctx.response.status(200).json({ code: 0, msg: 'ok', data: { ok: true, user_id: holder.id } })
}
