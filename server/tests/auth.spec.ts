// tests/auth.spec.ts — Phase 1 auth 验收用例
// 覆盖 login（新建/upsert，E-17 起为 {code} 契约）、me、setTheme、401 场景
// E-17：login 入参由 {openid} 改为 {code}（code2session 换 openid；dev 占位 secret 降级 code 即 openid，
//       测试不真调微信）。登录返回 token（admin_sessions 复用），可直用于后续鉴权。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { BASE_URL } from './bootstrap.js'
import { AdminSessionsFactory } from './factory_helper.js'
import { COPY_TEXT } from './fixtures/error-copy.js'

/** 创建一个 admin_session（只存 token_hash，返回 raw token 用于 Authorization header） */
async function createSession(userId: number, ttlMs = 3600_000) {
  const now = new Date()
  const rawToken = crypto.randomBytes(24).toString('hex')
  await AdminSessionsFactory.merge({
    user_id: userId,
    token_hash: crypto.createHash('sha256').update(rawToken).digest('hex'),
    expires_at: new Date(now.getTime() + ttlMs).toISOString(),
  }).create()
  return rawToken
}

test.group('Auth - login', () => {

  test('POST /api/auth/login（新用户）→ code=0 + is_new=true + token', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'japa-new-user', nickname: 'JapaTest' }),
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, 0)
    assert.ok(body.data.user_id)
    assert.equal(body.data.is_new, true)
    assert.ok(body.data.token, '登录应签发 token')
    assert.ok(body.data.user)
    assert.equal(body.data.user.nickname, 'JapaTest')
    assert.equal(body.data.user.theme, 'signal-ink') // 默认主题
    //  资料必填契约：新用户带昵称（非「微信用户」占位）→ profile_complete=true
    assert.equal(body.data.profile_complete, true, '带真实昵称的新用户 profile_complete 应为 true')
    assert.equal(body.data.user.profile_complete, true, 'user 内嵌 profile_complete 与顶层同源')
  })

  test('POST /api/auth/login（upsert）→ code=0 + is_new=false', async () => {
    // 先确保用户存在
    await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'japa-upsert-user', nickname: 'First' }),
    })

    // 第二次应该 upsert
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'japa-upsert-user', nickname: 'Second' }),
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, 0)
    assert.equal(body.data.is_new, false)
    assert.equal(body.data.user.nickname, 'Second') // nickname 更新
    //  资料必填契约：upsert 更新昵称 → profile_complete=true（不再是「微信用户」占位）
    assert.equal(body.data.profile_complete, true, 'upsert 更新真实昵称后 profile_complete 应为 true')
  })

  test('POST /api/auth/login（缺 code）→ code=400', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nickname: 'NoOpenid' }),
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, 400)
  })

  test('POST /api/auth/login（无昵称新用户）→ profile_complete=false（前端必填引导判定）', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'japa-no-profile' }),
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, 0)
    assert.equal(body.data.is_new, true)
    // 无昵称 → 后端落「微信用户」占位 → 资料不完整
    assert.equal(body.data.user.nickname, COPY_TEXT.wechat_placeholder_nickname)
    assert.equal(body.data.profile_complete, false, '无昵称占位用户 profile_complete 应为 false（触发前端必填）')
  })

  test('POST /api/auth/login → 签发的 token 可用于 auth/me（全链闭环）', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'japa-token-user' }),
    })
    const body: any = await res.json()
    assert.equal(body.code, 0)
    const token = body.data.token
    assert.ok(token)

    // 用签发的 token 访问受保护端点
    const me = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    const meBody: any = await me.json()
    assert.equal(meBody.code, 0)
    assert.equal(meBody.data.user.user_id, body.data.user_id)
  })
})

test.group('Auth - protected routes', (group) => {
  let userId: number

  // 先 login 拿到 user_id
  group.setup(async () => {
    const r = await fetch(`${BASE_URL}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: 'japa-protected', nickname: 'ProtUser' }),
    })
    userId = ((await r.json()) as any).data.user_id
  })

  test('GET /api/auth/me（无 token）→ code=401', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/me`)
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, 401)
  })

  test('GET /api/auth/me（坏 token）→ code=401', async () => {
    const res = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { Authorization: 'Bearer garbage-token' },
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, 401)
  })

  test('GET /api/auth/me（有效 token）→ code=0 + user', async () => {
    const token = await createSession(userId)
    const res = await fetch(`${BASE_URL}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, 0)
    assert.equal(body.data.user.user_id, userId)
    assert.equal(body.data.user.nickname, 'ProtUser')
  })

  test('PUT /api/auth/theme（有效 token）→ code=0', async () => {
    const token = await createSession(userId)
    const res = await fetch(`${BASE_URL}/api/auth/theme`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ theme: 'red-obsidian' }),
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, 0)
    assert.equal(body.data.theme, 'red-obsidian')
  })

  test('PUT /api/auth/theme（非法主题）→ code=400', async () => {
    const token = await createSession(userId)
    const res = await fetch(`${BASE_URL}/api/auth/theme`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify({ theme: 'not-a-theme' }),
    })
    assert.equal(res.status, 200)
    const body: any = await res.json()
    assert.equal(body.code, 400)
  })
})
