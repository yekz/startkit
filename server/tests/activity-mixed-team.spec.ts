// server/tests/activity-mixed-team.spec.ts — 列表卡内时间线在**混合多租户** rows 下的租户口径
//
// 锁的是什么（每条都对着一处会静默出错的实现，且都是「单店视图永远看不到」的那一面）：
//   ① 每行按**本行 team_id** 取 `system.list_activity_count`（租户可覆盖键），不整页取一个值：
//      旧实现 `new Set(rows.map(team_id)).size === 1 ? 该店 : null` —— 混合列表（全部店铺视图、
//      平台跨租户列表）一律回落平台值，各店自己的覆盖被静默忽略：A 店配 1、B 店配 2，却都按 3 裁。
//   ② 某租户配 0 = **该店的行**字段整个不出网，不是整页字段消失：
//      旧实现 `if (!n) return` 在混合列表里是「平台值配 0 才全灭」，新实现必须逐桶判定。
//   ③ 未配覆盖的租户继承平台值（租户层是「覆盖」不是「替代」，继承腿写错＝少配一店的租户全空）。
//   ④ 分桶键带租户前缀（`<teamId>:<moduleId>`），跨租户同号 module_id 的评论不互相串桶。
//      〔诚实标注〕task 域 `comments.module_id` 指向 `task_instances.id`（全局自增主键），**真实数据
//      两店不可能同号**，故本项是**契约钉**（防将来按租户序列／多态 module_type 出现同号），
//      不是当下可复现的线上故障；但要证明它，只能造同号 rows —— 故用合成 rows（不下 task_instances）。
//   ⑤ `team_id` 缺失／0 的历史行走 orphan 口径（`listActivityCount(null)`），不抛错、不用某店的值。
//
// 为什么不走 HTTP：`task.list` 一次只锁一个 team_id，混合列表是平台视图，走接口要造平台管理员与
// 跨租户聚合，成本高且会把「N 取值」埋进列表实现的细节里；`attachTaskFeed(rows)` 正是被覆盖的
// 那个函数，直调它的入参（含混合 team_id 的 rows）才能把口径钉在函数契约上。
// 配置走 ConfigService.configSet / configDelete（**本进程**内直接写 tenant_configs + 清缓存），
// 不走 admin.configUpdate：那条路改的是 **server 子进程**的缓存，本 spec 在主进程直调，看不到。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
// 引导腿必须排在读 `app.booted` 的服务之前（见 attach_ai_outside_transaction.spec.ts:24-29）。
import './factory_helper.js'

const Users = (await import('../app/models/Users.js')).default
const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const Comments = (await import('../app/models/Comments.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const { attachTaskFeed } = await import('../app/services/lib/ActivityFeed.js')
const { configSet, configDelete, listActivityCount } = await import('../app/services/ConfigService.js')

const nowISO = () => new Date().toISOString()
const KEY = 'system.list_activity_count'
/** canon 声明 min=0 / max=5。平台层先钉到 5，让「A=1 / B=2」与平台值、与彼此都不相等 ——
 *  这样任何一行若误取平台值或误取邻店值，条数断言立刻红，不会与平台默认值 3 巧合重合。 */
const PLATFORM_N = 5

async function makeUser(nickname: string): Promise<number> {
  const u = await Users.create({
    openid: `amt-${nickname}-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    nickname,
    display_name: nickname,
  })
  return Number(u.id)
}

async function createTeam(ownerId: number, tag: string): Promise<number> {
  // fixture-allow: createTeam # 本节按 users.id 精确写 teams.created_by 并自控成员播种，TeamFactory 会额外造一枚 owner user 打乱 users 清理面
  const st = await Teams.create({
    name: `混合租户时间线-${tag}`, address: '测试路31号', status: 'active', sort_order: 0,
    created_by: ownerId, version: 1, created_at: nowISO(), updated_at: nowISO(),
  })
  await seedMember({ teamId: st.id, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
  return st.id
}

/** 合成一行「任务单据」：`attachTaskFeed` 只读 id / team_id / verify_history，不碰 DB 单据表。 */
function rowOf(id: number, teamId: number | null, bySeat: number, prefix: string, count: number): Record<string, unknown> {
  const list = Array.from({ length: count }, (_, i) => ({
    at: `2027-05-0${i + 1} 10:00:00`, by: bySeat, status: 'submitted', summary: `${prefix}step${i + 1}`, note: '',
  }))
  return { id, team_id: teamId, verify_history: JSON.stringify(list) }
}

const textsOf = (row: Record<string, unknown>): string[] => ((row.activity_feed ?? []) as any[]).map((x) => x.text)

test.group('列表卡内时间线 · 混合多租户 rows 的 N 与分桶口径', (group) => {
  let ownerA = 0
  let ownerB = 0
  let ownerC = 0
  let userA = 0
  let userB = 0
  let userC = 0
  let teamA = 0
  let teamB = 0
  let teamC = 0
  let seatA = 0
  let seatB = 0
  let seatC = 0
  const userIds: number[] = []
  const teamIds: number[] = []

  group.setup(async () => {
    const tag = `${process.pid}-${Date.now()}`
    // 先建 users（拿 users.id），再建店，最后换成 members.id —— 与既有 spec 同一条造数腿：
    // `verify_history[].by` / `comments.user_id` 一律落 **members.id**，users.id 会被断言/解析错位。
    userA = await makeUser(`混合店A老板${tag}`)
    userB = await makeUser(`混合店B老板${tag}`)
    userC = await makeUser(`混合店C老板${tag}`)
    userIds.push(userA, userB, userC)
    teamA = await createTeam(userA, `A${tag}`)
    teamB = await createTeam(userB, `B${tag}`)
    teamC = await createTeam(userC, `C${tag}`)
    teamIds.push(teamA, teamB, teamC)
    ownerA = await memberIdOf(userA, teamA)
    ownerB = await memberIdOf(userB, teamB)
    ownerC = await memberIdOf(userC, teamC)
    seatA = ownerA
    seatB = ownerB
    seatC = ownerC
    // 平台层钉 5（configSet 会同时失效平台与全部租户层缓存）
    await configSet(KEY, String(PLATFORM_N), userA)
  })

  group.teardown(async () => {
    // 配置：先删三个租户的覆盖，再删平台值（回落 canon 默认 3），别把 5 留给后续 spec。
    for (const tid of [teamA, teamB, teamC]) {
      if (tid) await configDelete(KEY, userA, tid)
    }
    await configDelete(KEY, userA)
    // 数据：comments 的 user_id → members（RESTRICT），必须先清评论再删成员；
    // teams.created_by → users，故删店早于删 users。
    if (teamIds.length) {
      await Comments.query().whereIn('team_id', teamIds).delete()
      await Members.query().whereIn('team_id', teamIds).delete()
      await Teams.query().whereIn('id', teamIds).delete()
    }
    if (userIds.length) await Users.query().whereIn('id', userIds).delete()
  })

  test('混合列表：每行按本行 team_id 取 N（A=1、B=2），不取平台值', async () => {
    await configSet(KEY, '1', userA, teamA)
    await configSet(KEY, '2', userA, teamB)
    const rowA = rowOf(9101, teamA, seatA, 'A', 3)
    const rowB = rowOf(9201, teamB, seatB, 'B', 3)
    await attachTaskFeed([rowA, rowB])
    // A 店配 1：只留最新一条；B 店配 2：留最新两条（且仍按时间正序出网）
    assert.deepEqual(textsOf(rowA), ['Astep3'], `A 店应取本店 N=1: ${JSON.stringify(rowA.activity_feed)}`)
    assert.deepEqual(textsOf(rowB), ['Bstep2', 'Bstep3'], `B 店应取本店 N=2: ${JSON.stringify(rowB.activity_feed)}`)
    // 反向确认：两行都不等于平台值 5（若任一行回落平台值，上面条数断言已红，这条给出归因）
    assert.notEqual(PLATFORM_N, 1)
    assert.notEqual(PLATFORM_N, 2)
    // 作者名走 members 解析（by = members.id），混桶实现容易在这一列串到别店的人
    assert.ok(((rowA.activity_feed as any[]) ?? []).every((x) => x.author_name), '核验人姓名应解析出来')
  })

  /**
   * 反证对照：把**旧口径**的两处判定就地复刻，证明同一批夹具下旧实现会红。
   * 只复刻判定（「整页一个 N」与「裸 module_id 分桶」），不复制取数管线 —— 目的是让上面那条
   * 精确条数断言不是「怎么写都绿」：旧 N 在本夹具下等于平台值 5，A 行会拿到 3 条（≠1）。
   * 分桶腿同理：旧键 `Number(r.id)` 会让两店同号单共用一个桶（本文件 ④ 已用评论断言钉住新键）。
   */
  test('反证对照：旧口径「整页一个 N + 裸 module_id」在同一夹具下必然红', async () => {
    await configSet(KEY, '1', userA, teamA)
    await configSet(KEY, '2', userA, teamB)
    const rows = [rowOf(9501, teamA, seatA, 'A', 3), rowOf(9502, teamB, seatB, 'B', 3)]
    const teamIds = new Set(rows.map((r) => Number(r.team_id)))
    const oldN = await listActivityCount(teamIds.size === 1 ? [...teamIds][0] : null)
    assert.equal(oldN, PLATFORM_N, `旧口径在混合列表下取平台值 ${PLATFORM_N}: ${oldN}`)
    assert.equal(Math.min(3, oldN), 3, '旧口径给 A 行 3 条 —— 与「A 店配 1」冲突，断言必红')
    await attachTaskFeed(rows)
    assert.deepEqual(textsOf(rows[0]!), ['Astep3'], '本实现：A 行取本店 1 条')
    assert.deepEqual(textsOf(rows[1]!), ['Bstep2', 'Bstep3'], '本实现：B 行取本店 2 条')
  })

  test('某租户配 0：只有该店的行字段不出网，邻店行照常', async () => {
    await configSet(KEY, '0', userA, teamA)
    await configSet(KEY, '2', userA, teamB)
    const rowA = rowOf(9102, teamA, seatA, 'A', 3)
    const rowB = rowOf(9202, teamB, seatB, 'B', 3)
    await attachTaskFeed([rowA, rowB])
    // 旧实现的 `if (!n) return` 在「整页一个 N」下等价；改成逐桶后必须保留「该店配 0 = 该店字段缺省」
    assert.equal('activity_feed' in rowA, false, `A 店配 0 时字段应缺省（不是空数组）: ${JSON.stringify(rowA)}`)
    assert.deepEqual(textsOf(rowB), ['Bstep2', 'Bstep3'], `邻店不受 A 店 0 影响: ${JSON.stringify(rowB.activity_feed)}`)
  })

  test('未配覆盖的租户继承平台值（租户层是覆盖不是替代）', async () => {
    await configSet(KEY, '1', userA, teamA) // 只为证明继承与覆盖同屏共存；C 店不配
    const rowA = rowOf(9103, teamA, seatA, 'A', 3)
    const rowC = rowOf(9303, teamC, seatC, 'C', PLATFORM_N)
    await attachTaskFeed([rowA, rowC])
    assert.deepEqual(textsOf(rowA), ['Astep3'], `A 店覆盖值仍生效: ${JSON.stringify(rowA.activity_feed)}`)
    assert.equal(textsOf(rowC).length, PLATFORM_N, `C 店应继承平台值 ${PLATFORM_N}: ${JSON.stringify(rowC.activity_feed)}`)
  })

  test('分桶键带租户前缀：跨租户同号 module_id 的评论不互相串桶', async () => {
    await configSet(KEY, '2', userA, teamA)
    await configSet(KEY, '2', userA, teamB)
    // 两店各一条 module_id 都等于 1 的「任务」；评论按 team_id 各一条（comments 无 module_id 外键，
    // 故不必建真实单据行 —— 见文件头 ④ 的诚实标注）
    await Comments.create({
      team_id: teamA, module_type: 'task', module_id: 1, user_id: seatA,
      content: 'A店现场评论', created_at: '2027-05-01 11:00:00',
    } as any)
    await Comments.create({
      team_id: teamB, module_type: 'task', module_id: 1, user_id: seatB,
      content: 'B店现场评论', created_at: '2027-05-01 11:00:00',
    } as any)
    const rowA = rowOf(1, teamA, seatA, 'A', 1)
    const rowB = rowOf(1, teamB, seatB, 'B', 1)
    await attachTaskFeed([rowA, rowB])
    const aTexts = textsOf(rowA)
    const bTexts = textsOf(rowB)
    assert.ok(aTexts.includes('A店现场评论'), `A 店行应含本店评论: ${JSON.stringify(aTexts)}`)
    assert.ok(!aTexts.includes('B店现场评论'), `A 店行不得出现 B 店评论: ${JSON.stringify(aTexts)}`)
    assert.ok(bTexts.includes('B店现场评论'), `B 店行应含本店评论: ${JSON.stringify(bTexts)}`)
    assert.ok(!bTexts.includes('A店现场评论'), `B 店行不得出现 A 店评论: ${JSON.stringify(bTexts)}`)
    // 同号单各自的核验记录也必须留在本店行（histories 的键同样带租户前缀）
    assert.ok(aTexts.includes('Astep1') && !aTexts.includes('Bstep1'), `核验记录不得串桶: ${JSON.stringify(aTexts)}`)
    assert.ok(bTexts.includes('Bstep1') && !bTexts.includes('Astep1'), `核验记录不得串桶: ${JSON.stringify(bTexts)}`)
  })

  test('team_id 缺失／0 的历史行走 orphan 口径（平台值），不抛错', async () => {
    await configSet(KEY, '2', userA) // 平台层改 2，orphan 行应取它
    assert.equal(await listActivityCount(null), 2, '平台值应为 2（本用例前置）')
    const rowNull = rowOf(9401, null, seatA, 'N', 3)
    const rowZero = rowOf(9402, 0, seatA, 'Z', 3)
    await attachTaskFeed([rowNull, rowZero])
    assert.deepEqual(textsOf(rowNull), ['Nstep2', 'Nstep3'], `team_id=NULL 应走平台口径: ${JSON.stringify(rowNull)}`)
    assert.deepEqual(textsOf(rowZero), ['Zstep2', 'Zstep3'], `team_id=0 应走平台口径: ${JSON.stringify(rowZero)}`)
  })
})
