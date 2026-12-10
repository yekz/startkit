// tests/owner_single_source.spec.ts — 「谁是老板」判据单源
//
// 裁定原文：`teams.owner_id` 降级成「建档人／主老板」标签，老板权威唯一来源＝
//   team_members 的 role='owner' 且 status='active' 行；一家店可以有多个老板。
// 成因＝生产实证同一账号在 4 家店持 active owner 成员行、而这四店 owner_id 全记着另一个人，
//   成员表路径认她作老板、owner_id 门禁拒她，两套门禁给出相反答案且无人报错。
// 本文件钉住「相反答案不再可能」：建档人列命中而成员行缺失 ⇒ 不是老板；成员行命中而建档人另有其人 ⇒ 是老板。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { UserFactory } from '../database/factories/user_factory.js'
import { TeamFactory } from '../database/factories/team_factory.js'
import { seedMember } from './fixtures/member-seed.js'

import {
  isActiveOwnerMember, isAnyTeamOwner, isTeamOwner,
  listTeamOwnerIds, ownerTeamIdsFromMembership, activeOwnerTeamIds, allOwnerUserIds,
} from '../app/services/lib/owner-guard.js'
import { OWNER_ROLE_ID } from '../app/services/lib/member-identity.js'
import { getMemberRole, isOwner, listOwners } from '../app/services/member-resolution.js'

let seq = 0
const uniq = () => `oss_${Date.now().toString(36)}_${(seq++).toString(36)}`

/** 一个**必然不存在**的席位主键（用来钉「无成员行」分支，禁拿 users.id 冒充——那会撞上别人的行） */
const NO_SUCH_MEMBER = 9_000_000_001

/**
 * 造一对「建档人 ≠ 现任老板」的店：`teams.created_by` 记 A，active owner 成员行记 B。
 *
 * 【取值域】`f35eb2917` 起老板判据只看 `members`（role_id=内置 owner 档 ∧ status=active），
 * 一切「按人判权」的入参与出参**都是 `members.id`**，不是 `users.id`。故这里把席位主键一并返回：
 *   · `labelerSeat` 是 A 的 **店员** 席位行（证明「建档人列不参与判据」——A 有行但不是老板）；
 *   · `bossSeat` 是 B 的 **老板** 席位行（判据唯一命中源）。
 */
async function makeSplitTeam() {
  const labeler = await UserFactory.merge({ openid: `${uniq()}_labeler` }).create()
  const boss = await UserFactory.merge({ openid: `${uniq()}_boss` }).create()
  const team = await TeamFactory.merge({ name: '判据单源店', created_by: labeler.id }).create()
  const labelerSeat = Number((await seedMember({ teamId: team.id, userId: labeler.id, role: 'staff', status: 'active' })).id)
  const bossSeat = Number((await seedMember({ teamId: team.id, userId: boss.id, role: 'owner', status: 'active' })).id)
  return { team, labeler, boss, labelerSeat, bossSeat }
}

test.group('owner-guard · 建档人列不参与判据', () => {
  test('owner_id 命中但无 active owner 成员行 → 不是老板', async () => {
    const { team, labelerSeat } = await makeSplitTeam()
    assert.equal(await isTeamOwner(team.id, labelerSeat), false, '建档人只有店员行，不因 created_by 成为老板')
    assert.equal(await isOwner(team.id, labelerSeat), false, 'member-resolution.isOwner 同口径')
    assert.equal(await getMemberRole(team.id, labelerSeat), 'staff', '有行但不是老板档')
    assert.equal(await getMemberRole(team.id, NO_SUCH_MEMBER), null, '无成员行即 null（旧双路径已删）')
  })

  test('active owner 成员行命中但 owner_id 记着别人 → 是老板', async () => {
    const { team, bossSeat } = await makeSplitTeam()
    assert.equal(await isTeamOwner(team.id, bossSeat), true)
    assert.equal(await getMemberRole(team.id, bossSeat), 'owner')
    assert.deepEqual(await listTeamOwnerIds(team.id), [bossSeat])
    assert.deepEqual(await listOwners(team.id), [bossSeat])
    assert.equal(await isAnyTeamOwner(bossSeat), true)
  })

  test('老板判据要 status=active：left/removed/invited 的 owner 行一律不算', async () => {
    const { team } = await makeSplitTeam()
    for (const status of ['left', 'removed', 'invited']) {
      const u = await UserFactory.merge({ openid: `${uniq()}_${status}` }).create()
      const seat = Number((await seedMember({ teamId: team.id, userId: u.id, role: 'owner', status })).id)
      assert.equal(await isTeamOwner(team.id, seat), false, `status=${status} 的 owner 行不应授予老板权`)
      assert.equal(isActiveOwnerMember({ role_id: OWNER_ROLE_ID, status }), false, `同步谓词同口径：${status}`)
    }
  })
})

test.group('owner-guard · 多老板成立', () => {
  test('两条 active owner 成员行 → 两人都是老板，列表返回两人', async () => {
    const { team, bossSeat } = await makeSplitTeam()
    const second = await UserFactory.merge({ openid: `${uniq()}_boss2` }).create()
    const secondSeat = Number((await seedMember({ teamId: team.id, userId: second.id, role: 'owner', status: 'active' })).id)

    const ids = await listTeamOwnerIds(team.id)
    assert.equal(ids.length, 2, '老板列表不再受单人建档人列限制')
    assert.ok(ids.includes(bossSeat) && ids.includes(secondSeat))
    assert.deepEqual(await listTeamOwnerIds(team.id, { excludeUserId: bossSeat }), [secondSeat])
    assert.equal(await isTeamOwner(team.id, secondSeat), true)
  })

  test('ownerTeamIdsFromMembership 跨店集＝成员表命中店（含停用店）；activeOwnerTeamIds 只留 active 店', async () => {
    const boss = await UserFactory.merge({ openid: `${uniq()}_multi` }).create()
    const liveTeam = await TeamFactory.merge({ name: '在营店', created_by: boss.id }).create()
    const disabledTeam = await TeamFactory.merge({ name: '停用店', created_by: boss.id }).create()
    const liveSeat = Number((await seedMember({ teamId: liveTeam.id, userId: boss.id, role: 'owner', status: 'active' })).id)
    await seedMember({ teamId: disabledTeam.id, userId: boss.id, role: 'owner', status: 'active' })
    await disabledTeam.merge({ status: 'disabled' }).save()

    // 入参＝该人任一席位的 **members.id**（openid 锚由函数内部推全量行）
    const all = await ownerTeamIdsFromMembership(liveSeat)
    assert.ok(all.includes(liveTeam.id) && all.includes(disabledTeam.id), '成员表口径不看店状态')
    const live = await activeOwnerTeamIds(liveSeat)
    assert.deepEqual(live, [liveTeam.id], '∩ active 店后停用店出局')
  })

  test('allOwnerUserIds 跨店去重（同一人管两家店只出现一次）', async () => {
    const { boss, bossSeat } = await makeSplitTeam()
    const other = await TeamFactory.merge({ name: '另一店', created_by: boss.id }).create()
    await seedMember({ teamId: other.id, userId: boss.id, role: 'owner', status: 'active' })
    const ids = await allOwnerUserIds()
    assert.equal(ids.filter((x) => x === bossSeat).length, 1, '去重：一人多店只贡献一枚 members.id')
  })

  test('isActiveOwnerMember 真值表：role_id=内置老板档 ∧ status=active 才为真', () => {
    assert.equal(isActiveOwnerMember({ role_id: OWNER_ROLE_ID, status: 'active' }), true)
    assert.equal(isActiveOwnerMember({ role_id: OWNER_ROLE_ID + 1, status: 'active' }), false)
    assert.equal(isActiveOwnerMember({ role_id: OWNER_ROLE_ID, status: 'left' }), false)
    assert.equal(isActiveOwnerMember(null), false)
    assert.equal(isActiveOwnerMember(undefined), false)
  })
})
