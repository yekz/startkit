// tests/session_ttl.spec.ts — 会话有效期（SESSION_TTL_DAYS）的 Japa 补钉
//
// 来源＝待办 P2 「变异实验半面」行：B-4① 变异 × Japa 四组实跑中，
// 「P1 会话有效期 7→30」篡改后 Japa **全绿**（与 pytest 0 红一致 ⇒ 三面皆无钉）——
// 即「把登录 session 的 7 天有效期改成长周期」这种回归，当时没有任何一枚测试会红。
// 本文件补那一钉，并同批钉住「过期 session 必须被拒」这条对偶行为。
//
// 靶点（两处常量，各自独立消费）：
//   · server/app/controllers/AuthController.ts:27  SESSION_TTL_DAYS = 7（小程序登录 :164／邀请口令登录 :417）
//   · server/app/controllers/admin-auth.ts:22        SESSION_TTL_DAYS = 7（后台扫码登录 issueSession :73）
// 判据：任一常量 7→30，本文件用例①②必须红；isExpired 分支被摘，用例③必须红。
//
// 时区口径（与 app 侧一致，勿在测试里另起一套）：
//   · DB timezone＝'+08:00'（server/config/database.ts），datetime 列经 normalizeDateTime
//     prepare 钩子归一化为东八区 `YYYY-MM-DD HH:mm:ss`，consume 原样返回；
//   · 解析用 services/util.ts 的 east8ToMs（无时区后缀的串按 +08:00 补）；
//   · AdminSessions.isExpired()＝`new Date(expires_at) < Date.now()`（东八区串按本机时区解析，
//     测试机与生产同处 +08:00，两口径同值）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'
import { AdminSessionsFactory } from './factory_helper.js'
import { login } from './helpers'

const AdminSessions = (await import('../app/models/AdminSessions.js')).default
const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const { east8ToMs } = await import('../app/services/util.js')

const TAG = `sttl-${process.pid}`
const SEVEN_DAYS_MS = 7 * 24 * 3600 * 1000
// 容差＝登录到查库之间的执行耗时量级（秒级），取 5 分钟宽到不可能假红、
// 又窄到 7→30（差 23 天）必红。钉「TTL 是 7 天」而不是「TTL ≤ 30 天」。
const TTL_TOLERANCE_MS = 5 * 60 * 1000

/** 按 token_hash 取回库里那一行 session（token 不明文落库，只能按哈希反查） */
async function sessionByToken(rawToken: string) {
  const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex')
  return AdminSessions.query().where('token_hash', tokenHash).first()
}

/** 会话有效期的三段判据：绝对量≈7 天、两列差≈7 天、且不是 30 天那一档 */
function assertSevenDayTtl(row: { created_at: string; expires_at: string | null }) {
  assert.ok(row.expires_at, 'session 行缺 expires_at（TTL 没落库）')
  const expMs = east8ToMs(row.expires_at)
  const createdMs = east8ToMs(row.created_at)
  assert.ok(expMs !== null && createdMs !== null, '时间列解析失败（东八区口径）')
  const delta = (expMs as number) - (createdMs as number)
  assert.ok(
    Math.abs(delta - SEVEN_DAYS_MS) <= TTL_TOLERANCE_MS,
    `expires_at − created_at ≈ 7 天，实际 ${(delta / 3600000).toFixed(2)} h`,
  )
  const fromNow = (expMs as number) - Date.now()
  assert.ok(
    Math.abs(fromNow - SEVEN_DAYS_MS) <= TTL_TOLERANCE_MS,
    `expires_at ≈ now + 7 天，实际 ${(fromNow / 3600000).toFixed(2)} h`,
  )
}

test.group('Session TTL — 小程序登录腿（AuthController SESSION_TTL_DAYS）', () => {
  test('auth.login 签发的 session expires_at ≈ now + 7 天', async () => {
    const res = (await login(`${TAG}-mp`, 'TTL小程序用户')) as any
    assert.equal(res.code, 0, `登录失败：${res.msg}`)
    const row = await sessionByToken(res.data.token as string)
    assert.ok(row, '登录后库内应有对应 session 行')
    assertSevenDayTtl(row)
  })
})

test.group('Session TTL — 后台登录腿（admin-auth SESSION_TTL_DAYS）', () => {
  test('admin.devQuickLogin 签发的 session expires_at ≈ now + 7 天', async () => {
    // 夹具与 arch19 同范式：自造老板 + 自有团队（不碰基线店 1），保证 requireAdminAllowed 过
    const boss = await login(`${TAG}-boss`, 'TTL老板')
    const team = await Teams.create({
      name: `${TAG}-店`, address: '测试', status: 'active', sort_order: 0,
      created_by: boss.data.user_id, version: 1,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    })
    const joined = new Date().toISOString()
    await seedMember({
      teamId: team.id, userId: boss.data.user_id, role: 'owner', status: 'active', joinedAt: joined,
    })

    // devQuickLogin 免会话（registry `admin.devQuickLogin`: auth []），test 环境放行
    const res = await fetch(`${BASE_URL}/api`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'admin.devQuickLogin', data: { user_id: boss.data.user_id, device_id: `${TAG}-dev` } }),
    })
    const body = (await res.json()) as { code: number; msg: string; data: any }
    assert.equal(body.code, 0, `dev 快捷登录应成功，实际 msg=${body.msg}`)
    const row = await sessionByToken(body.data.token as string)
    assert.ok(row, 'dev 快捷登录后库内应有对应 session 行')
    assertSevenDayTtl(row)
  })
})

test.group('Session TTL — 过期判定（AdminSessions.isExpired 对偶面）', () => {
  test('过期 session 带 token 请求 → 401；同构造未过期 session → 200', async () => {
    const user = await login(`${TAG}-exp`, 'TTL过期用户')
    const now = new Date()
    const mk = async (ttlMs: number) => {
      const rawToken = crypto.randomBytes(24).toString('hex')
      // 与 auth.spec.ts createSession 同范式（factory merge；prepare 钩子把 ISO 串归一到东八区列）
      await AdminSessionsFactory.merge({
        user_id: user.data.user_id,
        token_hash: crypto.createHash('sha256').update(rawToken).digest('hex'),
        created_at: new Date(now.getTime() - 3600_000).toISOString(),
        expires_at: new Date(now.getTime() + ttlMs).toISOString(),
      }).create()
      return rawToken
    }
    const expiredToken = await mk(-60_000) // 已过期一分钟
    const liveToken = await mk(3600_000) // 一小时后才过期（正向对照）

    const me = async (token: string) => {
      const res = await fetch(`${BASE_URL}/api/auth/me`, {
        headers: { Authorization: `Bearer ${token}` },
      })
      return (await res.json()) as { code: number }
    }
    assert.equal((await me(expiredToken)).code, 401, '过期 session 必须被拒（auth_extract_middleware 的 isExpired 分支）')
    assert.equal((await me(liveToken)).code, 0, '未过期 session 必须放行（证明上面那笔 401 判的是过期、不是别的）')
  })
})
