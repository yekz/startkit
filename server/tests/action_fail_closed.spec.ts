// tests/action_fail_closed.spec.ts — U-P0-01 红线：ACTION_META 零登记名必须 fail-closed
//
// 背景（docs/方案/-U-P0-01-action-meta-fail-closed方案.md，候选 A）：
//   `checkActionAuth` 原对查无 ACTION_META 的 action 直接 return 跳过鉴权（fail-open），
//   而分发协议「显式映射 > 前缀+导出函数名约定」使每个 Controller 导出函数都构成
//   免鉴权别名入口（实测可达 402 / 登记 319 / 零 META 110，匿名可写库）。
// 修复口径：零 META → 404（文案与「action 不存在」同款，不给差分信息）；
//   已登记名（含 auth:[] 公开族）行为完全不变。
// 红线：修复前 T1/T1b 红（当前 fail-open 打到业务层）；把 `throw` 改回 `return` T1 必红。
import { test } from '@japa/runner'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const nowISO = () => new Date().toISOString()

async function api(token: string | null, action: string, data: Record<string, unknown> = {}) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST', headers, body: JSON.stringify({ action, data }),
  })
  return (await res.json()) as { code: number; msg: string; data: any }
}

async function loginAs(code: string, nickname = '') {
  const r = await api(null, 'auth.login', { code, nickname })
  if (r.code !== 0 || !r.data?.token) throw new Error(`登录失败: ${JSON.stringify(r)}`)
  return r.data as { user_id: number; token: string }
}

test.group('U-P0-01 checkActionAuth fail-closed（零 META 别名 404）', () => {

  test('T1b 匿名打零 META 别名 client.errorReport → 404（规范名 client.error.report 不受伤）', async ({ assert: a }) => {
    const alias = await api(null, 'client.errorReport', { message: 'probe' })
    a.equal(alias.code, 404)
    // 对照：孪生规范名已登记 auth:[]，行为不变（不得被 fail-closed 误封）
    const canonical = await api(null, 'client.error.report', { message: 'probe' })
    a.equal(canonical.code, 0, `已登记公开名应正常，实际: ${canonical.msg}`)
  })

  test('T2 对照：已登记名 task.list 无 token → 仍 401（只封未知名，鉴权链不回退）', async ({ assert: a }) => {
    const r = await api(null, 'task.list', { team_id: 1 })
    a.equal(r.code, 401, `已登记 user 族匿名应仍被 requireUser 拦为 401，实际: ${r.code} ${r.msg}`)
  })

  test('T3 公开族 auth:[] 行为不变：auth.login 动作通道登录成功', async ({ assert: a }) => {
    const r = await api(null, 'auth.login', { code: 'code_fc_login', nickname: '公开族' })
    a.equal(r.code, 0, `auth:[] 登记名不得被 fail-closed 波及，实际: ${r.msg}`)
    a.ok(r.data?.token)
  })

  test('T4 规范名带权全链不回退：owner 走 task.list 查询成功', async ({ assert: a }) => {
    const owner = await loginAs('code_fc_owner')
    const team = await Teams.create({
      name: 'fail-closed 回归店', address: '测试', status: 'active', sort_order: 0,
      created_by: owner.user_id, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    // 老板判据单源＝成员表 active owner 行（建店链路的真实形态，见 services/lib/owner-guard）
    await seedMember({
      teamId: team.id, userId: owner.user_id, role: 'owner', status: 'active', joinedAt: nowISO(),
    })
    const r = await api(owner.token, 'task.list', { team_id: team.id })
    a.equal(r.code, 0, `显式映射规范名全链应正常，实际: ${r.msg}`)
  })
})
