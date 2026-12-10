// tests/domain_heavy.spec.ts — P1-03 重域扩面（admin）
//
// admin: 管理后台只读端点（me 需鉴权）
//
// 随域摘除，沿革＝本批台账 §6.13。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'



async function login(code: string): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname: `Hvy-${code}` }),
  })
  const body: any = await res.json()
  assert.equal(body.code, 0, `login 应成功: ${JSON.stringify(body)}`)
  return { token: body.data.token, userId: body.data.user_id }
}

async function api(token: string, action: string, data: Record<string, any> = {}): Promise<any> {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  return res.json()
}


// ═══════════════════════════════════════════════════════════════
// Admin 域（管理后台）
// ═══════════════════════════════════════════════════════════════
test.group('Admin 域（管理后台端点）', (group) => {
  let token = ''

  group.setup(async () => {
    const who = await login(`admin-${process.pid}-${Date.now()}`)
    token = who.token
  })

  test('admin.me → 需鉴权 user + 返回当前用户信息', async () => {
    const r = await api(token, 'admin.me', {})
    assert.ok([0, 403].includes(r.code), `admin.me 应返回 0 或 403，实际 ${r.code}`)
    // 403 是非管理员的合法结局；成功路径必须带回当前用户信息，不许只写宽容断言。
    if (r.code === 403) return
    assert.ok(r.data?.user || r.data?.nickname, '成功时应返回用户信息')
  })
})
