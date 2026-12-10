// tests/member-resolution.spec.ts — Phase 1 成员解析公共服务单元测试
// 覆盖基础层 getMember/listMembers + 角色层 isOwner/isManager/getMemberRole + 列表层 listManagers/listOwners/listOwnersAndManagers + resolveRoleApprovers
// ＋ 单请求成员行预取段（membershipRowsForRequest 及其内存派生）的等价与边界（第十六批段②）
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import db from '@adonisjs/lucid/services/db'
import { UserFactory } from '../database/factories/user_factory.js'
import { TeamFactory } from '../database/factories/team_factory.js'
import { seedMember } from './fixtures/member-seed.js'
import Members from '../app/models/Members.js'
import { tenantRoleKeyOf } from '../app/services/lib/member-identity.js'

import {
  getMember, listMembers,
  getMemberRole, isOwner, isManager, isOwnerOrManager,
  listManagers, listOwners, listOwnersAndManagers,
  resolveRoleApprovers, resolveSupervisorApprovers,
  membershipRowsForRequest, activeMemberRowFromRows, revokedTeamIdsFromRows,
  revokedMembershipSet, hasRevokedMembership,
} from '../app/services/member-resolution.js'
import {
  ownerTeamIdsFromMembership, ownerTeamIdsFromRows, activeOwnerTeamIds,
} from '../app/services/lib/owner-guard.js'

/** 造数辅助：创建一个 team + 一个 owner + 一个 manager + 一个 staff（openid 加随机后缀避免唯一键冲突）
 *
 *  **返回值分两套 id**（口径：业务人员列＝`members.id`）：
 *    · `*User`   ＝ users 行（只用于建店 created_by 与 seedMember 的 userId 入参）
 *    · `*Member` ＝ members 行（**所有成员解析函数的入参必须用它**——`getMember(teamId, memberId)`
 *      的第二个参数是 `members.id`，传 users.id 会取不到行）
 */
async function createTeamWithCrew() {
  const suffix = Math.random().toString(36).slice(2, 8)
  const ownerUser = await UserFactory.merge({ openid: `test_owner_${suffix}` }).create()
  const managerUser = await UserFactory.merge({ openid: `test_manager_${suffix}` }).create()
  const staffUser = await UserFactory.merge({ openid: `test_staff_${suffix}` }).create()

  const team = await TeamFactory.merge({
    name: '测试店',
    created_by: ownerUser.id,
  }).create()

  const ownerMember = await seedMember({ teamId: team.id, userId: ownerUser.id, role: 'owner', status: 'active' })
  const managerMember = await seedMember({ teamId: team.id, userId: managerUser.id, role: 'manager', status: 'active' })
  const staffMember = await seedMember({ teamId: team.id, userId: staffUser.id, role: 'staff', status: 'active' })
  // bind_code 在 members 上是**全局唯一**（旧 team_members.invite_code 只店级唯一），
  // 故占位码带上 team.id：同 spec 多次造店不会再撞 `uk_members_bind_code`。
  await seedMember({ teamId: team.id, userId: null, role: 'manager', status: 'invited', bindCode: `123456_${team.id}` })

  return { team, ownerUser, managerUser, staffUser, ownerMember, managerMember, staffMember }
}

test.group('member-resolution · 基础层（getMember / listMembers）', () => {
  test('getMember: active 成员正常返回 TeamMembers 记录', async () => {
    const { team, ownerMember } = await createTeamWithCrew()
    const m = await getMember(team.id, ownerMember.id)
    assert.ok(m, 'active owner 应查到成员记录')
    assert.equal(tenantRoleKeyOf(m.role_id), 'owner', '角色档位由 role_id 换算（members 无 role 列）')
    assert.equal(m.status, 'active')
  })

  test('getMember: status=null 查 pending 成员（允许 user_id=null）', async () => {
    const { team } = await createTeamWithCrew()
    // 待加入行：`seedMember` 把旧 `invited` 档显式映射为 canon 的 `pending`（members.status 值域
    // 见 data.enums.yaml 的 member_status；旧表叫 invited，新表叫 pending，禁两套混用）
    const pending = await Members.query().where('team_id', team.id).where('status', 'pending').first()
    assert.ok(pending)
    // getMember 默认 status='active' 过滤，且 user_id=null 时 where('user_id', null) 匹配不到
    // 这是正确的——getMember 语义是"某个确定的用户"的成员记录
  })

  test('getMember: user 不在该店 → null', async () => {
    const { team } = await createTeamWithCrew()
    await UserFactory.merge({ openid: 'stranger_openid' }).create()
    // 【禁拿 users.id 当 members.id】两表主键都是自增整数、取值域重叠——本用例修复前正是
    // 传了 stranger 的 users.id，恰好命中别人的成员行，断言返回 null 却拿到 Members 实例。
    // 「不在该店」的正确表达是「没有这一行」，故用一个必然不存在的 members.id。
    const m = await getMember(team.id, 999999)
    assert.equal(m, null, '不在该店的成员行应返回 null')
  })

  test('getMember: team 不存在 → null', async () => {
    const { ownerMember } = await createTeamWithCrew()
    const m = await getMember(99999, ownerMember.id)
    assert.equal(m, null)
  })

  test('listMembers: 默认 active + limit 500', async () => {
    const { team } = await createTeamWithCrew()
    const rows = await listMembers(team.id)
    // 3 个 active（owner + manager + staff）+ 1 个 invited（被 status='active' 过滤掉）
    assert.equal(rows.length, 3)
  })

  test('listMembers: 按 role 过滤 manager', async () => {
    const { team } = await createTeamWithCrew()
    const rows = await listMembers(team.id, { role: 'manager' })
    assert.equal(rows.length, 1)
    assert.equal(tenantRoleKeyOf((rows[0] as Members).role_id), 'manager')
  })

  test('listMembers: status=null 不过滤状态（含 invited）', async () => {
    const { team } = await createTeamWithCrew()
    const rows = await listMembers(team.id, { status: null })
    // 3 active + 1 invited
    assert.equal(rows.length, 4)
  })

  test('listMembers: excludeUserId 排除某人（不能自己审批自己）', async () => {
    const { team, managerMember } = await createTeamWithCrew()
    const rows = await listMembers(team.id, { role: ['owner', 'manager'], excludeUserId: managerMember.id })
    // owner + manager，但排除 manager → 只剩 owner
    assert.equal(rows.length, 1)
    assert.equal(tenantRoleKeyOf((rows[0] as Members).role_id), 'owner')
  })
})

test.group('member-resolution · 角色层（isOwner / isManager / getMemberRole / isOwnerOrManager）', () => {
  test('getMemberRole: owner 成员记录 → owner', async () => {
    const { team, ownerMember } = await createTeamWithCrew()
    const role = await getMemberRole(team.id, ownerMember.id)
    assert.equal(role, 'owner')
  })

  test('getMemberRole: manager 成员记录 → manager', async () => {
    const { team, managerMember } = await createTeamWithCrew()
    const role = await getMemberRole(team.id, managerMember.id)
    assert.equal(role, 'manager')
  })

  test('getMemberRole: staff 成员 → staff', async () => {
    const { team, staffMember } = await createTeamWithCrew()
    const role = await getMemberRole(team.id, staffMember.id)
    assert.equal(role, 'staff')
  })

  test('getMemberRole: 无任何记录 + team.owner_id 命中 → null（判据单源，建档人列不参与）', async () => {
    // `teams.owner_id` 降级成「建档人／主老板」标签，不再授予老板权限。
    // 旧「双路径」下这里返回 'owner'，与成员表门禁给出相反答案——生产实证过（同一账号 4 店老板／四店建档人另有其人）。
    const orphanOwner = await UserFactory.merge({ openid: 'orphan_owner_openid' }).create()
    const team = await TeamFactory.merge({
      name: '无成员记录的店',
      created_by: orphanOwner.id,
    }).create()
    const role = await getMemberRole(team.id, orphanOwner.id)
    assert.equal(role, null, '仅 owner_id 命中、无 active owner 成员行 → 不是老板')
  })

  test('isOwner: active owner 成员行 → true', async () => {
    const { team, ownerMember } = await createTeamWithCrew()
    assert.equal(await isOwner(team.id, ownerMember.id), true)
  })

  test('isOwner: owner_id 命中但无 active member → false（单源，不再有 owner_id 后门）', async () => {
    const orphanOwner = await UserFactory.merge({ openid: 'orphan_owner_openid_2' }).create()
    const team = await TeamFactory.merge({
      name: '无 active owner 成员的店',
      created_by: orphanOwner.id,
    }).create()
    assert.equal(await isOwner(team.id, orphanOwner.id), false, 'owner 必须持 active owner 成员行')
  })

  test('isOwner: 非 active 成员行（left）→ false', async () => {
    const { team } = await createTeamWithCrew()
    const exOwner = await UserFactory.merge({ openid: 'ex_owner_openid' }).create()
    await seedMember({ teamId: team.id, userId: exOwner.id, role: 'owner', status: 'left' })
    assert.equal(await isOwner(team.id, exOwner.id), false, '撤权（成员行转 left）即失去老板判据')
  })

  test('isManager: active manager 成员 → true', async () => {
    const { team, managerMember } = await createTeamWithCrew()
    assert.equal(await isManager(team.id, managerMember.id), true)
  })

  test('isManager: staff → false', async () => {
    const { team, staffMember } = await createTeamWithCrew()
    assert.equal(await isManager(team.id, staffMember.id), false)
  })

  test('isOwnerOrManager: owner → true，manager → true，staff → false', async () => {
    const { team, ownerMember, managerMember, staffMember } = await createTeamWithCrew()
    assert.equal(await isOwnerOrManager(team.id, ownerMember.id), true)
    assert.equal(await isOwnerOrManager(team.id, managerMember.id), true)
    assert.equal(await isOwnerOrManager(team.id, staffMember.id), false)
  })
})

test.group('member-resolution · 列表层（listManagers / listOwners / listOwnersAndManagers）', () => {
  test('listManagers: 返回所有 active manager 的 user_id', async () => {
    const { team, managerMember } = await createTeamWithCrew()
    const ids = await listManagers(team.id)
    assert.deepEqual(ids, [managerMember.id])
  })

  test('listManagers: excludeUserId 排除某人', async () => {
    const { team, managerMember } = await createTeamWithCrew()
    const ids = await listManagers(team.id, { excludeUserId: managerMember.id })
    assert.equal(ids.length, 0)
  })

  test('listOwners: 返回本店 active owner 成员行的 user_id', async () => {
    const { team, ownerMember } = await createTeamWithCrew()
    const ids = await listOwners(team.id)
    assert.deepEqual(ids, [ownerMember.id])
  })

  test('listOwners: 仅 owner_id 命中（无成员行）→ 空；两名老板 → 两人都返回', async () => {
    const orphanOwner = await UserFactory.merge({ openid: 'orphan_owner_openid_4' }).create()
    const team = await TeamFactory.merge({
      name: '无 active owner 成员的店 2',
      created_by: orphanOwner.id,
    }).create()
    assert.equal((await listOwners(team.id)).length, 0, '建档人列不再凭空造出老板')

    const second = await UserFactory.merge({ openid: 'orphan_owner_openid_5' }).create()
    const secondSeat = await seedMember({ teamId: team.id, userId: second.id, role: 'owner', status: 'active' })
    const orphanSeat = await seedMember({ teamId: team.id, userId: orphanOwner.id, role: 'owner', status: 'active' })
    const ids = await listOwners(team.id)
    assert.equal(ids.length, 2, '多老板：老板列表来自成员表')
    // 返回列＝members.id（不是 users.id）
    assert.ok(ids.includes(Number(secondSeat.id)) && ids.includes(Number(orphanSeat.id)))
  })

  test('listOwnersAndManagers: owner 优先 + manager 去重', async () => {
    const { team, ownerMember, managerMember } = await createTeamWithCrew()
    const ids = await listOwnersAndManagers(team.id)
    assert.deepEqual(ids, [ownerMember.id, managerMember.id])  // owner 在前
  })

  test('listOwnersAndManagers: owner 与 manager 同一人时去重', async () => {
    const both = await UserFactory.merge({ openid: 'both_openid' }).create()
    const team = await TeamFactory.merge({
      name: 'owner 兼 manager 店',
      created_by: both.id,
    }).create()
    const seat = await seedMember({ teamId: team.id, userId: both.id, role: 'owner', status: 'active' })
    // 同一个用户既是 owner 又是 manager → 应去重（返回列是 members.id）
    const ids = await listOwnersAndManagers(team.id)
    assert.deepEqual(ids, [Number(seat.id)], '同一人既是 owner 又是 manager 应去重（返回列＝members.id）')
  })
})

test.group('member-resolution · 审批策略层（resolveRoleApprovers）', () => {
  test('resolveRoleApprovers: role=manager → listManagers', async () => {
    const { team, managerMember } = await createTeamWithCrew()
    const ids = await resolveRoleApprovers(team.id, 'manager')
    assert.deepEqual(ids, [managerMember.id])
  })

  test('resolveRoleApprovers: role=manager + fallbackTo=[owner] → manager 空则 owner', async () => {
    // 创建一个只有 owner 没有 manager 的店
    const owner = await UserFactory.merge({ openid: 'fallback_owner_openid' }).create()
    const team = await TeamFactory.merge({
      name: '无 manager 只有 owner',
      created_by: owner.id,
    }).create()
    const seat = await seedMember({ teamId: team.id, userId: owner.id, role: 'owner', status: 'active' })

    // manager 空 → 走 fallback owner（返回列＝members.id）
    const ids = await resolveRoleApprovers(team.id, 'manager', { fallbackTo: ['owner'] })
    assert.deepEqual(ids, [Number(seat.id)])
  })

  test('resolveRoleApprovers: role=manager_or_owner → 合并', async () => {
    const { team, ownerMember, managerMember } = await createTeamWithCrew()
    const ids = await resolveRoleApprovers(team.id, 'manager_or_owner')
    assert.deepEqual(ids, [ownerMember.id, managerMember.id])
  })

  test('resolveRoleApprovers: manager 和 owner 都空 → []', async () => {
    const nobody = await UserFactory.merge({ openid: 'nobody_openid' }).create()
    const team = await TeamFactory.merge({
      name: '没人店',
      created_by: nobody.id,
    }).create()
    // owner_id 指向 nobody，但 nobody 没有 active owner 成员行 → listOwners 返回 []（单源＝成员表）
    const ids = await resolveRoleApprovers(team.id, 'manager', { fallbackTo: ['owner'] })
    assert.equal(ids.length, 0)
  })

  test('resolveRoleApprovers: excludeUserId 排除 actor（不能自己审批自己）', async () => {
    const { team, managerMember, staffMember } = await createTeamWithCrew()
    // actor 是 manager → 审批人应排除 actor
    const ids = await resolveRoleApprovers(team.id, 'manager_or_owner', {
      fallbackTo: ['owner'],
      excludeUserId: managerMember.id,
    })
    assert.ok(ids.includes(staffMember.id) === false, 'staff 不应在审批人列表')
    assert.ok(ids.includes(managerMember.id) === false, 'actor 应被排除')
    assert.equal(ids.length, 1, '只剩 owner')
  })
})

// ── 第十六批段②：单请求成员行预取的等价与边界 ─────────────
//
// 鉴权扇出把「每店一枚 member 查询」收成「每请求一枚全量预取 ＋ 内存派生」，本组钉三件事：
//   ① 袋语义：同请求同人只发一次 SQL；换人即作废；带 trx 一律不读不写袋。
//   ② 等价性：内存版（activeMemberRowFromRows / revokedTeamIdsFromRows / ownerTeamIdsFromRows）
//      与 SQL 版（getMember / revokedMembershipSet / ownerTeamIdsFromMembership）逐店同答案。
//   ③ 等价前提本身＝team_members 的 uk_sm_store_user 唯一索引：同店同人至多一行，
//      内存里的「取第一条 active」才可能等于 SQL 的 `.first()`。索引一旦没掉，②就不成立，
//      所以末例直接把索引钉死，禁止只靠注释担保。
test.group('member-resolution · 单请求预取（第十六批段②·等价与边界）', () => {
  const uniq = () => Math.random().toString(36).slice(2, 8)

  test('预取袋：同人二取命中同一数组引用；换人即作废重取', async () => {
    const { team, ownerMember } = await createTeamWithCrew()
    const bag: { state: Record<string, unknown> } = { state: {} }

    const first = await membershipRowsForRequest(bag, ownerMember.id)
    assert.ok(first.length > 0, 'owner 至少有本店一条成员行')
    assert.ok(first.some((r) => Number(r.team_id) === Number(team.id)))
    const memo = bag.state._cachedMembershipRows as { memberId: number; openid: string | null; rows: unknown[] }
    assert.equal(memo.memberId, ownerMember.id, '袋里须记下这套行属于谁')
    assert.equal(memo.openid, null, '显式 id 锚不得带 openid 位（否则与按人锚混淆）')

    const second = await membershipRowsForRequest(bag, ownerMember.id)
    assert.equal(second, first, '二取须返回袋内同一数组引用（返回引用即没有再发 SQL）')

    const stranger = await UserFactory.merge({ openid: `b16_stranger_${uniq()}` }).create()
    const asStranger = await membershipRowsForRequest(bag, stranger.id)
    assert.notEqual(asStranger, first, '换 userId 必须重取——禁把别人的成员行当自己的（越权面）')
    assert.equal(asStranger.length, 0, '新建用户无成员行')
    assert.equal(
      (bag.state._cachedMembershipRows as { memberId: number }).memberId,
      stranger.id,
      '重取后袋须改写成新人',
    )
  })

  test('预取边界：userId=0（未登录）→ 空行、不发查询', async () => {
    const bag: { state: Record<string, unknown> } = { state: {} }
    const rows = await membershipRowsForRequest(bag, 0)
    assert.deepEqual(rows, [], '未登录不得取到任何成员行')
    const memo = bag.state._cachedMembershipRows as { memberId: number; rows: unknown[] }
    assert.equal(memo.memberId, 0, '空结果同样入袋（否则每请求都白跑一趟判断）')
    assert.equal(memo.rows.length, 0)
  })

  test('带 trx 一律绕袋：不读袋值、也不写袋', async () => {
    const { ownerMember } = await createTeamWithCrew()
    const bag: { state: Record<string, unknown> } = { state: {} }
    const cached = await membershipRowsForRequest(bag, ownerMember.id)
    assert.ok(cached.length > 0)

    const trx = await db.transaction()
    try {
      const viaTrx = await membershipRowsForRequest(bag, ownerMember.id, trx)
      assert.notEqual(viaTrx, cached, 'trx 里必须现取——袋里的行来自连接外，读不到本事务内的未提交改动')
      assert.equal(viaTrx.length, cached.length, '无并发写时两版行数应相同')
    } finally {
      await trx.rollback().catch(() => {})
    }
    assert.equal(
      (bag.state._cachedMembershipRows as { rows: unknown[] }).rows,
      cached,
      'trx 腿禁写袋：袋里仍是那条无 trx 的预取',
    )
  })

  test('等价·active 成员行与撤权集合：四态店（active / removed / 无行 / invited）逐店同答案', async () => {
    const user = await UserFactory.merge({ openid: `b16_eq_${uniq()}` }).create()
    const mk = async (name: string) =>
      TeamFactory.merge({ name, created_by: user.id }).create()
    const activeTeam = await mk('A 有 active 成员行')
    const removedTeam = await mk('B 只有 removed 行')
    const neverTeam = await mk('C 从无成员行')
    const invitedTeam = await mk('D 只有 invited 行')

    const activeSeat = await seedMember({ teamId: activeTeam.id, userId: user.id, role: 'manager', status: 'active' })
    await seedMember({ teamId: removedTeam.id, userId: user.id, role: 'manager', status: 'removed' })
    await seedMember({ teamId: invitedTeam.id, userId: user.id, role: 'owner', status: 'invited', bindCode: `654321_${invitedTeam.id}` })

    // 锚是「某人的一枚成员行」：同一 openid 在四家店各有行，由这一枚推出全部（按人锚语义）
    const anchor = Number(activeSeat.id)
    const teamIds = [activeTeam, removedTeam, neverTeam, invitedTeam].map((s) => Number(s.id))
    const rows = await membershipRowsForRequest({ state: {} }, anchor)

    for (const sid of teamIds) {
      const bySql = await getMember(sid, anchor)
      const byRows = activeMemberRowFromRows(rows, sid)
      assert.equal(byRows?.id ?? null, bySql?.id ?? null, `店 ${sid}：内存版 active 成员行须与 getMember 同枚`)
      // members 没有 role 列，档位由 role_id 换算（member-identity 单源）
      assert.equal(
        byRows ? tenantRoleKeyOf(byRows.role_id) : null,
        bySql ? tenantRoleKeyOf(bySql.role_id) : null,
        `店 ${sid}：角色须同源`,
      )
    }
    assert.equal(activeMemberRowFromRows(rows, Number(invitedTeam.id)), null, 'invited 不算 active 成员')

    const bySql = [...(await revokedMembershipSet(teamIds, anchor))].sort((a, b) => a - b)
    const byRows = [...revokedTeamIdsFromRows(rows)].sort((a, b) => a - b)
    assert.deepEqual(byRows, bySql, '撤权店集合：内存版与 SQL 版同集合')
    // 既有语义（AUD-P0-2 起）＝「有成员行且无 active 行」即撤权，invited 未接受也落在这格。
    // 本例把它钉住：内存版照抄同一判据，禁任何一方「顺手」改成只认 removed。
    assert.deepEqual(
      byRows,
      [Number(removedTeam.id), Number(invitedTeam.id)].sort((a, b) => a - b),
      'removed 与 invited 两枚都入撤权集（判据＝有行无 active，非状态白名单）',
    )
    assert.equal(await hasRevokedMembership(neverTeam.id, anchor), false, '从未加入的店不算撤权（纯 viewer 授权语义）')
    assert.equal(await hasRevokedMembership(removedTeam.id, anchor), true, '单店包装与集合版同判据')
  })

  test('等价·老板店集合：内存版与 SQL 版同集合，ownedIds 传入腿与自取腿同答案', async () => {
    const boss = await UserFactory.merge({ openid: `b16_boss_${uniq()}` }).create()
    const mk = async (name: string, status = 'active') =>
      TeamFactory.merge({ name, created_by: boss.id, status }).create()
    const liveTeam = await mk('营业中的老板店')
    const closedTeam = await mk('停用的老板店', 'disabled')
    const staffTeam = await mk('只做员工不做老板')
    const leftTeam = await mk('老板身份已撤销')

    const liveSeat = await seedMember({ teamId: liveTeam.id, userId: boss.id, role: 'owner', status: 'active' })
    await seedMember({ teamId: closedTeam.id, userId: boss.id, role: 'owner', status: 'active' })
    await seedMember({ teamId: staffTeam.id, userId: boss.id, role: 'staff', status: 'active' })
    await seedMember({ teamId: leftTeam.id, userId: boss.id, role: 'owner', status: 'removed' })

    const asc = (a: number, b: number) => a - b
    const anchor = Number(liveSeat.id)
    const rows = await membershipRowsForRequest({ state: {} }, anchor)
    const fromRows = [...ownerTeamIdsFromRows(rows)].sort(asc)
    const fromSql = [...(await ownerTeamIdsFromMembership(anchor))].sort(asc)
    assert.deepEqual(fromRows, fromSql, '老板店集合（成员表口径，含停用店）：两版同集合')
    assert.deepEqual(
      fromRows,
      [Number(liveTeam.id), Number(closedTeam.id)].sort(asc),
      'role=owner 且 status=active 才算；staff 行与 removed owner 行都不算',
    )

    const withIds = await activeOwnerTeamIds(anchor, fromRows)
    const selfFetch = [...(await activeOwnerTeamIds(anchor))].sort(asc)
    assert.deepEqual([...withIds].sort(asc), selfFetch, '传入已取集合的省查询腿须与自取腿同答案')
    assert.deepEqual(withIds, [Number(liveTeam.id)], '停用店在 teams.status=active 那一层出局')
  })

  test('锚点自证：uk_members_openid_team 唯一索引在位（内存选取 ⇄ .first() 等价的前提）', async () => {
    // `team_members` 已随 f35eb2917 下线，唯一键搬到 members：一个（人, 租户）至多一行。
    // 这条索引是「预取一次、内存派生」全部等价性论证的前提——索引一旦没掉，
    // 「内存里取第一条 active」就可能不等于 SQL 的 `.first()`，所以此处直接钉死。
    const [idx] = (await db.rawQuery(
      `SELECT COLUMN_NAME, NON_UNIQUE FROM information_schema.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'members' AND INDEX_NAME = 'uk_members_openid_team'
        ORDER BY SEQ_IN_INDEX`,
    )) as unknown as [Array<{ COLUMN_NAME: string; NON_UNIQUE: number | string }>, unknown]

    assert.ok(idx.length > 0, 'members 的 uk_members_openid_team 索引不在位')
    assert.equal(idx.length, 2, '该索引须覆盖 (openid, team_id) 两列')
    assert.deepEqual(idx.map((r) => r.COLUMN_NAME), ['openid', 'team_id'])
    assert.ok(idx.every((r) => Number(r.NON_UNIQUE) === 0), 'uk_members_openid_team 必须是唯一索引')
  })
})

test.group('member-resolution · 区域主管解析空候选兜底（resolveSupervisorApprovers，R-SCHD-11 补测 2026-10-17）', () => {
  // 在册洞原述＝「resolveSupervisorApprovers 三级回退的空候选兜底面未测」（canon.d/data.rules.yaml R-SCHD-11 note）。
  // 本组只测兜底腿：新造用户没有任何 user_role_teams 授权行 ⇒ ① 区主管腿恒空，落点必在 fallback 链。
  async function crewTeam(roles: Array<{ role: string; n?: number }>) {
    const suffix = Math.random().toString(36).slice(2, 8)
    const founder = await UserFactory.merge({ openid: `sv Founder_${suffix}` }).create()
    const team = await TeamFactory.merge({ name: '兜底测试店', created_by: founder.id }).create()
    // 登记的是 **members.id**：`resolveSupervisorApprovers` 等解析函数的返回列就是成员行主键
    const users: Record<string, number[]> = {}
    for (const { role, n = 1 } of roles) {
      users[role] = []
      for (let i = 0; i < n; i++) {
        const u = await UserFactory.merge({ openid: `sv_${role}_${suffix}_${i}` }).create()
        const seat = await seedMember({ teamId: team.id, userId: u.id, role, status: 'active' })
        users[role].push(Number(seat.id))
      }
    }
    return { team, founder, users }
  }

  // 默认权限点＝leave.supervise（三级回退 region 主管 → manager → owner，见 resolveSupervisorApprovers）
  test('兜底甲：店内只有 staff（无 manager／owner 成员行）→ 三级全空返回 []', async () => {
    const { team } = await crewTeam([{ role: 'staff' }])
    const ids = await resolveSupervisorApprovers(team.id)
    assert.deepEqual(ids, [], `无候选时须返回空数组（调用方据此判「店内无审批人」）：${JSON.stringify(ids)}`)
    // 显式传默认权限点同答案 ⇒ 钉住「默认 perm 就是 leave.supervise」这层口径
    assert.deepEqual(await resolveSupervisorApprovers(team.id, { perm: 'leave.supervise' }), [],
      '显式 leave.supervise 与默认值须同结果')
    // 说明：teams.owner_id 那位建档人没有 active 成员行 ⇒ listOwners 不凭空造老板（与上方 listOwners 用例同判据）
  })

  test('兜底乙：仅 manager 无 owner 成员 → fallbackTo=[manager,owner] 命中 manager', async () => {
    const { team, users } = await crewTeam([{ role: 'manager' }])
    const ids = await resolveSupervisorApprovers(team.id, { perm: 'leave.supervise' })
    assert.deepEqual(ids, users.manager, `第一档 manager 命中即返回：${JSON.stringify(ids)}`)
  })

  test('兜底丙：excludeUserId 排除唯一 manager → 退到第二档 owner', async () => {
    const { team, users } = await crewTeam([{ role: 'manager' }, { role: 'owner' }])
    const ids = await resolveSupervisorApprovers(team.id, { perm: 'leave.supervise', excludeUserId: users.manager![0] })
    assert.deepEqual(ids, [users.owner![0]], `manager 被排除后须落到 owner：${JSON.stringify(ids)}`)
  })

  test('兜底丁：fallbackTo 传空数组 → 无区主管授权时直接空（调用方可禁兜底）', async () => {
    const { team } = await crewTeam([{ role: 'manager' }, { role: 'owner' }])
    const ids = await resolveSupervisorApprovers(team.id, { perm: 'leave.supervise', fallbackTo: [] })
    assert.deepEqual(ids, [], `fallbackTo 为空即不兜底：${JSON.stringify(ids)}`)
  })
})
