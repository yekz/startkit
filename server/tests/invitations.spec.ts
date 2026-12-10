// tests/invitations.spec.ts — 邀请链路四枚 action
//
// 覆盖：
//   ① invitation.create 正常（6 位码、pending、落库）＋同店同角色复用
//   ② invitation.create 越权（非 member.manage 的 staff → 403）
//   ③ invitation.create 角色枚举（owner 不可邀 → 400）
//   ④ invitation.list 正常（pending 集合）＋过期行惰性翻 expired
//   ⑤ invitation.revoke 正常（pending → revoked；二次撤销 400）
//   ⑥ invitation.accept 正常（成员行建立、码置 accepted）
//   ⑦ invitation.accept 已用码 / 已撤销码 / 格式错 / 不存在
//   ⑧ invitation.accept 过期码（400）
//   ⑨ invitation.accept 已是成员（already_member，不消耗码）
//
// 说明：本档同时是 ARCH-19 对这四枚 action 的「Japa 真 dispatch」覆盖证据。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'
import { ERROR_CODES } from '../app/services/util.js'
import { seedMember } from './fixtures/member-seed.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const Invitations = (await import('../app/models/Invitations.js')).default

async function apiPost(action: string, data: Record<string, unknown> = {}, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action, data }),
  })
  const body = await res.json().catch(() => null) as any
  return { status: res.status, body }
}

async function login(code: string, nickname: string) {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname }),
  })
  const body = await res.json() as any
  return { userId: body.data?.user_id as number, token: body.data?.token as string }
}

test.group('invitation.* · 邀请链路', (group) => {
  let ownerToken = ''
  let staffToken = ''
  let outsiderToken = ''
  let outsiderUserId = 0
  let secondOutsiderToken = ''
  let teamId = 0

  group.setup(async () => {
    const tag = `${process.pid}_${Date.now()}`
    const owner = await login(`inv_owner_${tag}`, '邀请老板')
    const staff = await login(`inv_staff_${tag}`, '邀请店员')
    const outsider = await login(`inv_outsider_${tag}`, '受邀人')
    const outsider2 = await login(`inv_outsider2_${tag}`, '受邀人二')
    ownerToken = owner.token
    staffToken = staff.token
    outsiderToken = outsider.token
    outsiderUserId = outsider.userId
    secondOutsiderToken = outsider2.token

    const s = await Teams.create({ name: `邀请店_${tag}`, status: 'active' } as any)
    teamId = s.id
    await seedMember({ teamId, userId: owner.userId, role: 'owner', status: 'active' })
    await seedMember({ teamId, userId: staff.userId, role: 'staff', status: 'active' })
  })

  test('① invitation.create：owner 出 6 位码，pending 落库；同店同角色复用', async () => {
    const first = await apiPost('invitation.create', { team_id: teamId, role: 'staff', nickname_hint: '小王' }, ownerToken)
    assert.equal(first.status, 200)
    assert.equal(first.body.code, 0, `owner 应可发邀请：${JSON.stringify(first.body)}`)
    const inv = first.body.data.invitation
    assert.match(String(inv.code), /^\d{6}$/, '码须为 6 位数字')
    assert.equal(inv.status, 'pending')
    assert.equal(inv.role, 'staff')
    assert.equal(inv.nickname_hint, '小王')
    assert.ok(inv.expires_at, '须带过期时刻')

    const row = await Invitations.find(inv.id)
    assert.ok(row, '邀请行须落库')
    assert.equal(row!.status, 'pending')
    assert.equal(Number(row!.team_id), teamId)

    const second = await apiPost('invitation.create', { team_id: teamId, role: 'staff' }, ownerToken)
    assert.equal(second.body.code, 0)
    assert.equal(second.body.data.reused, true, '同店同角色应复用 pending 行')
    assert.equal(second.body.data.invitation.code, inv.code, '复用不应换码')
  })

  test('② invitation.create：staff（无 member.manage）→ 403', async () => {
    const { status, body } = await apiPost('invitation.create', { team_id: teamId, role: 'staff' }, staffToken)
    assert.equal(status, 200, '业务失败仍走 HTTP 200 包络')
    assert.equal(body.code, ERROR_CODES.forbidden, `staff 越权应 403：${JSON.stringify(body)}`)
  })

  test('③ invitation.create：owner 角色不可被邀请 → 400', async () => {
    const { body } = await apiPost('invitation.create', { team_id: teamId, role: 'owner' }, ownerToken)
    assert.equal(body.code, ERROR_CODES.badRequest, `owner 角色应被 schema 拒：${JSON.stringify(body)}`)
  })

  test('④ invitation.list：owner 可读 pending；过期行惰性翻 expired', async () => {
    const created = await apiPost('invitation.create', { team_id: teamId, role: 'staff' }, ownerToken)
    const invId = created.body.data.invitation.id

    const list = await apiPost('invitation.list', { team_id: teamId }, ownerToken)
    assert.equal(list.body.code, 0, `owner 应可列邀请：${JSON.stringify(list.body)}`)
    const codes = (list.body.data.invitations as any[]).map(i => i.id)
    assert.ok(codes.includes(invId), '列表须含刚创建的邀请')

    // 造一条过期行，list 读前应把它翻成 expired
    const expired = await Invitations.create({
      team_id: teamId,
      code: '000001',
      role_id: (await Invitations.find(invId))!.role_id,
      status: 'pending',
      expires_at: '2020-01-01 00:00:00',
      created_at: '2020-01-01 00:00:00',
    } as any)
    const after = await apiPost('invitation.list', { team_id: teamId, status: 'pending' }, ownerToken)
    const ids = (after.body.data.invitations as any[]).map(i => i.id)
    assert.ok(!ids.includes(expired.id), '过期行不应再出现在 pending 列表')
    assert.equal((await Invitations.find(expired.id))!.status, 'expired', '过期行须被翻成 expired')

    const staffList = await apiPost('invitation.list', { team_id: teamId }, staffToken)
    assert.equal(staffList.body.code, ERROR_CODES.forbidden, 'staff 列邀请应 403')
  })

  test('⑤ invitation.revoke：pending → revoked；二次撤销 400', async () => {
    const created = await apiPost('invitation.create', { team_id: teamId, role: 'staff' }, ownerToken)
    const invId = created.body.data.invitation.id

    const revoke = await apiPost('invitation.revoke', { team_id: teamId, invitation_id: invId }, ownerToken)
    assert.equal(revoke.body.code, 0, `owner 应可撤销：${JSON.stringify(revoke.body)}`)
    assert.equal(revoke.body.data.status, 'revoked')
    assert.equal((await Invitations.find(invId))!.status, 'revoked', '撤销须落库')

    const again = await apiPost('invitation.revoke', { team_id: teamId, invitation_id: invId }, ownerToken)
    assert.equal(again.body.code, ERROR_CODES.badRequest, '非 pending 不可撤销')

    const staffRevoke = await apiPost('invitation.revoke', { team_id: teamId, invitation_id: invId }, staffToken)
    assert.equal(staffRevoke.body.code, ERROR_CODES.forbidden, 'staff 撤销应 403')
  })

  test('⑥ invitation.accept：持码人入伙，成员行建立，码置 accepted', async () => {
    const created = await apiPost('invitation.create', { team_id: teamId, role: 'staff' }, ownerToken)
    const invId = created.body.data.invitation.id
    const code = created.body.data.invitation.code

    const accept = await apiPost('invitation.accept', { code }, outsiderToken)
    assert.equal(accept.body.code, 0, `持码人应可接受：${JSON.stringify(accept.body)}`)
    assert.equal(accept.body.data.team_id, teamId)
    assert.equal(accept.body.data.already_member, false)

    const member = await Members.find(accept.body.data.member_id)
    assert.ok(member, '成员行须建立')
    assert.equal(member!.status, 'active')
    assert.equal(Number(member!.team_id), teamId)

    const inv = await Invitations.find(invId)
    assert.equal(inv!.status, 'accepted')
    assert.equal(Number(inv!.accepted_member_id), accept.body.data.member_id)
    assert.ok(inv!.accepted_at, '须记接受时刻')
  })

  test('⑦ invitation.accept：已用 / 已撤销 / 格式错 / 不存在', async () => {
    const created = await apiPost('invitation.create', { team_id: teamId, role: 'staff' }, ownerToken)
    const code = created.body.data.invitation.code

    const ok = await apiPost('invitation.accept', { code }, secondOutsiderToken)
    assert.equal(ok.body.code, 0, '首次接受应成功')
    const used = await apiPost('invitation.accept', { code }, secondOutsiderToken)
    assert.equal(used.body.code, ERROR_CODES.badRequest, '已用码应 400')

    const rev = await apiPost('invitation.create', { team_id: teamId, role: 'manager' }, ownerToken)
    await apiPost('invitation.revoke', { team_id: teamId, invitation_id: rev.body.data.invitation.id }, ownerToken)
    const revoked = await apiPost('invitation.accept', { code: rev.body.data.invitation.code }, secondOutsiderToken)
    assert.equal(revoked.body.code, ERROR_CODES.badRequest, '已撤销码应 400')

    const badFormat = await apiPost('invitation.accept', { code: 'abc' }, secondOutsiderToken)
    assert.equal(badFormat.body.code, ERROR_CODES.badRequest, '格式错应 400')

    const missing = await apiPost('invitation.accept', { code: '999999' }, secondOutsiderToken)
    assert.equal(missing.body.code, ERROR_CODES.notFound, '不存在应 404')
  })

  test('⑧ invitation.accept：过期码 400 且行翻 expired', async () => {
    const row = await Invitations.create({
      team_id: teamId,
      code: '000002',
      role_id: (await Invitations.query().where('team_id', teamId).first())!.role_id,
      status: 'pending',
      expires_at: '2020-01-01 00:00:00',
      created_at: '2020-01-01 00:00:00',
    } as any)
    const { body } = await apiPost('invitation.accept', { code: row.code }, secondOutsiderToken)
    assert.equal(body.code, ERROR_CODES.badRequest, `过期码应 400：${JSON.stringify(body)}`)
    assert.equal((await Invitations.find(row.id))!.status, 'expired')
  })

  test('⑨ invitation.accept：已是成员 → already_member，不消耗码', async () => {
    const created = await apiPost('invitation.create', { team_id: teamId, role: 'manager' }, ownerToken)
    const invId = created.body.data.invitation.id
    const code = created.body.data.invitation.code

    // outsider 在 ⑥ 已入伙（staff），再用新码接受应回 already_member
    const { body } = await apiPost('invitation.accept', { code }, outsiderToken)
    assert.equal(body.code, 0, `已是成员应正常返回：${JSON.stringify(body)}`)
    assert.equal(body.data.already_member, true)
    assert.equal(body.data.role, 'staff', '已有成员行角色不变')
    assert.equal((await Invitations.find(invId))!.status, 'pending', '已是成员不消耗码')
    assert.ok(outsiderUserId > 0)
  })
})
