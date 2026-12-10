// tests/team_snapshot_ttl.spec.ts — `teams` 进程内 TTL 快照的袋语义、事务边界与谓词等价（第二十二批·候选丁乙）
//
// 本件钉的对象是 services/lib/team-snapshot.ts。它换掉了 auth/visible-teams.ts 的八枚 `teams` 读腿
// （效率审计 §二十八：`teams` 1,206 枚请求 2,767 枚查询＝ctx 袋收完后的按表最大面，
//  三趟恒定且与 actor 无关 ⇒ 同一批店被逐请求反复取）。换数据源的同时必须钉住四件事：
//   ① 袋语义：TTL 内二取同一引用（引用不变＝没再发 SQL）；显式失效即重装载；关停旗标逐次现查。
//   ② 事务边界：传 trx 一律不读也不写袋——事务内未提交的新店必须被自己看到（同 grant-rows 边界②）。
//   ③ 谓词等价：五枚出口与「旧形状」（inline 的 `Teams.query().where(...)`）逐枚同答案，
//      含软删店与装载四列（id／name／status／owner_id）的逐列对拍。
//   ④ 只读性：快照行 `Object.freeze`，消费方改不动 ⇒ 不会把状态带回下一次判定（§28.5b 否一的泄漏面）。
//
// 失效三层（第二十四批·甲乙并）：写侧名册八枚显式调用 ＋ 本文件末段那枚 Lucid 模型钩子（经实例的写自动作废袋）
// ＋ 小程序桥的三枚直写点。用例 ②/②b 分别钉「钩子生效」与「钩子管不到的那面」。
// 新鲜度代价（老板已裁的那一事）＝TTL 窗口内**三层都不认的写**不可见：query builder 级批量写（Lucid 批量语句零事件）、
// 直写 SQL（迁移／cron／手工 UPDATE）、跨进程（各进程各持一袋）。用例 ② 把这条正面钉成断言，禁下批把它当「等价性缺陷」悄悄改掉。
//
// 【本文件首行必须是 './ignitor-boot.js'】同 tests/grant-rows.spec.ts 头注：单跑/域跑时 FilesManager
// 按 localeCompare 排序 import，boot 文件（`ignitor-boot.ts`）可能被排到本件之后。
import './ignitor-boot.js'
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import db from '@adonisjs/lucid/services/db'
import { TeamFactory } from '../database/factories/team_factory.js'
import Teams from '../app/models/Teams.js'

import {
  SNAPSHOT_TTL_MS,
  activeTeamRows,
  invalidateTeamSnapshot,
  resetTeamSnapshotForTests,
  teamRowById,
  teamRowsByIds,
  teamSnapshotStatsForTests,
} from '../app/services/lib/team-snapshot.js'

let seq = 0
const uniq = () => `${Date.now().toString(36)}_${(seq++).toString(36)}`

async function makeTeam(extra: Record<string, unknown> = {}) {
  return await TeamFactory.merge({ name: `快照店_${uniq()}`, ...extra }).create()
}

test.group('teams 进程内 TTL 快照（候选丁乙）', (group) => {
  // 【禁只 delete 不还原】本件要开袋测袋语义，必须临时摘掉 `tests/bootstrap.ts` 里的
  // `TEAM_SNAPSHOT ??= '0'`。但 Japa 单进程按 JAPA_FILES 顺序串跑多个 spec，摘了不还 ⇒
  // 后续 spec 全程开袋，而它们的店靠 `TeamFactory.create()` 直写库（不经控制器失效点）⇒ 袋里
  // 没有那些店，跨 spec 的「冷袋 ⇄ 预热袋等价」判据成片失真（实测连坐
  // `tests/grant-rows.spec.ts` 一枚）。故 setup 记回原值、teardown 逐样还原。
  group.each.setup(() => {
    const prevSnapshot = process.env.TEAM_SNAPSHOT
    resetTeamSnapshotForTests()
    delete process.env.TEAM_SNAPSHOT
    return () => {
      resetTeamSnapshotForTests()
      if (prevSnapshot === undefined) delete process.env.TEAM_SNAPSHOT
      else process.env.TEAM_SNAPSHOT = prevSnapshot
    }
  })

  test('① 装载一次后 TTL 内二取同引用，计数只付一次 SQL', async () => {
    await makeTeam()
    const first = await activeTeamRows()
    const st1 = teamSnapshotStatsForTests()
    assert.equal(st1.misses, 1, '首取必未命中')
    assert.equal(st1.hits, 0)

    const second = await activeTeamRows()
    const st2 = teamSnapshotStatsForTests()
    assert.equal(st2.misses, 1, 'TTL 内二取不得再装载')
    assert.equal(st2.hits, 1)
    // 出口每次 `.filter()` 出新数组（禁把派生数组本身当袋），但**行对象引用**必须同一枚
    assert.ok(first.length > 0 && second.length > 0)
    assert.ok(first.every((r, i) => r === second[i]), '同袋＝行引用不变（引用变了才等于又发了一枚 SQL）')
    assert.ok(Array.isArray(second) && second.length >= 1)
  })

  test('② 三层之外的写才留下 TTL 窗口（在册代价面），显式失效立即重装载', async () => {
    await makeTeam()
    await activeTeamRows()
    const before = teamSnapshotStatsForTests().misses

    // query builder 级批量写＝Lucid 的 `query_builder/index.js` 只 run find/fetch/paginate 三枚钩子，
    // 批量 update 零事件 ⇒ 既不经名册也不经模型钩子（`after:save` 挂在实例通路上）。
    // 这一面是老板已裁的固有代价，禁当「等价性缺陷」悄悄改掉（要收它只能靠 TTL 归零或写侧全上收）。
    const stopped = await makeTeam()
    await activeTeamRows() // 上面的实例写作废了袋，先把它装载回来，下面的「陈旧」才是可判的
    const baseMisses = teamSnapshotStatsForTests().misses
    await Teams.query().where('id', stopped.id).update({ status: 'inactive' })
    const stale = await activeTeamRows()
    assert.equal(teamSnapshotStatsForTests().misses, baseMisses, 'query 级批量写不得触发重装载（无钩子＝袋照旧）')
    assert.ok(stale.some((r) => Number(r.id) === Number(stopped.id)),
      'TTL 内仍读旧袋＝在册代价面（库里已 inactive，袋里还是 active）')

    invalidateTeamSnapshot()
    const fresh = await activeTeamRows()
    assert.equal(teamSnapshotStatsForTests().misses, baseMisses + 1)
    assert.ok(!fresh.some((r) => Number(r.id) === Number(stopped.id)), 'invalidate 后按已提交态重装载')
    assert.ok(teamSnapshotStatsForTests().misses > before)
  })

  test('②b 经模型的实例写自动作废袋（G-SS-13 钩子的运行时证据）', async () => {
    const one = await makeTeam()
    await activeTeamRows()
    assert.equal(teamSnapshotStatsForTests().loaded, true, '前置：袋处于已装载态')

    // 实例 save（`_insert`/`_update` 两路都 run `after:save`）⇒ 钩子即时作废，禁等 TTL
    one.name = `${one.name}_改`
    await one.save()
    assert.equal(teamSnapshotStatsForTests().loaded, false, 'after:save 钩子未生效 ⇒ 名册之外的实例写只能靠 TTL 兜')

    await activeTeamRows()
    assert.equal(teamSnapshotStatsForTests().loaded, true)

    // 实例 delete（含 Lucid 的硬删腿；本仓软删走 save，已由上面那枚覆盖）
    const gone = await makeTeam()
    await activeTeamRows()
    assert.equal(teamSnapshotStatsForTests().loaded, true, '前置：装载后读得到刚建的店')
    assert.ok((await activeTeamRows()).some((r) => Number(r.id) === Number(gone.id)))
    await gone.delete()
    assert.equal(teamSnapshotStatsForTests().loaded, false, 'after:delete 钩子未生效')
    assert.ok(!(await activeTeamRows()).some((r) => Number(r.id) === Number(gone.id)),
      '硬删后下次读即重装载 ⇒ 删掉的店不会在 TTL 窗口里继续可见')
  })

  test('③ 事务腿既不读袋也不写袋，且必须看到本事务未提交的新店', async () => {
    // 已提交态＝这家店是 inactive（袋里也是 inactive）；事务里把它改成 active 但未提交
    const flipped = await makeTeam({ status: 'inactive' })
    // 建店走实例写 ⇒ ②b 那枚 `after:save` 钩子会作废袋，故这里显式装载一次
    // （否则「绕袋断言」可被空袋假绿：`loaded` 恒 false，事务腿写没写袋都看不出来）
    await activeTeamRows()
    const statsBefore = teamSnapshotStatsForTests()
    const loadedBefore = statsBefore.loaded
    assert.equal(loadedBefore, true, '前置：袋必须处于已装载态')
    const trx = await db.transaction()
    try {
      await Teams.query({ client: trx }).where('id', flipped.id).update({ status: 'active' })

      const viaTrx = await activeTeamRows(trx)
      assert.ok(viaTrx.some((r) => Number(r.id) === Number(flipped.id)),
        '事务内未提交的启店必须被自己读到——否则同事务的鉴权判定按旧态放行/拦死')

      const statsAfter = teamSnapshotStatsForTests()
      assert.equal(statsAfter.misses, statsBefore.misses, '事务腿不得触发装载')
      assert.equal(statsAfter.bypasses, statsBefore.bypasses + 1)
      assert.equal(statsAfter.loaded, loadedBefore, '事务结果不得写进袋')

      const viaBag = await activeTeamRows()
      assert.ok(!viaBag.some((r) => Number(r.id) === Number(flipped.id)),
        '无 trx 视图仍是已提交态（停用店不得因事务腿进袋）')
    } finally {
      await trx.rollback().catch(() => {})
    }
    const afterRollback = await activeTeamRows()
    assert.ok(!afterRollback.some((r) => Number(r.id) === Number(flipped.id)), '回滚后已提交态不变')
  })

  test('④ 五枚出口与旧形状逐枚同答案（等价性，不做这步就是改判据）', async () => {
    const owner = await makeTeam()
    await makeTeam()
    await makeTeam({ status: 'inactive' })
    invalidateTeamSnapshot()

    const legacyActive = await Teams.query().where('status', 'active').exec()
    const cachedActive = await activeTeamRows()
    assert.deepEqual(
      [...cachedActive].map((r) => Number(r.id)).sort((x, y) => x - y),
      legacyActive.map((s) => Number(s.id)).sort((x, y) => x - y),
      '活店白名单必须与逐列 SQL 谓词同集合',
    )

    const someIds = legacyActive.map((s) => Number(s.id)).slice(0, 3)
    const legacyByIds = await Teams.query().whereIn('id', someIds).exec()
    const cachedByIds = await teamRowsByIds(someIds)
    assert.deepEqual(cachedByIds.map((r) => Number(r.id)).sort((x, y) => x - y),
      legacyByIds.map((s) => Number(s.id)).sort((x, y) => x - y))

    const legacyOne = await Teams.query().where('id', owner.id).first()
    const cachedOne = await teamRowById(Number(owner.id))
    assert.deepEqual({ id: cachedOne?.id, status: cachedOne?.status, name: cachedOne?.name },
      { id: legacyOne?.id, status: legacyOne?.status, name: legacyOne?.name })
    assert.equal(await teamRowById(0), null, '取不到返回 null（旧形状 .first() 同形）')

    // 【原「按 owner_id 取店」出口随列删除】`teams` 表已无承载老板的单人列
    //（「谁是老板」一律读成员行，见 services/lib/team-snapshot.ts 头注与 TeamSnapshotRow），
    // 故 `teamRowsByOwnerIds` 出口一并下线，本档不再有可对拍的旧形状——不是漏测，是判据不存在了。

    //  随团队组删除：原「私有店判定与 SQL 布尔谓词同集合」断言随
  })

  test('⑤ 快照行只读（Object.freeze），消费方改不动袋', async () => {
    await makeTeam()
    const rows = await activeTeamRows()
    const victim = rows[0] as { status: string }
    assert.throws(() => { victim.status = 'hacked' }, TypeError, '冻结行赋值在 strict 下必抛')
    const again = await activeTeamRows()
    assert.notEqual(again[0]!.status, 'hacked')
  })

  test('⑥ 关停旗标 TEAM_SNAPSHOT=0 ⇒ 逐次现查、袋不写（应急退路可用）', async () => {
    await makeTeam()
    process.env.TEAM_SNAPSHOT = '0'
    const a = await activeTeamRows()
    const b = await activeTeamRows()
    const st = teamSnapshotStatsForTests()
    assert.equal(st.bypasses, 2)
    assert.equal(st.loaded, false, '旗标置 0 时不得写袋')
    assert.notEqual(a, b, '两次各发一枚 SQL ⇒ 不同引用')
    delete process.env.TEAM_SNAPSHOT
  })

  test('⑦ TTL 常量在册最短档，且守卫钉着上界', async () => {
    assert.equal(SNAPSHOT_TTL_MS, 30_000, '改 TTL 须同步 tests/test_team_snapshot_guard.py 与 §三十二-32.5')
  })

  test('⑧ 接线后 auth 链答案不变：冷袋与预热袋的可见店集 deepEqual', async () => {
    const { getTenantTeamIds, getVisibleTeamIds } = await import('../app/auth/visible-teams.js')
    const { UserFactory } = await import('../database/factories/user_factory.js')
    const { seedMember } = await import('./fixtures/member-seed.js')

    const owner = await UserFactory.merge({ openid: `snap_owner_${uniq()}` }).create()
    const team = await TeamFactory.merge({
      name: `快照接线店_${uniq()}`, created_by: owner.id,
    }).create()
    await seedMember({ userId: owner.id, teamId: team.id, role: 'owner', status: 'active' })

    // 【身份域归一】伪 ctx 必须带 openid：`auth_user.id` 在 B 端登录腿是 users.id，
    //   而成员行/老板判据读的是 members.id——只有 openid 是跨身份域的稳定锚。
    //   不带 openid 的伪 ctx 取不到任何成员行 ⇒ 可见店集恒空（旧写法是归一前的老口径）。
    const ctxOf = () => ({
      auth_user: { id: Number(owner.id), openid: owner.openid, primary_team_id: null }, state: {},
    } as never)
    const coldVisible = await getVisibleTeamIds(ctxOf())
    const coldTenant = await getTenantTeamIds(ctxOf())

    await activeTeamRows() // 预热快照袋（第二枚 ctx 走的是已装载的袋）
    const warmVisible = await getVisibleTeamIds(ctxOf())
    const warmTenant = await getTenantTeamIds(ctxOf())

    assert.deepEqual(warmVisible.map((v) => Number(v.team_id)).sort((x, y) => x - y),
      coldVisible.map((v) => Number(v.team_id)).sort((x, y) => x - y),
      '预热快照袋不得改变可见店集')
    assert.deepEqual([...warmTenant].sort((x, y) => x - y), [...coldTenant].sort((x, y) => x - y),
      '预热快照袋不得改变租户并集')
    assert.ok(coldTenant.includes(Number(team.id)), '老板店必在租户集内（快照读的就是 owner_id）')
  })

  test('⑨ 冻结件 requirePrimaryShopTeam 的活店读腿与旧形状逐枚同答案（第二十三批接袋面）', async () => {
    const { requirePrimaryShopTeam } = await import('../app/auth/team-access.js')
    const { UserFactory } = await import('../database/factories/user_factory.js')
    const { seedMember } = await import('./fixtures/member-seed.js')

    const owner = await UserFactory.merge({ openid: `snap_frozen_${uniq()}` }).create()
    const a = await TeamFactory.merge({ name: `冻结袋店A_${uniq()}`, created_by: owner.id }).create()
    const b = await TeamFactory.merge({ name: `冻结袋店B_${uniq()}`, created_by: owner.id }).create()
    const stopped = await TeamFactory.merge({
      name: `冻结袋店C_${uniq()}`, created_by: owner.id, status: 'inactive',
    }).create()
    for (const s of [a, b, stopped]) {
      await seedMember({ userId: owner.id, teamId: s.id, role: 'owner', status: 'active' })
    }
    invalidateTeamSnapshot()

    // 谓词对拍：袋派生（teamRowsByIds → filter active）与旧形状（whereIn + status='active'）同集合
    const ids = [Number(b.id), Number(stopped.id), Number(a.id)] // 故意乱序入参
    const legacy = await Teams.query().whereIn('id', ids).where('status', 'active').exec()
    const bagIds = (await teamRowsByIds(ids)).filter((r) => r.status === 'active').map((r) => Number(r.id))
    assert.deepEqual(bagIds, legacy.map((s) => Number(s.id)).sort((x, y) => x - y),
      '活店 id 集与顺序必须同形（顺序敏感＝"首个可见店"回退腿，§32.8 第二条在册）')
    assert.ok(!bagIds.includes(Number(stopped.id)), '停用店两型一律排除')

    // 行为对拍：冷袋 ⇄ 预热袋，经冻结件解析出的店／角色逐字同答案
    // 【身份域归一】伪 ctx 必须带 openid：`auth_user.id` 在 B 端登录腿是 users.id，
    //   而成员行/老板判据读的是 members.id——只有 openid 是跨身份域的稳定锚。
    //   不带 openid 的伪 ctx 取不到任何成员行 ⇒ 可见店集恒空（旧写法是归一前的老口径）。
    const ctxOf = () => ({
      auth_user: { id: Number(owner.id), openid: owner.openid, primary_team_id: null }, state: {},
    } as never)
    const cold = await requirePrimaryShopTeam(ctxOf(), { team_id: Number(a.id) })
    await activeTeamRows()
    const warm = await requirePrimaryShopTeam(ctxOf(), { team_id: Number(a.id) })
    assert.equal(Number(warm.team.id), Number(cold.team.id), '预热袋不得改变解析出的店')
    assert.equal(warm.role, cold.role)
    assert.deepEqual([...warm.perms].sort(), [...cold.perms].sort(), '权限点集不得因接袋而变')
  })
})
