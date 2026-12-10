// tests/grant-rows.spec.ts — 授权行／角色权限点的「单请求一次读」等价与边界（第十八批段②前置验收件）
//
// 本件钉的对象是 services/lib/grant-rows.ts：`auth/rbac.ts`（逐店权限点解析）与
// `auth/visible-teams.ts`（可见店白名单）原先各写一份同表读取、各挂各的 memo 键 ⇒
// 同一请求同一人的同一批授权行被读两枚。
// 收成单源后两处共用同一枚袋，于是必须钉住四件事：
//   ① 袋语义：同人二取同一引用（引用不变＝没再发 SQL）；换人即作废；未登录空结果也入袋。
//   ② 事务边界：传 trx 一律不读也不写袋——事务内未提交的授权写入必须被读到。
//   ③ 等价性：新实现与「旧形状」（inline 手抄一份 `Roles.query().whereIn()` 并集）同答案；
//      表里不存在的 role id 落 `[]`，与旧形状「查不到该行 ⇒ 不贡献并集／不命中 manager 语义」同判据。
//   ④ 共袋不改变答案：冷袋与预热袋的 getVisibleTeamIds / loadPerms / effectivePermsForTeam
//      逐一 deepEqual；同时袋不得跨请求复用（两个 ctx 各付各的读＝请求隔离，越权面）。
//
// 【授权行已随 `f35eb2917` 换位】旧模型「某人某店的授权」是 `user_role_teams` 里的一行
// （`team_ids` 数组 + `role_id`）；新模型把角色直接长在成员行上（`members.role_id` → `roles.id`），
// 授权表整表下线。因此本件的「按人两件」读源从 `userRoleGrantRowsForRequest` 换成
// `services/member-resolution.ts` 的 `membershipRowsForRequest`（袋键 `_cachedMembershipRows`，
// 袋值 `{ memberId, rows }`），三条袋语义逐条保持；角色权限点那一半（`grant-rows.ts`）逐字未动。
//
// 【本文件首行必须是 './ignitor-boot.js'】Japa 的 `FilesManager.getFiles` 会把 files 数组
// 按 `localeCompare` 排序后再逐个 import，而单跑/域跑模式下 run_japa.ts 把 boot 文件写成
// `['tests/ignitor-boot.ts', ...FILES]`——文件名首字母排在 `i` 之前的 spec（本件＝`g`）
// 会被排在 boot **之前** import ⇒ 顶层 `@adonisjs/lucid/services/db` 的
// `await app.booted(...)` 拿到 undefined app，当场抛
// `TypeError: Cannot read properties of undefined (reading 'booted')`（0 条用例、rc=1）。
// 自己 import 同一枚模块即与排序无关（ESM 同模块只 eval 一次；boot 本体不做重活，
// 与 61 支 import factory_helper 的 spec 同一条「spec 自带 boot」路线）。
import './ignitor-boot.js'
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import db from '@adonisjs/lucid/services/db'
import { UserFactory } from '../database/factories/user_factory.js'
import { TeamFactory } from '../database/factories/team_factory.js'
import { seedMember } from './fixtures/member-seed.js'
import Roles from '../app/models/Roles.js'
import { BUILTIN_ROLE_IDS } from '../app/auth/builtin-role-ids.js'

import {
  rolePermsByRoleForRequest,
  rolePermsUnionForRequest,
} from '../app/services/lib/grant-rows.js'
import { actorMemberRowsForRequest, membershipRowsForRequest } from '../app/services/member-resolution.js'
import { getVisibleTeamIds } from '../app/auth/visible-teams.js'
import { effectivePermsForTeam, loadPerms } from '../app/auth/rbac.js'

let seq = 0
const uniq = () => `${Date.now().toString(36)}_${(seq++).toString(36)}`

/** 造一个 active 店铺 */
async function makeTeam(name = '测试店') {
  const owner = await UserFactory.merge({ openid: `gr_owner_${uniq()}` }).create()
  const team = await TeamFactory.merge({ name, created_by: owner.id }).create()
  return { team, owner }
}

/** 造一个含指定权限点的角色 */
async function makeRole(perms: string[]) {
  return Roles.create({ name: `角色_${uniq()}`, permissions: JSON.stringify(perms), builtin: false })
}

/** 最小 ctx：按人读只吃 auth_user（id + openid 双锚）与 state 袋。
 *  openid 是唯一跨身份域锚点——只给 id 时会被当成 members.id，取到别人的行或空集。 */
function ctxOf(user: { id: number; openid?: string | null }) {
  return { auth_user: { id: user.id, openid: user.openid ?? null }, state: {} } as any
}

/** 取袋里某枚键的 memo 值（trx 腿禁写袋一类断言用引用比较） */
function bagValue(state: Record<string, unknown>, key: string): any {
  return state[key]
}

// ── 组 1：按人身份行的袋语义 ────────────────────────────────────
test.group('grant-rows · 按人身份行的袋语义（members）', () => {
  test('成员行：同人二取返回袋内同一数组引用；袋值带 memberId', async () => {
    const { team } = await makeTeam()
    const user = await UserFactory.merge({ openid: `gr_bag1_${uniq()}` }).create()
    await seedMember({ teamId: team.id, userId: user.id, role: 'staff', status: 'active' })

    const bag: any = { state: {} }
    const first = await actorMemberRowsForRequest(bag, user)
    assert.equal(first.length, 1, '该人一枚身份行')

    const memo = bagValue(bag.state, '_cachedMembershipRows')
    assert.equal(memo.memberId, user.id, '袋里须记下这套行属于谁（禁只存行不存人）')
    assert.equal(memo.rows, first)

    const second = await actorMemberRowsForRequest(bag, user)
    assert.equal(second, first, '二取须返回同一数组引用——引用不变即没有再发 SQL')
  })

  test('成员行：换 memberId 即作废重取（禁把别人的身份行当自己的）', async () => {
    const { team } = await makeTeam()
    const a = await UserFactory.merge({ openid: `gr_bag2a_${uniq()}` }).create()
    const b = await UserFactory.merge({ openid: `gr_bag2b_${uniq()}` }).create()
    await seedMember({ teamId: team.id, userId: a.id, role: 'staff', status: 'active' })

    const bag: any = { state: {} }
    const asA = await actorMemberRowsForRequest(bag, a)
    assert.equal(asA.length, 1)

    const asB = await actorMemberRowsForRequest(bag, b)
    assert.notEqual(asB, asA, '换人必须重取')
    assert.equal(asB.length, 0, 'B 没有任何身份行')
    assert.equal(
      bagValue(bag.state, '_cachedMembershipRows').memberId,
      b.id,
      '重取后袋须改写成新人（袋只留最新一个人的行）',
    )
  })

  test('成员行：memberId=0（未登录）→ 空行且空结果入袋', async () => {
    const bag: any = { state: {} }
    const rows = await membershipRowsForRequest(bag, 0)
    assert.deepEqual(rows, [], '未登录不得取到任何身份行')
    const memo = bagValue(bag.state, '_cachedMembershipRows')
    assert.equal(memo.memberId, 0, '空结果同样入袋，否则同请求内每次都白跑一趟判断')
    assert.equal(memo.rows.length, 0)
  })
})

// ── 组 2：按角色的权限点读取与并集 ───────────────────────────────
test.group('grant-rows · 角色权限点（roles 单请求读）', () => {
  test('逐角色字典＝表里 permissions JSON；不存在的 id 落 []', async () => {
    const r1 = await makeRole(['task.manage', 'approval.view'])
    const r2 = await makeRole(['leave.supervise'])
    const ghost = 1_000_000_000 // 造一个不可能存在的 role id

    const bag: any = { state: {} }
    const byRole = await rolePermsByRoleForRequest(bag, [r1.id, r2.id, ghost])
    assert.deepEqual(byRole.get(Number(r1.id)), ['task.manage', 'approval.view'])
    assert.deepEqual(byRole.get(Number(r2.id)), ['leave.supervise'])
    assert.deepEqual(
      byRole.get(ghost),
      [],
      '表里没有的 id 落空数组——与旧形状「whereIn 查不到该行 ⇒ 不贡献并集／不命中 manager 语义」同判据',
    )
    assert.equal(byRole.size, 3, '入参每个合法 id 都在字典里有格（含 []），消费侧不必再判缺位')
  })

  test('并集：去重并按 role id 升序；空入参 → []', async () => {
    const rA = await makeRole(['item.manage', 'shared.perm'])
    const rB = await makeRole(['schedule.manage', 'shared.perm'])
    assert.ok(Number(rA.id) < Number(rB.id), '本例按 id 升序钉并序，须 A 在前')

    const bag: any = { state: {} }
    const union = await rolePermsUnionForRequest(bag, [Number(rB.id), Number(rA.id), Number(rA.id)])
    assert.deepEqual(
      union,
      ['item.manage', 'shared.perm', 'schedule.manage'],
      '并序＝role id 升序、同权限点只留一枚（消费面只做 .some()/.includes()，本例钉住声明的序）',
    )

    const empty: any = { state: {} }
    assert.deepEqual(await rolePermsUnionForRequest(empty, []), [], '无授权角色时并集为空')
    assert.deepEqual(
      await rolePermsUnionForRequest(empty, [0, -1, Number.NaN, 1.5]),
      [],
      '非法 id（0／负数／非整数）不进 whereIn——与旧形状同一过滤',
    )
  })

  test('增量补查：已缓存的角色不再读，只补本请求缺位的那些', async () => {
    const r1 = await makeRole(['item.manage'])
    const r2 = await makeRole(['schedule.manage'])

    const bag: any = { state: {} }
    const first = await rolePermsByRoleForRequest(bag, [Number(r1.id)])
    const cachedPerms = first.get(Number(r1.id))
    assert.ok(Array.isArray(cachedPerms))

    const second = await rolePermsByRoleForRequest(bag, [Number(r1.id), Number(r2.id)])
    assert.equal(
      second.get(Number(r1.id)),
      cachedPerms,
      'r1 已在袋内 ⇒ 返回袋内同一数组引用（引用不变即没有再读 roles）',
    )
    assert.deepEqual(second.get(Number(r2.id)), ['schedule.manage'], 'r2 是本调用补查出来的缺位')
  })

  test('等价对拍：新实现与旧形状（inline `Roles.query().whereIn()` 并集）同答案', async () => {
    // 旧形状手抄一份当参照，只为本组对拍存在；生产侧已无第二份实现（单源在 grant-rows）。
    const legacyUnion = async (roleIds: number[]): Promise<string[]> => {
      if (!roleIds.length) return []
      const roles = await Roles.query().whereIn('id', roleIds).exec()
      const set = new Set<string>()
      for (const role of roles) {
        let perms: string[] = []
        try { perms = JSON.parse(role.permissions || '[]') } catch { perms = [] }
        for (const p of perms) set.add(p)
      }
      return [...set]
    }

    const made: number[] = []
    const mk = async (permissions: string) => {
      const r = await Roles.create({ name: `角色_${uniq()}`, permissions, builtin: false })
      made.push(Number(r.id))
      return r
    }

    try {
      const r1 = await mk('["item.manage","leave.supervise"]')
      const r2 = await mk('["schedule.manage"]')
      const r3 = await mk('不是 JSON') // 解析失败 ⇒ 两侧都当 []
      const r4 = await mk('') // 空列 ⇒ 两侧都当 []
      const ghost = 1_000_000_001

      const ids = [Number(r1.id), Number(r2.id), Number(r3.id), Number(r4.id), ghost]
      const bySql = (await legacyUnion(ids)).slice().sort()
      const byBag = (await rolePermsUnionForRequest({ state: {} } as any, ids)).slice().sort()
      assert.deepEqual(byBag, bySql, '并集成员集合与旧形状逐枚相同（数组序由本件声明，判据只看成员）')

      const perRole = await rolePermsByRoleForRequest({ state: {} } as any, ids)
      assert.deepEqual(perRole.get(Number(r1.id)), ['item.manage', 'leave.supervise'])
      assert.deepEqual(perRole.get(Number(r3.id)), [], 'permissions 不是合法 JSON ⇒ []')
      assert.deepEqual(perRole.get(Number(r4.id)), [], 'permissions 为空列 ⇒ []')
    } finally {
      // roles 是全库单表，不留非法形状的枚：服务端权限查询里有 raw SQL 的
      // JSON_CONTAINS(permissions)，MySQL 遇非法 JSON 直接报 3141 ⇒ 同库后续每笔权限请求都 500。
      await Roles.query().whereIn('id', made).delete()
    }
  })
})

// ── 组 3：事务内一律绕袋 ────────────────────────────────────────
test.group('grant-rows · 事务内不读也不写袋（未提交授权必须被读到）', () => {
  test('成员行：trx 腿读到事务内未提交的身份行；袋视图仍为已提交态且不污染', async () => {
    const { team } = await makeTeam()
    const user = await UserFactory.merge({ openid: `gr_trx1_${uniq()}` }).create()
    const role = await makeRole(['task.manage'])
    await seedMember({ teamId: team.id, userId: user.id, role: 'staff', status: 'active' })

    const bag: any = { state: {} }
    const cached = await actorMemberRowsForRequest(bag, user)
    assert.equal(cached.length, 1)

    const second = (await makeTeam('测试店B')).team
    const trx = await db.transaction()
    try {
      // 事务内新增一枚**另一个租户**的身份行（同租户会撞 `(openid, team_id)` 唯一索引）
      await seedMember({ teamId: second.id, userId: user.id, role: Number(role.id), status: 'active' }, trx)

      const viaTrx = await actorMemberRowsForRequest(bag, user, trx)
      assert.equal(viaTrx.length, 2, '事务内的未提交身份行必须被读到——袋里没有它')
      assert.notEqual(viaTrx, cached, 'trx 腿必须现取，禁返回袋内数组')

      const byBag = await actorMemberRowsForRequest(bag, user)
      assert.equal(byBag.length, 1, '同一袋的无 trx 视图仍是已提交态')
      assert.equal(
        bagValue(bag.state, '_cachedMembershipRows').rows,
        cached,
        'trx 腿禁写袋：袋里仍是那条无 trx 的预取',
      )
    } finally {
      await trx.rollback().catch(() => {})
    }

    assert.equal((await actorMemberRowsForRequest(bag, user)).length, 1, '回滚后已提交态不变')
  })

  test('角色权限点：trx 腿读到未提交的权限改动；袋视图仍旧值', async () => {
    const role = await makeRole(['item.manage'])
    const bag: any = { state: {} }
    const first = await rolePermsByRoleForRequest(bag, [Number(role.id)])
    const oldPerms = first.get(Number(role.id))
    assert.deepEqual(oldPerms, ['item.manage'])

    const trx = await db.transaction()
    try {
      await Roles.query({ client: trx }).where('id', role.id).update({
        permissions: JSON.stringify(['task.manage', 'approval.view']),
      })

      const viaTrx = await rolePermsByRoleForRequest(bag, [Number(role.id)], trx)
      assert.ok(
        viaTrx.get(Number(role.id))!.includes('task.manage'),
        '事务内改了权限点必须被读到——否则同事务里的鉴权判定按旧值放行/拒绝',
      )

      const unionTrx = await rolePermsUnionForRequest(bag, [Number(role.id)], trx)
      assert.ok(unionTrx.includes('task.manage'), '并集版同判据')

      const byBag = await rolePermsByRoleForRequest(bag, [Number(role.id)])
      assert.deepEqual(byBag.get(Number(role.id)), ['item.manage'], '无 trx 视图走袋＝已提交态')
      assert.equal(
        bagValue(bag.state, '_cachedRolePermsByRole')[String(role.id)],
        oldPerms,
        'trx 腿禁写袋：袋内该角色仍是原数组引用',
      )
    } finally {
      await trx.rollback().catch(() => {})
    }
  })
})

// ── 组 4／5：两处消费面共袋（本批立意）＋共袋不改答案 ────────────
//
// 造数覆盖 visible-teams 的三条分支与 rbac 的两条判定：
//   S1 在册店（staff，active）／S2 店长店（内置 manager：task.manage ＋ approval.view）
//   S4 撤权店（manager 但已 removed，身上仍带着角色）⇒ 不可见、无权限点
async function makeCrew() {
  const user = await UserFactory.merge({ openid: `gr_crew_${uniq()}` }).create()
  const s1 = (await makeTeam('S1 在册店')).team
  const s2 = (await makeTeam('S2 店长店')).team
  const s4 = (await makeTeam('S4 撤权店')).team
  await seedMember({ teamId: s1.id, userId: user.id, role: 'staff', status: 'active' })
  await seedMember({ teamId: s2.id, userId: user.id, role: 'manager', status: 'active' })
  await seedMember({ teamId: s4.id, userId: user.id, role: 'manager', status: 'removed' })

  return { user, s1, s2, s4 }
}

/** 本组关心的两枚袋键（写方＝member-resolution ＋ grant-rows） */
const BAG_KEYS = [
  '_cachedMembershipRows',
  '_cachedRolePermsByRole',
] as const

function snapshot(state: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  for (const k of BAG_KEYS) out[k] = state[k]
  return out
}

test.group('grant-rows · rbac 与 visible-teams 共用同一枚袋（第十八批立意）', () => {
  test('白名单先跑 ⇒ 逐店权限解析不再重取身份行', async () => {
    const { user, s2 } = await makeCrew()
    const ctx = ctxOf(user)

    await getVisibleTeamIds(ctx)
    const before = snapshot(ctx.state)
    assert.ok(before._cachedMembershipRows, '白名单一趟须把身份行写进袋')

    await loadPerms(ctx, s2.id)
    await effectivePermsForTeam(ctx, s2.id)
    const after = snapshot(ctx.state)

    assert.equal(
      after._cachedMembershipRows,
      before._cachedMembershipRows,
      '_cachedMembershipRows：rbac 侧必须复用白名单写入的同一枚袋值（引用不变即没有再发 SQL）',
    )
  })

  test('rbac 先跑 ⇒ 白名单复用袋值（方向对称，非只钉一侧）', async () => {
    const { user, s2 } = await makeCrew()
    const ctx = ctxOf(user)

    await loadPerms(ctx, s2.id)
    const before = snapshot(ctx.state)
    assert.ok(before._cachedMembershipRows, '逐店解析一趟即写入身份行')
    assert.ok(before._cachedRolePermsByRole, '逐店解析同时把角色权限点写进袋（角色长在成员行上，一步可达）')

    await getVisibleTeamIds(ctx)
    const after = snapshot(ctx.state)
    for (const k of BAG_KEYS) {
      assert.equal(after[k], before[k], `${k}：白名单侧复用 rbac 写入的袋值`)
    }
  })

  test('角色权限点袋：先灌一枚合法角色，loadPerms 只补缺位、不推倒重来', async () => {
    const { user, s2 } = await makeCrew()
    const ctx = ctxOf(user)

    // 先灌一枚与本次判定相关的角色（S2 的 manager），再灌一枚不存在的 id 造缺位
    await rolePermsUnionForRequest(ctx, [1_000_000_002])
    const seeded = await rolePermsUnionForRequest(ctx, [BUILTIN_ROLE_IDS.role_builtin_manager])
    assert.ok(Array.isArray(seeded))
    const before = snapshot(ctx.state)

    await loadPerms(ctx, s2.id)
    const after = snapshot(ctx.state)
    assert.equal(
      after._cachedRolePermsByRole,
      before._cachedRolePermsByRole,
      '袋是同一枚字典对象——补查只在字典里加格，禁整枚替换（否则前面读过的角色白读）',
    )
  })

  test('请求隔离：两个 ctx 各付各的读（袋不得跨请求复用）', async () => {
    const { user, s2 } = await makeCrew()
    const a = ctxOf(user)
    const b = ctxOf(user)

    await getVisibleTeamIds(a)
    await loadPerms(b, s2.id)

    assert.notEqual(
      b.state._cachedMembershipRows,
      a.state._cachedMembershipRows,
      '不同请求的袋必须各自独立——跨请求复用＝把上一个请求读到的身份行当本请求现状',
    )
    assert.notEqual(b.state._cachedRolePermsByRole, a.state._cachedRolePermsByRole)
  })
})

test.group('grant-rows · 共袋不改变答案（冷袋 ⇄ 预热袋等价）', () => {
  test('预热袋后的可见店／权限点解析与冷袋逐字同结果', async () => {
    const { user, s1, s2, s4 } = await makeCrew()
    const teamIds = [s1, s2, s4].map((s) => Number(s.id))

    // 冷袋：每枚消费点各用一枚新 ctx
    const cold = ctxOf(user)
    const coldVisible = await getVisibleTeamIds(cold)
    const coldPerms = await Promise.all(teamIds.map((sid) => loadPerms(ctxOf(user), sid)))
    const coldEffective = await Promise.all(teamIds.map((sid) => effectivePermsForTeam(ctxOf(user), sid)))

    // 预热袋：先按「与消费点无关的顺序」把两件读灌满——第一发故意只灌一格缺位（不存在的
    // role id），第二发才灌真实角色 ⇒ 钉住「补查不改变答案」，不只是「命中缓存不改变答案」
    const warm = ctxOf(user)
    await actorMemberRowsForRequest(warm, user)
    await rolePermsUnionForRequest(warm, [1_000_000_002])
    await rolePermsUnionForRequest(warm, [BUILTIN_ROLE_IDS.role_builtin_manager]) // 内置 manager
    const warmVisible = await getVisibleTeamIds(warm)
    const warmPerms = await Promise.all(teamIds.map((sid) => loadPerms(warm, sid)))
    const warmEffective = await Promise.all(teamIds.map((sid) => effectivePermsForTeam(warm, sid)))

    assert.deepEqual(warmVisible, coldVisible, '可见店：预热袋与冷袋同结果')
    assert.deepEqual(warmPerms, coldPerms, 'loadPerms：预热袋与冷袋同结果')
    assert.deepEqual(warmEffective, coldEffective, 'effectivePerms：预热袋与冷袋同结果')

    // 造数本身落在这几条判据上（否则上面的等价只是两个空答案对拍）
    const byId = new Map(coldVisible.map((v) => [Number(v.team_id), v]))
    assert.equal(byId.get(Number(s1.id))!.is_view, false, '在册店直接可见')
    assert.equal(byId.get(Number(s2.id))!.role, 'manager', 'S2 挂内置 manager 档')
    assert.equal(byId.has(Number(s4.id)), false, '已 removed 的店不出现在可见集')
    assert.ok(coldPerms[1]!.includes('task.manage'), 'S2 的角色权限点解析到位')
    assert.deepEqual(coldPerms[2], [], 'S4（撤权店）权限点为空')
  })
})
