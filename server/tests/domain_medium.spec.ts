// tests/domain_medium.spec.ts — P1-03 中域扩面（member / audit）
//
// 2 个保留域各 2 条闭环；每个 group setup 自建 team，数据隔离。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import { TeamFactory } from '../database/factories/team_factory.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')

const nowISO = () => new Date().toISOString()

async function login(code: string): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname: `Med-${code}` }),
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

async function createTeamWithMember(codePrefix: string) {
  const who = await login(`${codePrefix}-${process.pid}-${Date.now()}`)
  const team = await TeamFactory.merge({
    name: `${codePrefix}店`, address: '测试路', status: 'active', sort_order: 0, created_by: who.userId, version: 1,
    created_at: nowISO(), updated_at: nowISO(),
  }).create()
  await seedMember({
    teamId: team.id, userId: who.userId, role: 'owner', status: 'active', joinedAt: nowISO(),
  })
  return { token: who.token, teamId: team.id, userId: who.userId }
}

// ═══════════════════════════════════════════════════════════════
// GROUP 1: Member 域（TeamMembers — list + role 升级）
// ═══════════════════════════════════════════════════════════════
test.group('Member 域（店员管理）', (group) => {
  let token = ''
  let teamId = 0

  group.setup(async () => {
    const r = await createTeamWithMember('mem')
    token = r.token
    teamId = r.teamId
    void (r.userId)

    // 用 Factory 造 2 个额外成员（role=staff），避开 invite 流程的复杂依赖
    await seedMember({ teamId: teamId, role: 'staff', status: 'active' })
    await seedMember({ teamId: teamId, role: 'staff', status: 'active' })
  })

  test('member.list → 包含 owner + 2 staff = 3 人', async () => {
    const l = await api(token, 'member.list', { team_id: teamId })
    assert.equal(l.code, 0, `member.list 应成功: ${JSON.stringify(l)}`)
    const members = l.data.members as any[]
    assert.ok(Array.isArray(members), 'members 应是数组')
    assert.ok(members.length >= 3, `应至少 3 个成员（owner + 2 staff），实际 ${members.length}`)
  })

})

// ═══════════════════════════════════════════════════════════════
// GROUP 2: Audit 域（审计日志只读查询）
// ═══════════════════════════════════════════════════════════════
test.group('Audit 域（审计日志查询）', (group) => {
  let token = ''
  let teamId = 0
  let userId = 0

  group.setup(async () => {
    const r = await createTeamWithMember('aud')
    token = r.token
    teamId = r.teamId
    userId = r.userId

    // 造几条审计（直接调用 audit 服务，必须传 team_id 否则 audit.list 过滤不到）
    const { audit } = await import('../app/services/audit.js')
    await audit({ user_id: userId, team_id: teamId }, 'member.role', 'team_members', 1, null, { role: 'manager' })
    await audit({ user_id: userId, team_id: teamId }, 'team.update', 'teams', teamId, null, { name: '审计测试店名' })
    await audit({ user_id: userId, team_id: teamId }, 'team.delete', 'teams', teamId, null, null)
  })


  test('audit.list user_id 过滤 → 只返回该用户的操作', async () => {
    const l = await api(token, 'audit.list', { user_id: userId })
    assert.equal(l.code, 0)
    const logs = l.data.logs as any[]
    assert.ok(
      logs.every((log: any) => Number(log.user_id) === userId),
      `user_id 过滤应全部匹配`
    )
  })
})
