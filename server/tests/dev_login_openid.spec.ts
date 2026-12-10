// tests/dev_login_openid.spec.ts — dev 登录把 wx.login 的 code 当 openid 落库的根因修复
//
// 方案 §二注 / §六阶段 5 点名：清库重建只删存量，根因（一次性 code 被当持久 openid
// upsert users）不修完照样长垃圾号。本档钉住：
//   ① 一次性 code 形态与真实 openid 可区分；
//   ② 连续两次不同的 wx.login code 登录 → 复用同一账号，不新增空白号；
//   ③ 库里不残留 code 形态的 openid；
//   ④ 既有稳定测试 code（非 code 形态）行为不变。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
// Japa 引导由 ignitor-boot.ts 承担；本 spec 用 HTTP / db 直接调用，不依赖 Lucid Factory。

const { isWechatTempLoginCode, isRealOpenid, DEV_LOGIN_OPENID } = await import('../app/services/openid.js')
const { default: db } = await import('@adonisjs/lucid/services/db')

const { BASE_URL } = await import('./bootstrap.js')

async function login(code: string): Promise<{ code: number; data: { user_id: number; is_new: boolean } }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname: 'DevLogin' }),
  })
  return (await res.json()) as { code: number; data: { user_id: number; is_new: boolean } }
}

test.group('dev 登录根因 · 微信临时 code 形态判据', () => {
  test('wx.login 一次性 code（0 开头长串）→ 判为 code', () => {
    assert.equal(isWechatTempLoginCode('0c1uT' + 'A'.repeat(27)), true)
    assert.equal(isWechatTempLoginCode('0' + 'a'.repeat(31)), true)
    assert.equal(isWechatTempLoginCode('0f1pi' + '9'.repeat(27)), true)
  })

  test('真实 openid / 稳定测试标识 / 短串 / 空值 → 不判为 code', () => {
    assert.equal(isWechatTempLoginCode('o_fake_owner_001'), false, 'openid 假值不得误判为 code')
    assert.equal(isWechatTempLoginCode('japa-new-user'), false)
    assert.equal(isWechatTempLoginCode('0abc'), false, '短串不是微信 code')
    assert.equal(isWechatTempLoginCode(''), false)
    assert.equal(isWechatTempLoginCode(null), false)
    assert.equal(isWechatTempLoginCode(12345), false)
  })

  test('归一化目标 DEV_LOGIN_OPENID 不是真实微信 openid 形态', () => {
    assert.equal(isRealOpenid(DEV_LOGIN_OPENID), false)
    assert.equal(isWechatTempLoginCode(DEV_LOGIN_OPENID), false)
  })
})

test.group('dev 登录根因 · 连续登录不再长垃圾号（真实 HTTP）', () => {
  test('两次不同的 wx.login code → 同一 user_id，且不落 code 形态 openid', async () => {
    const codeA = '0' + 'A'.repeat(31)
    const codeB = '0' + 'B'.repeat(31)

    const first = await login(codeA)
    const second = await login(codeB)
    assert.equal(first.code, 0)
    assert.equal(second.code, 0)
    assert.equal(second.data.user_id, first.data.user_id, '归一化后须复用同一行账号，不得每次新建')

    const [codeRows] = await db.rawQuery(
      `SELECT COUNT(*) AS c FROM users WHERE openid IN (?, ?)`,
      [codeA, codeB],
    )
    assert.equal(Number((codeRows as Array<{ c: number }>)[0]?.c ?? -1), 0,
      '库里不得残留把一次性 code 当 openid 的垃圾行')

    const [devRows] = await db.rawQuery(
      `SELECT COUNT(*) AS c FROM users WHERE openid = ?`,
      [DEV_LOGIN_OPENID],
    )
    assert.equal(Number((devRows as Array<{ c: number }>)[0]?.c ?? -1), 1,
      '所有一次性 code 收敛到唯一一枚固定 dev 身份')
  })

  test('稳定测试 code（非 code 形态）行为不变：不同 code 仍是不同账号', async () => {
    const tag = `devcode_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
    const a = await login(`${tag}_a`)
    const b = await login(`${tag}_b`)
    assert.equal(a.code, 0)
    assert.equal(b.code, 0)
    assert.notEqual(a.data.user_id, b.data.user_id, '稳定测试标识不得被归一化')
    assert.equal(a.data.is_new, true)
    assert.equal(b.data.is_new, true)
  })

  test('真实 openid 形态的 code（降级直传）不被归一化', async () => {
    // dev 降级下直接传标准 28 位 openid 时，按真实凭据原样落库（不改其语义）
    const realOpenid = 'o' + 'Z'.repeat(27)
    const first = await login(realOpenid)
    const second = await login(realOpenid)
    assert.equal(first.code, 0)
    assert.equal(second.code, 0)
    assert.equal(second.data.user_id, first.data.user_id)
    assert.equal(second.data.is_new, false, '同一真实 openid 二次登录应 upsert')
  })
})
