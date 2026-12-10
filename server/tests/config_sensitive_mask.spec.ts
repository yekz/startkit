// tests/config_sensitive_mask.spec.ts — U-P0-08 敏感配置收口 红线
// 缺陷本尊：admin.configList 用 key 名正则 /(secret|api_key|token|password|webhook|
//   signature|private_key)/i 猜敏感——实测对 41 个 canon 键只覆盖 4 个，漏掉
//   `system.invite_code`（canon 原文描述「输入后可直接以叶子烟身份登录」）。且该 action 鉴权为
//   `auth: ['user']`（仅要求登录）→ **任意店员**可读到邀请口令明文，再用公开的 auth.inviteLogin
//   （auth: []）换取 user_id=6（老板）的登录态 —— 完整提权链。
// 修法：① 敏感判定改 canon 显式 `sensitive: true`（唯一 SSOT，经生成物透传）；
//   ② admin.configList 鉴权收紧为与写侧同门槛（backup.manage = 老板专属）；
//   ③ current 与 default 一并脱敏（旧实现只脱 current）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const { CONFIG_KEYS } = await import('../app/services/lib/canon-config.generated.js')
const { configSet } = await import('../app/services/ConfigService.js')

const nowISO = () => new Date().toISOString()

async function login(code: string): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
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

/** 自建 team + owner member → 该用户获得 backup.manage（老板专属权限点） */
async function createOwner(codePrefix: string) {
  const who = await login(`${codePrefix}-${process.pid}-${Date.now()}`)
  const team = await Teams.create({
    name: `${codePrefix}测试店`, address: '测试路1号', status: 'active', sort_order: 0, created_by: who.userId, version: 1,
    created_at: nowISO(), updated_at: nowISO(),
  })
  await seedMember({
    teamId: team.id, userId: who.userId, role: 'owner', status: 'active', joinedAt: nowISO(),
  })
  return who
}

const PLAINTEXT_INVITE = 'SYT-INV-9f3a'
const PLAINTEXT_SECRET = 'APPSECRET-PLAINTEXT-PROBE-7b21'

test.group('配置回显脱敏与鉴权（U-P0-08）', (group) => {
  // 探针写入的明文值用完即还原，避免污染其他 spec（如 auth.inviteLogin 依赖空串=禁用）
  group.teardown(async () => {
    await configSet('system.invite_code', '', null).catch(() => null)
    await configSet('wechat.app_secret', '', null).catch(() => null)
  })

  test('canon 敏感键集合 == 预期 5 个（防漏标/误标漂移）', () => {
    const sensitive = CONFIG_KEYS.filter((k: any) => k.sensitive === true).map((k: any) => k.key).sort()
    assert.deepEqual(sensitive, [
      'ai.qwen_api_key',
      'feishu.alert_webhook',
      'feishu.app_secret',
      'system.invite_code',
      'wechat.app_secret',
    ], '敏感键清单是脱敏判定的唯一事实源，增删必须是有意为之')
    // 反向：AppID 本身公开（随小程序包分发），不得被标为敏感而误伤运维可读性
    assert.ok(!sensitive.includes('wechat.app_id'))
    assert.ok(!sensitive.includes('feishu.app_id'))
  })

  test('红线：普通登录用户（非老板）调 admin.configList → 403（旧实现返回 200 + 明文口令）', async () => {
    const { token } = await login(`cfg-nonowner-${Date.now()}`)
    const res = await api(token, 'admin.configList', {})
    assert.equal(res.code, 403,
      `非 owner 必须被拒（旧实现 auth:['user'] 放行任意登录用户）。实际: ${JSON.stringify(res)}`)
  })

  test('红线：老板调用时凭据键的 current 已脱敏，响应体不含明文', async () => {
    await configSet('system.invite_code', PLAINTEXT_INVITE, null)
    await configSet('wechat.app_secret', PLAINTEXT_SECRET, null)

    const owner = await createOwner('cfg-owner')
    const res = await api(owner.token, 'admin.configList', {})
    assert.equal(res.code, 0, `老板应可读配置: ${JSON.stringify(res)}`)

    const raw = JSON.stringify(res)
    assert.ok(!raw.includes(PLAINTEXT_INVITE), '响应体不得含邀请口令明文（提权链的第一环）')
    assert.ok(!raw.includes(PLAINTEXT_SECRET), '响应体不得含 AppSecret 明文')

    const list = res.data.configs as any[]
    const invite = list.find((c) => c.key === 'system.invite_code')
    assert.ok(invite, '应返回 system.invite_code 条目')
    assert.equal(invite.is_sensitive, true,
      'is_sensitive 必须来自 canon 标记（旧实现用 key 名正则，invite_code 不匹配任何关键词 → false）')
    assert.equal(invite.current, '***',
      `短口令（<= 16 位）必须全掩；实际 ${JSON.stringify(invite.current)}`)
    assert.equal(invite.default, '', 'canon 默认空串经掩码后仍是空串（掩码不得把空值变成 ***）')
  })

  test('非敏感键不受影响：数值/字符串原样返回（避免误伤配置页）', async () => {
    const owner = await createOwner('cfg-owner2')
    const res = await api(owner.token, 'admin.configList', {})
    assert.equal(res.code, 0)

    const list = res.data.configs as any[]
    const throttle = list.find((c) => c.key === 'approval.remind_throttle_ms')
    assert.ok(throttle, '应返回 approval.remind_throttle_ms 条目')
    assert.equal(throttle.is_sensitive, false)
    assert.equal(Number(throttle.current), 3600000, '非敏感数值须原样透传（admin-web 输入框依赖它）')
  })

  test('掩码不泄漏后缀：长凭据保留前 4 位，绝不含尾部原文', async () => {
    const longSecret = 'abcdefghijklmnopqrstuvwxyz0123456789'
    try {
      await configSet('wechat.app_secret', longSecret, null)

      const owner = await createOwner('cfg-owner3')
      const res = await api(owner.token, 'admin.configList', {})
      const item = (res.data.configs as any[]).find((c) => c.key === 'wechat.app_secret')
      assert.equal(item.current, 'abcd***6789',
        '长凭据沿用既有「前 4 + *** + 后 4」展示口径（便于运维确认配的是哪一把）')
      assert.ok(!item.current.includes(longSecret), '掩码不得等于原文')
    } finally {
      // 用例内即时还原：wechat.app_secret 若残留真实形态值，可能让其他 spec 的微信链路真发请求
      await configSet('wechat.app_secret', '', null).catch(() => null)
    }
  })
})
