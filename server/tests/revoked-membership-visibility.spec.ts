// tests/revoked-membership-visibility.spec.ts — 成员资格失效后的可见性/权限收口回归
//
// 背景（生产 bug「成员已移出某店，店铺选择器仍有该店」）：
//    权限审计 AUD-P0-2 只落了「移除/离职时级联回收授权」与
//   requireTeamAccess/hasPermission 的非成员分支拦截，遗漏两处：
//     ① getVisibleTeamIds：把 user_role_teams 授权当作独立于成员身份的可见性来源
//     ② rbac.loadPerms：不校验成员状态
//   → 残留授权行会让已移除成员「看得见（列表里在）却进不去（请求 403）」。
//   本 spec 锁死三态语义：无成员记录=false／active=false／失效=true。
//
// 【契约变更（`f35eb2917` 之后）】`user_role_teams` 授权表整表下线，角色直接长在成员行上
// （`members.role_id` → `roles.id`），于是：
//   · 「残留授权行」这个致病形态**已不可表达**——没有独立于成员身份的第二条可见性来源；
//   · `getVisibleTeamIds` 只剩「在册」一条来源，`is_view` 恒 false（见 `auth/visible-teams.ts` 头注）；
//   · 旧「纯 viewer：无成员记录 + 授权 ⇒ 可见」的通路随之消失，现契约是**不可见且无权限**。
// 本件按现契约重钉：造数从「另插一条授权行」改成「把角色挂到成员行上」（`seedMember({ role: roleId })`），
// 断言面（可见性／权限点／403 文案）逐条保持——这三条才是原 bug 的判据所在。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { UserFactory } from '../database/factories/user_factory.js'
import { TeamFactory } from '../database/factories/team_factory.js'
import { seedMember } from './fixtures/member-seed.js'
import Roles from '../app/models/Roles.js'
import { hasRevokedMembership } from '../app/services/member-resolution.js'
import { getVisibleTeamIds } from '../app/auth/visible-teams.js'
import { loadPerms } from '../app/auth/rbac.js'
import { requireTeamAccess } from '../app/auth/team-access.js'
import { COPY } from './fixtures/error-copy.js'
import { ERROR_CODES } from '../app/services/util.js'

let seq = 0
const uniq = () => `${Date.now().toString(36)}_${(seq++).toString(36)}`

/** 造一个 active 店铺 */
async function makeTeam(name = '测试店') {
  const owner = await UserFactory.merge({ openid: `rv_owner_${uniq()}` }).create()
  const team = await TeamFactory.merge({ name, created_by: owner.id }).create()
  return { team, owner }
}

/** 造一个含指定权限点的角色 */
async function makeRole(perms: string[]) {
  return Roles.create({ name: `角色_${uniq()}`, permissions: JSON.stringify(perms), builtin: false })
}

/**
 * 把一枚（可能带权限点的）角色挂到某人在某租户的成员行上。
 *
 * 旧写法是「另插一条 `user_role_teams` 授权行」，新模型里没有那张表——角色就是成员行的
 * `role_id`，因此「已失效成员身上仍带着一枚权限齐全的角色」＝ `status` 非 active 而
 * `role_id` 指向带点的角色，正是原 bug 的等价形态。
 * `role` 传数字时 `seedMember` 按 role_id 直取（自定义角色走这条路）。
 */
async function grantTeamRole(userId: number, roleId: number, teamId: number, status = 'active') {
  return seedMember({ teamId, userId, role: Number(roleId), status })
}

/**
 * 最小 AuthCtx。入参是 **`members.id`**（不是 users.id）——`auth_user.id` 在全仓按成员行主键使用，
 * 两表主键取值域重叠且不同源，传错会取不到行、或撞上别人的行（见 auth/visible-teams.ts 头注）。
 * 伪 ctx 不带 openid 即走 id 锚，与真实会话经身份域归一后落到的席位行同域。
 */
function ctxOf(memberId: number) {
  return { auth_user: { id: memberId }, state: {} } as any
}

test.group('hasRevokedMembership · 三态语义', () => {
  test('无任何成员记录 → false', async () => {
    const { team } = await makeTeam()
    const stranger = await UserFactory.merge({ openid: `rv_stranger_${uniq()}` }).create()
    assert.equal(await hasRevokedMembership(team.id, stranger.id), false)
  })

  test('active 成员 → false', async () => {
    const { team } = await makeTeam()
    const user = await UserFactory.merge({ openid: `rv_active_${uniq()}` }).create()
    const seat = await seedMember({ teamId: team.id, userId: user.id, role: 'staff', status: 'active' })
    assert.equal(await hasRevokedMembership(team.id, Number(seat.id)), false)
  })

  test('removed 成员 → true', async () => {
    const { team } = await makeTeam()
    const user = await UserFactory.merge({ openid: `rv_removed_${uniq()}` }).create()
    const seat = await seedMember({ teamId: team.id, userId: user.id, role: 'manager', status: 'removed' })
    assert.equal(await hasRevokedMembership(team.id, Number(seat.id)), true)
  })

  test('left（离职）成员 → true', async () => {
    const { team } = await makeTeam()
    const user = await UserFactory.merge({ openid: `rv_left_${uniq()}` }).create()
    const seat = await seedMember({ teamId: team.id, userId: user.id, role: 'staff', status: 'left' })
    assert.equal(await hasRevokedMembership(team.id, Number(seat.id)), true)
  })

  test('多店互不污染：A 店 active + B 店 removed → A false / B true', async () => {
    const a = await makeTeam('A店')
    const b = await makeTeam('B店')
    const user = await UserFactory.merge({ openid: `rv_multi_${uniq()}` }).create()
    const seatA = await seedMember({ teamId: a.team.id, userId: user.id, role: 'manager', status: 'active' })
    const seatB = await seedMember({ teamId: b.team.id, userId: user.id, role: 'manager', status: 'removed' })
    assert.equal(await hasRevokedMembership(a.team.id, Number(seatA.id)), false)
    assert.equal(await hasRevokedMembership(b.team.id, Number(seatB.id)), true)
  })
})

test.group('getVisibleTeamIds · 成员资格失效不进可见列表（A 方案）', () => {
  test('核心回归：已 removed 成员身上仍挂着权限齐全的角色 → 该店不出现在可见列表', async () => {
    const { team } = await makeTeam('测试店B')
    const user = await UserFactory.merge({ openid: `rv_vis1_${uniq()}` }).create()
    // 等价旧形「已 removed + 残留 user_role_teams 授权行」：新模型里角色就在成员行上，
    // 这一行同时承载「失效状态」与「权限齐全的角色」——正是原 bug 的形态。
    const role = await makeRole(['item.manage', 'schedule.manage'])
    const seat = await grantTeamRole(user.id, role.id, team.id, 'removed')

    const visible = await getVisibleTeamIds(ctxOf(Number(seat.id)))
    assert.equal(
      visible.map((v) => v.team_id).includes(team.id),
      false,
      '已移除成员不得凭身上的残留角色出现在可见店列表',
    )
  })

  test('已 left（离职）成员身上仍挂着权限齐全的角色 → 该店不出现在可见列表', async () => {
    const { team } = await makeTeam()
    const user = await UserFactory.merge({ openid: `rv_vis2_${uniq()}` }).create()
    const role = await makeRole(['item.manage'])
    const seat = await grantTeamRole(user.id, role.id, team.id, 'left')

    const visible = await getVisibleTeamIds(ctxOf(Number(seat.id)))
    assert.equal(visible.map((v) => v.team_id).includes(team.id), false)
  })

  test('多店隔离：A 店 active + B 店 removed（两店都带权限齐全的角色）→ 只有 A 店可见', async () => {
    const a = await makeTeam('A店')
    const b = await makeTeam('B店')
    const user = await UserFactory.merge({ openid: `rv_vis3_${uniq()}` }).create()
    const role = await makeRole(['item.manage'])
    const seatA = await grantTeamRole(user.id, role.id, a.team.id, 'active')
    await grantTeamRole(user.id, role.id, b.team.id, 'removed')

    const visible = await getVisibleTeamIds(ctxOf(Number(seatA.id)))
    const ids = visible.map((v) => v.team_id)
    assert.ok(ids.includes(a.team.id), 'active 店必须可见（否则下面那条「B 不可见」是空集对拍）')
    assert.equal(ids.includes(b.team.id), false, '失效店不得因同人在别店在册而被带出来')
  })

  test('防误伤：active 成员照常可见，且 is_view 恒 false', async () => {
    const { team } = await makeTeam()
    const user = await UserFactory.merge({ openid: `rv_vis4_${uniq()}` }).create()
    const seat = await seedMember({ teamId: team.id, userId: user.id, role: 'manager', status: 'active' })

    const visible = await getVisibleTeamIds(ctxOf(Number(seat.id)))
    const hit = visible.find((v) => v.team_id === team.id)
    assert.ok(hit, 'active 成员必须在可见列表里')
    assert.equal(hit.is_view, false, '可见集只剩「在册」一条来源 ⇒ is_view 恒 false')
    assert.equal(hit.role, 'manager')
    // 逐行取该行自己的主键：同一 openid 各租户各一行，旧实现整批返回传入的 id（多租户下全错）
    assert.equal(Number(hit.user_id), Number(seat.id), 'user_id 槽位＝该可见行自己的 members.id')
  })

  test('契约变更后的新边界：无成员记录 → 不可见（旧「纯 viewer 授权可见」通路已随授权表下线）', async () => {
    const { team } = await makeTeam()
await UserFactory.merge({ openid: `rv_viewer_${uniq()}` }).create()
    // 旧模型下这里会另挂一条 user_role_teams 授权行使该店可见（is_view=true）；
    // `f35eb2917` 后没有第二条可见性来源，无成员行 ⇒ 不可见。
    void team
    // 无成员行 ⇒ 没有 members.id 可用；伪 ctx 的 id 取一个必然不存在的成员主键
    const visible = await getVisibleTeamIds(ctxOf(999999))
    assert.deepEqual(visible, [], '无成员行不得从任何旁路获得可见性')
  })
})

test.group('rbac.loadPerms · 成员资格失效不产出权限（B 方案）', () => {
  test('核心回归：已 removed 成员身上仍挂着权限齐全的角色 → 权限点为 []', async () => {
    const { team } = await makeTeam()
    const user = await UserFactory.merge({ openid: `rv_perm1_${uniq()}` }).create()
    const role = await makeRole(['item.manage', 'schedule.manage'])
    const seat = await grantTeamRole(user.id, role.id, team.id, 'removed')

    const perms = await loadPerms(ctxOf(Number(seat.id)), team.id)
    assert.deepEqual(perms, [], '成员资格是角色权限生效的前提：失效后 loadPerms 必须为空')
  })

  test('防误伤：active 成员 + 内置 manager 角色 → 正常返回该角色权限点', async () => {
    const { team } = await makeTeam()
    const user = await UserFactory.merge({ openid: `rv_perm2_${uniq()}` }).create()
    const seat = await seedMember({ teamId: team.id, userId: user.id, role: 'manager', status: 'active' })

    const perms = await loadPerms(ctxOf(Number(seat.id)), team.id)
    // 内置 manager = team.view / task.manage / approval.view（canon.d/data.rbac.yaml 单源）
    assert.ok(perms.includes('task.manage'), `active 成员必须取到角色权限点，实得＝${JSON.stringify(perms)}`)
  })

  test('防误伤：active 成员 + 自定义角色 → 自定义权限点同样生效', async () => {
    const { team } = await makeTeam()
    const user = await UserFactory.merge({ openid: `rv_perm3_${uniq()}` }).create()
    const role = await makeRole(['item.manage'])
    const seat = await grantTeamRole(user.id, role.id, team.id, 'active')

    const perms = await loadPerms(ctxOf(Number(seat.id)), team.id)
    assert.deepEqual(perms, ['item.manage'], '自定义角色的点照原样生效（档位名落到 staff 不影响点位）')
  })

  test('无成员行 → []（契约变更后的新边界：不再有旁路授权）', async () => {
    const { team } = await makeTeam()
    await UserFactory.merge({ openid: `rv_perm4_${uniq()}` }).create()
    // 无成员行 ⇒ 用一个必然不存在的成员主键（禁拿 users.id 顶替，两者取值域重叠会撞别人的行）
    const perms = await loadPerms(ctxOf(999999), team.id)
    assert.deepEqual(perms, [])
  })
})

test.group('requireTeamAccess · 端到端锁定（既有 AUD-P0-2 实现不得回退）', () => {
  test('已 removed 成员访问原店 → 403 成员资格已失效', async () => {
    const { team } = await makeTeam()
    const user = await UserFactory.merge({ openid: `rv_e2e_${uniq()}` }).create()
    const role = await makeRole(['item.manage'])
    const seat = await grantTeamRole(user.id, role.id, team.id, 'removed')

    await assert.rejects(
      () => requireTeamAccess({ auth_user: { id: Number(seat.id), status: 'active' }, state: {} } as any, team.id),
      (e: any) => {
        // ApiError 用 code 承载业务错误码（services/util.ts），非 http status 字段
        assert.equal(e.code, ERROR_CODES.forbidden)
        assert.match(String(e.message), COPY.membership_revoked_team_forbidden)
        return true
      },
    )
  })

  test('active 成员访问本店 → 放行并注入 perms', async () => {
    const { team } = await makeTeam()
    const user = await UserFactory.merge({ openid: `rv_e2e2_${uniq()}` }).create()
    const seat = await seedMember({ teamId: team.id, userId: user.id, role: 'manager', status: 'active' })

    const ctx = { auth_user: { id: Number(seat.id), status: 'active' }, state: {} } as any
    const res = await requireTeamAccess(ctx, team.id)
    assert.equal(res.role, 'manager')
    assert.ok(res.perms.includes('task.manage'), `放行时须注入角色权限点，实得＝${JSON.stringify(res.perms)}`)
  })
})
