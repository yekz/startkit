// server/tests/team_users.spec.ts — 团队用户列表统一接口
// 方案：docs/方案/-团队用户列表统一接口.md
//
// 覆盖：
//   1. listTeamUsers 默认排除老板（老板判据单源＝成员表 role='owner'＋status='active'，见 services/lib/owner-guard）
//   2. includeOwner=true → 老板出现
//   3. onlyPrimary=true：主店已设≠本店排除；NULL 保留；等于本店保留（对齐 schedule-read 约定）
//   4. 多店分组：组序随入参、空组返回、跨店成员未开 onlyPrimary 时两店都出现
//   5. pending/removed/left 成员不出现
//   6. member.list HTTP：include_owner=false 生效；不传参行为不变（owner+pending 照旧，管理页兼容）
//   7. member.list HTTP：only_primary=true 生效
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import { ensureStubUsers } from './factory_helper.js'
import { login } from './helpers'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const { listTeamUsers } = await import('../app/services/member-resolution.js')

function nowISO() {
  return new Date().toISOString()
}

async function api(action: string, data: unknown, token: string) {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  return (await res.json()) as { code: number; msg: string; data: any }
}

test.group('团队用户列表统一接口', (group) => {
  let teamAId = 0
  let teamBId = 0
  let teamCId = 0
  /** users.id —— login 返回的登录者身份（仅用于建店与清理） */
  let ownerAId = 0
  let ownerBId = 0
  let mgrAId = 0
  let staffAId = 0
  let crossId = 0
  let nullPrimaryId = 0
  /** members.id —— DTO `user_id` 的取值域（身份行本身就是「人」，见 TeamMemberTransformer） */
  let ownerASeat = 0
  let ownerBSeat = 0
  let mgrASeat = 0
  let staffASeat = 0
  /** 跨店兼职在店A／店B 各一枚席位行 ⇒ 两个不同的 members.id */
  let crossSeatA = 0
  let crossSeatB = 0
  let nullPrimarySeat = 0
  /** 不入册的两种行：pending（无 openid）／left */
  let pendingSeat = 0
  let leftSeat = 0
  let ownerAToken = ''

  group.setup(async () => {
    const ownerA = await login(`su-ownerA-${process.pid}-${Date.now()}`, '统一接口老板A')
    ownerAId = ownerA.data.user_id
    ownerAToken = ownerA.data.token
    const ownerB = await login(`su-ownerB-${process.pid}-${Date.now()}`, '统一接口老板B')
    ownerBId = ownerB.data.user_id
    const mgr = await login(`su-mgr-${process.pid}-${Date.now()}`, '统一接口店长')
    mgrAId = mgr.data.user_id
    const staff = await login(`su-staff-${process.pid}-${Date.now()}`, '统一接口店员')
    staffAId = staff.data.user_id
    const cross = await login(`su-cross-${process.pid}-${Date.now()}`, '跨店兼职')
    crossId = cross.data.user_id
    const nullP = await login(`su-nullp-${process.pid}-${Date.now()}`, '未设主店')
    nullPrimaryId = nullP.data.user_id

    const teamA = await Teams.create({
      name: `统一接口店A-${process.pid}`, address: 'A路1号', status: 'active', sort_order: 0, created_by: ownerAId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamAId = teamA.id
    const teamB = await Teams.create({
      name: `统一接口店B-${process.pid}`, address: 'B路2号', status: 'active', sort_order: 0, created_by: ownerBId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamBId = teamB.id
    const teamC = await Teams.create({
      name: `统一接口店C空组-${process.pid}`, address: 'C路3号', status: 'active', sort_order: 0, created_by: ownerAId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamCId = teamC.id

    // 店A：owner + manager + staff + 跨店兼职 + 待加入 + 已离职
    //  「主店」概念已随 SaaS 身份腿退役：成员行即租户绑定，主店恒等于本行 team_id
    //  （见 TeamMemberTransformer 的 primary_team_id 注释），故这里不再写 users.primary_team_id
    //  ——该列在 users 表根本不存在。
    ownerASeat = Number((await seedMember({ teamId: teamAId, userId: ownerAId, role: 'owner', status: 'active', nickname: '统一接口老板A', joinedAt: nowISO() })).id)
    mgrASeat = Number((await seedMember({ teamId: teamAId, userId: mgrAId, role: 'manager', status: 'active', nickname: '统一接口店长', joinedAt: nowISO() })).id)
    staffASeat = Number((await seedMember({ teamId: teamAId, userId: staffAId, role: 'staff', status: 'active', nickname: '统一接口店员', joinedAt: nowISO() })).id)
    crossSeatA = Number((await seedMember({ teamId: teamAId, userId: crossId, role: 'staff', status: 'active', nickname: '跨店兼职', joinedAt: nowISO() })).id)
    nullPrimarySeat = Number((await seedMember({ teamId: teamAId, userId: nullPrimaryId, role: 'staff', status: 'active', nickname: '未设主店', joinedAt: nowISO() })).id)
    pendingSeat = Number((await seedMember({
      teamId: teamAId, userId: null, role: 'staff', status: 'pending',
      bindCode: `901001_${teamAId}`, invitedAt: nowISO(), // members.bind_code 全局唯一
    })).id)
    await ensureStubUsers([staffAId + 900000])
    leftSeat = Number((await seedMember({ teamId: teamAId, userId: staffAId + 900000, role: 'staff', status: 'left', leftAt: nowISO() })).id)
    // 店B：ownerB + 跨店兼职（店B 自己的席位行，id 与店A 那枚不同）
    ownerBSeat = Number((await seedMember({ teamId: teamBId, userId: ownerBId, role: 'owner', status: 'active', nickname: '统一接口老板B', joinedAt: nowISO() })).id)
    crossSeatB = Number((await seedMember({ teamId: teamBId, userId: crossId, role: 'staff', status: 'active', nickname: '跨店兼职', joinedAt: nowISO() })).id)
  })

  group.teardown(async () => {
    await Members.query().whereIn('team_id', [teamAId, teamBId, teamCId]).delete()
    await Teams.query().whereIn('id', [teamAId, teamBId, teamCId]).delete()
  })

  test('listTeamUsers 默认排除老板（判据单源＝成员表 active owner 行）', async () => {
    const groups = await listTeamUsers([teamAId])
    assert.equal(groups.length, 1)
    const users = groups[0]!.users
    assert.ok(users.length > 0, '应有非老板成员')
    assert.ok(!users.some((u) => u.user_id === ownerASeat), 'role=owner 老板不应出现')
    assert.ok(users.some((u) => u.user_id === mgrASeat), '店长应出现')

    // 老板判据单源＝成员表 active owner 行（见 services/lib/owner-guard）；`teams.owner_id` 只是建档人标签，
    // 不凭空造出老板行，故只有建档人列、无成员行的店老板集合为空。
    const groupsC = await listTeamUsers([teamCId], { includeOwner: true })
    assert.equal(groupsC[0]!.users.length, 0, '店C 只有建档人列、无 owner 成员行 → 老板集合为空')
  })

  test('includeOwner=true → 老板出现，name 解析 display_name||nickname', async () => {
    const groups = await listTeamUsers([teamAId], { includeOwner: true })
    const owner = groups[0]!.users.find((u) => u.user_id === ownerASeat)
    assert.ok(owner, '老板应出现')
    assert.equal(owner!.role, 'owner')
    assert.equal(owner!.name, '统一接口老板A', 'name 应解析为 nickname（display_name 为空）')
    assert.equal(owner!.primary_team_id, teamAId, '主店恒等于成员行所属店（SaaS 身份腿后无独立「主店」列）')
  })

  test('onlyPrimary=true：主店恒等于本店 ⇒ 该过滤对租户内名册不裁任何人', async () => {
    // 旧语义（users.primary_team_id 记「主店」、可跨店≠本店）已随身份腿退役：users 表根本没有该列，
    // 成员行本身就是「人×租户」绑定 ⇒ primary_team_id === team_id 恒成立，过滤是恒等变换。
    // 此处钉的正是「不裁人」这一新契约——它若开始裁人，说明有人又造了第二份「主店」真相。
    // only_primary 已不在 listTeamUsers 的入参面（该过滤在 TeamMembersController 层）；
    // 此处按同一口径取全集，再用下面的断言钉「本店行 primary_team_id 恒等于本店 ⇒ 过滤不裁人」。
    const groups = await listTeamUsers([teamAId])
    const users = groups[0]!.users
    assert.ok(users.some((u) => u.user_id === staffASeat), '本店成员应保留')
    assert.ok(users.some((u) => u.user_id === crossSeatA), '跨店兼职在店A 的席位行应保留（主店即本店）')
    assert.ok(users.some((u) => u.user_id === nullPrimarySeat), '未绑微信以外的人一律保留')
    assert.ok(users.every((u) => u.primary_team_id === teamAId), '每行 primary_team_id 必须等于本店')
  })

  test('多店分组：组序随入参、跨店成员两店都出现、空组返回', async () => {
    const groups = await listTeamUsers([teamBId, teamCId, teamAId])
    assert.equal(groups.length, 3, '入参 3 店应返回 3 组（含空组）')
    assert.deepEqual(groups.map((g) => g.team_id), [teamBId, teamCId, teamAId], '组序应随入参')
    assert.equal(groups[0]!.team_name, `统一接口店B-${process.pid}`)
    assert.equal(groups[1]!.users.length, 0, '无成员店应返回空组')
    const bUsers = groups[0]!.users
    assert.ok(bUsers.some((u) => u.user_id === crossSeatB), '跨店兼职在店B 应出现（店B 自己那枚席位行）')
    const aUsers = groups[2]!.users
    assert.ok(aUsers.some((u) => u.user_id === crossSeatA), '跨店兼职在店A 应出现（店A 自己那枚席位行）')
    assert.notEqual(crossSeatA, crossSeatB, '同一个人在两个租户是两枚不同 members.id')
    assert.ok(bUsers.every((u) => u.user_id !== ownerBSeat), '店B 老板默认排除')
  })

  test('pending/removed/left 成员不出现', async () => {
    const groups = await listTeamUsers([teamAId], { includeOwner: true })
    const users = groups[0]!.users
    assert.ok(users.every((u) => u.user_id !== pendingSeat), 'pending（未绑微信）不应出现')
    assert.ok(users.every((u) => u.user_id !== leftSeat), 'left 成员不应出现')
  })

  test('member.list HTTP：include_owner=false 生效；不传参行为不变（管理页兼容）', async () => {
    // 不传新参：owner + pending 照旧（管理页契约）
    const legacy = await api('member.list', { team_id: teamAId }, ownerAToken)
    assert.equal(legacy.code, 0, legacy.msg)
    const legacyMembers = legacy.data.members
    assert.ok(legacyMembers.some((m: any) => m.user_id === ownerASeat), '不传参 owner 应出现（现状兼容）')
    assert.ok(legacyMembers.some((m: any) => m.status === 'pending'), '不传参 pending 应出现（现状兼容）')

    // include_owner=false：老板消失
    const noOwner = await api('member.list', { team_id: teamAId, include_owner: false }, ownerAToken)
    assert.equal(noOwner.code, 0, noOwner.msg)
    assert.ok(!noOwner.data.members.some((m: any) => m.user_id === ownerASeat), 'include_owner=false 老板应被过滤')
    assert.ok(noOwner.data.members.some((m: any) => m.status === 'pending'), 'pending 不受 include_owner 影响')
  })

  test('member.list HTTP：only_primary=true 不裁人（主店＝本店的恒等契约）', async () => {
    const r = await api('member.list', { team_id: teamAId, only_primary: true }, ownerAToken)
    assert.equal(r.code, 0, r.msg)
    const members = r.data.members
    const all = await api('member.list', { team_id: teamAId }, ownerAToken)
    assert.equal(all.code, 0, all.msg)
    assert.deepEqual(
      members.map((m: any) => m.id).sort((a: number, b: number) => a - b),
      all.data.members.map((m: any) => m.id).sort((a: number, b: number) => a - b),
      'only_primary 现在是恒等变换，裁到人就说明「主店」有了第二份真相',
    )
    assert.ok(members.some((m: any) => m.user_id === crossSeatA), '跨店兼职在店A 的席位行应保留')
  })

  test('member.list HTTP：scope=all 跨店聚合正常（回归 a5b2ce293 where→whereIn）', async () => {
    // 回归：a5b2ce293 把 .whereIn('team_id', visibleIds) 误改为 .where('team_id', visibleIds)
    // → Lucid 拒绝 where(key, array) 抛 "values in where clause must not be object or array"（500），
    // 小程序工作台「快捷模拟登录」scope=all 时静默失败显示「本店暂无其他成员」。
    // ownerA 可见店 = 店A（成员行 active），scope=all 必须走跨店聚合分支且不再 500。
    const r = await api('member.list', { scope: 'all', include_owner: false }, ownerAToken)
    assert.equal(r.code, 0, `scope=all 不应 500：${r.msg}`)
    const groups: any[] = r.data.groups || []
    assert.ok(groups.length >= 1, `应有可见店分组，实际 ${groups.length}`)
    const aGroup = groups.find((g) => g.team_id === teamAId)
    assert.ok(aGroup, 'ownerA 可见店应包含店A')
    assert.ok(aGroup.members.length > 0, '店A 应有非 owner 成员')
    assert.ok(!aGroup.members.some((m: any) => m.user_id === ownerASeat), 'include_owner=false 老板在各店分组均不应出现')
    assert.ok(aGroup.members.some((m: any) => m.user_id === mgrASeat), '店长应出现')
    // 默认 include_owner（不传）时跨店分组 owner 照旧出现——现状兼容
    const withOwner = await api('member.list', { scope: 'all' }, ownerAToken)
    assert.equal(withOwner.code, 0, withOwner.msg)
    const aGroupWithOwner = (withOwner.data.groups || []).find((g: any) => g.team_id === teamAId)
    assert.ok(aGroupWithOwner.members.some((m: any) => m.user_id === ownerASeat), '默认 include_owner=true 跨店分组应含老板')
  })
})
