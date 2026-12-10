// tests/task_list_filter_pushdown.spec.ts — task.list 过滤+分页下推回归（修「任务消失」）
//
// 真实故障场景（老板实证）：店员曾玲新建任务并完成后，「我负责的/我创建的/我关注的」三个视角
// 全都不见这张任务 —— 就像凭空消失。
//
// 复现机制（本 spec 的锁定目标）：店铺任务多时（> 一页），列表按 due_at DESC 分页返回；
// 修复前 controller 不透传 page/page_size/completed/relation → 服务端永远只回「全店第 1 页」；
// 前端三个 tab 与完成态在「已加载的第 1 页」上做客户端过滤 → 只要任务 due_at 排序落在
// 第 1 页之外（新建时填了较早的到期时间、或存量数据把新任务挤出前列），切任何 tab、
// 选任何完成态都看不到它 = 「任务消失」。
//
// 本 spec 造 24 条 due 排在未来的存量任务占满第 1 页，店员新建的第 25 张（due 在过去）
// 必被挤出第 1 页 —— 逐字节还原上述场景。任何一条回到旧实现都会红。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
// 跨进程时钟旋钮（批 U3 甲）：本 spec 的受试对象是 spawn 出去的独立 server 进程
// （`bootstrap.ts:2`「全局只启一次，所有测试共享」），spec 侧单独 `freezeTime()` 换不到它的
// `Date`，而 server 侧 `TaskService.ts:111/746 localWallDay()` 读的正是那个进程的墙钟
// ⇒ 本地跨零点跑批时「spec 算的今天」与「server 算的今天」分家，下面的今日时间轴必红。
// 解法是两侧跟同一个值：`TEST_FIXED_TIME` 一设，server 子进程在 `--require` 预载件里
// 把自己冻到该时刻，spec 侧再冻到同一个时刻（`serverFixedTime()` 只是读取口，不是决定口）。
// 未设该变量＝本组走真实时钟、行为与改造前一字不变（别改成固定字面量，那会把两侧静默错开）。
import { freezeTime, restoreFrozenTime, serverFixedTime } from './helpers.js'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const nowISO = () => new Date().toISOString()
/** 整轮套件的钉钟值（null＝没开旋钮）。server 侧已用同一个值冻自己，这里只是让两侧同源。 */
const FIXED_TIME = serverFixedTime()

async function login(code: string, nickname = `TF-${code}`): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname }),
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

test.group('任务消失复现（完成/创建后三视角可见，过滤分页下推）', (group) => {
  let ownerToken = ''
  let ownerId = 0
  /** 席位主键（members.id）——人员列取值域；`ownerId`/`clerkId` 是 users.id，禁混用 */
  let ownerSeatId = 0
  let clerkSeatId = 0
  let clerkToken = ''
  let clerkId = 0
  let teamId = 0
  let ghostId = 0
  let ghostCompleted = false

  const GHOST = '曾玲的已完成任务'

  // 旋钮开着才冻：种子（`nowISO()`）与断言里的「今天」都从同一枚 FIXED_TIME 起算，与 server 侧同源。
  // teardown 无条件还原＝`restoreFrozenTime()` 幂等，且 Japa 同进程跑完所有 spec，不还原会污染后续。
  group.each.setup(() => {
    if (FIXED_TIME !== null) freezeTime(FIXED_TIME)
  })
  group.each.teardown(() => {
    restoreFrozenTime()
  })

  /** completeInstance 不幂等（二次 409）→ 组内共享一次性完成状态 */
  async function ensureCompleted() {
    if (ghostCompleted) return
    const done = await api(clerkToken, 'task.complete', { team_id: teamId, instance_id: ghostId })
    assert.equal(done.code, 0, `店员完成任务应成功: ${JSON.stringify(done)}`)
    ghostCompleted = true
  }

  group.setup(async () => {
    const owner = await login(`tf-owner-${process.pid}-${Date.now()}`)
    const clerk = await login(`tf-clerk-${process.pid}-${Date.now()}`)
    ownerToken = owner.token
    ownerId = owner.userId
    clerkToken = clerk.token
    clerkId = clerk.userId

    const team = await Teams.create({
      name: `任务消失复现店-${process.pid}-${Date.now()}`, address: '测试路1号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = team.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    // 【取值域】不要把 `ownerId` 本体改写成席位主键：本组外层 `ownerId` 是 users.id，
    //   后续各组还要拿它去 `seedMember({ userId })`——覆写会让下一组按「users.id = 席位号」查人，
    //   直接抛 `users 表无 id=N 的行`。席位主键单列变量。
    ownerSeatId = await memberIdOf(ownerId, teamId)
    await seedMember({ teamId: teamId, userId: clerkId, role: 'staff', status: 'active', joinedAt: nowISO() })
    // 店员也要换成席位主键：`assignee_ids: [clerkId]` 落的是 members.id 域
    clerkSeatId = await memberIdOf(clerkId, teamId)

    // ── 还原故障现场：店内已有 24 条 due_at 在未来的任务（按 due_at DESC 占满第 1 页 20 条还有余）──
    for (let i = 1; i <= 24; i++) {
      const day = String(i).padStart(2, '0')
      const r = await api(ownerToken, 'task.create', {
        team_id: teamId, name: `存量任务-${day}`, due_at: `2027-01-${day} 18:00:00`,
        assignee_ids: [ownerSeatId],
      })
      assert.equal(r.code, 0, `存量任务 ${day} 应建成功: ${JSON.stringify(r)}`)
    }

    // ── 店员新建一张任务，到期时间填了很早的过去日期（真实用户常有此操作）→ due_at DESC 排全店第 25 位 ──
    const created = await api(clerkToken, 'task.create', {
      team_id: teamId, name: GHOST, due_at: '2026-01-01 09:00:00',
      assignee_ids: [clerkSeatId],
    })
    assert.equal(created.code, 0, `店员建任务应成功: ${JSON.stringify(created)}`)
    ghostId = created.data.instance_id

    // 修复前的症状①（刚创建就能看到它）：旧实现 relation 被丢弃 → 返回「全店第 1 页」20 条
    // 存量任务，客户端再按 creator=店员 筛 → 0 条命中 = 消失。
    // 下推后：服务端按人筛，店员自己的任务不受全店第 1 页窗口限制。
    const mine = await api(clerkToken, 'task.list', { team_id: teamId, relation: 'mine' })
    assert.equal(mine.code, 0)
    assert.ok(
      mine.data.instances.some((i: any) => i.name === GHOST),
      '新建任务 due 排全店第 25 位时，relation=mine 必须能直接命中（旧实现返回全店第 1 页 → 此断言必红）',
    )
  })

  group.teardown(async () => {
    const TaskInstances = (await import('../app/models/TaskInstances.js')).default
    await TaskInstances.query().where('team_id', teamId).delete()
  })

  test('完成后切「已完成」视角必命中（completed 下推分页前；旧实现 controller 丢 completed 参数 → 全店第 1 页无一完成 → 必红）', async () => {
    await ensureCompleted()

    const r = await api(clerkToken, 'task.list', { team_id: teamId, completed: true })
    assert.equal(r.code, 0)
    assert.equal(r.data.total, 1, `已完成视角 total 应为 1，实际 ${r.data.total}`)
    assert.equal(r.data.instances[0]?.name, GHOST, '已完成视角第一条必须是刚完成的那张任务')
  })

  test('「我负责的」tab + 已完成 → 命中（relation 与 completed 双下推组合）', async () => {
    await ensureCompleted()
    const r = await api(clerkToken, 'task.list', { team_id: teamId, relation: 'mine', completed: true })
    assert.equal(r.code, 0)
    assert.deepEqual(r.data.instances.map((i: any) => i.name), [GHOST])
  })

  test('「我创建的」tab → 能看到自己的任务（旧实现客户端在全店第 1 页上筛 creator_id，第 25 位的筛不出 = 消失）', async () => {
    const r = await api(clerkToken, 'task.list', { team_id: teamId, relation: 'created' })
    assert.equal(r.code, 0)
    assert.equal(r.data.total, 1, '店员创建过的任务仅此一张')
    assert.equal(r.data.instances[0]?.name, GHOST)
  })

  test('店员视角不泄漏他人任务：relation=mine 翻遍 3 页只见自己（存量 24 条挂 owner）', async () => {
    const seen = new Set<string>()
    for (const page of [1, 2, 3]) {
      const r = await api(clerkToken, 'task.list', { team_id: teamId, relation: 'mine', page, page_size: 10 })
      for (const i of r.data.instances) seen.add(i.name)
    }
    assert.equal(seen.size, 1, `店员 mine 视角应只见 1 条，实际 ${[...seen]}`)
    assert.ok(seen.has(GHOST))
  })

  test('page/page_size 透传：owner 存量 24 条 mine+未完成 = 3 页无重叠无遗漏（旧实现永远返回同一批第 1 页）', async () => {
    const pages: string[][] = []
    let total = 0
    for (const page of [1, 2, 3]) {
      const r = await api(ownerToken, 'task.list', { team_id: teamId, relation: 'mine', completed: false, page, page_size: 10 })
      assert.equal(r.code, 0)
      total = r.data.total
      pages.push(r.data.instances.map((i: any) => i.name))
    }
    assert.equal(total, 24, 'owner mine+未完成 应恰为 24 条存量')
    assert.equal(pages[0]!.length, 10)
    assert.equal(pages[1]!.length, 10)
    assert.equal(pages[2]!.length, 4, '末页应为余数 4 条（第 3 页被旧实现吞成第 1 页内容）')
    const all = pages.flat()
    assert.equal(new Set(all).size, 24, '三页并集不得有重复（旧实现翻页重复 = 客户端 concat 出双倍数据）')
  })

  test('默认参数保持旧契约：不传 relation/completed → 第 1 页 20 条 + total 全量 + overdue_count/today_count 数字（回归保护）', async () => {
    const r = await api(ownerToken, 'task.list', { team_id: teamId })
    assert.equal(r.code, 0)
    assert.equal(r.data.instances.length, 20)
    assert.equal(r.data.total, 25, 'owner 全店可见 25 条')
    assert.equal(typeof r.data.overdue_count, 'number')
    assert.equal(typeof r.data.today_count, 'number', 'today_count 必须随响应下发（列表角标数据源）')
  })

  test('角标计数不随翻页变化：第 1 页与第 2 页 total/overdue_count/today_count 恒等（修「越滚越大」）', async () => {
    const p1 = await api(ownerToken, 'task.list', { team_id: teamId, relation: 'mine', completed: false, page: 1, page_size: 10 })
    const p2 = await api(ownerToken, 'task.list', { team_id: teamId, relation: 'mine', completed: false, page: 2, page_size: 10 })
    assert.equal(p1.code, 0)
    assert.equal(p2.code, 0)
    assert.equal(p2.data.total, p1.data.total, 'total 是全量口径，不得随页变化')
    assert.equal(p2.data.overdue_count, p1.data.overdue_count, 'overdue_count 同作用域全量统计，翻页恒定')
    assert.equal(p2.data.today_count, p1.data.today_count, 'today_count 同作用域全量统计，翻页恒定')
  })

  test('time_scope=today 今日时间轴：含边界/排 null/排完结/从早到晚/一次拉全/total 即今日条数（2026-09-11）', async () => {
    // 专属商店避免与既有用例的 2027 存量相互污染
    const today = (new Date())
    const y = today.getFullYear()
    const mo = String(today.getMonth() + 1).padStart(2, '0')
    const d = String(today.getDate()).padStart(2, '0')
    const todayDate = `${y}-${mo}-${d}`
    const fm = (dt: Date) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
    const yesterday = fm(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1))
    const tomoDate = fm(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1))

    // 【为何另起一个老板】会话的 `auth_user.id` 是该微信**首个 active 席位行**的主键。
    //   本组若沿用外层 owner（他此前已在本文件别处建过店、拿到更早的席位），则
    //   `task.complete` 的「仅任务负责人可操作」按 actor.id 比对时对不上本组新席位 → 恒 403。
    //   故本组自带一位全新老板，让「会话席位」与「本店席位」是同一行。
    const tsOwner = await login(`tlfp-ts-${process.pid}-${Date.now()}`, '今日轴老板')
    const tsToken = tsOwner.token
    const tsUserId = tsOwner.userId
    const team = await Teams.create({
      name: `今日时间轴店-${process.pid}-${Date.now()}`, address: '测试路2号', status: 'active', sort_order: 0, created_by: tsUserId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    const tsTeamId = team.id
    await seedMember({ teamId: tsTeamId, userId: tsUserId, role: 'owner', status: 'active', joinedAt: nowISO() })
    const ownerSeatTs = await memberIdOf(tsUserId, tsTeamId)

    // 写建 5 条：今日 00:00:00（边界含）/ 今日 09:00 / 今日 23:59:59 / 今日 null（不建）→ 另建昨日与次日边界外并在商品名中体现
    // 已完结今日任务（verified 由 complete 动作造出，任务创建后初始 pending）
    const mk = async (name: string, dueAt: string | null) => {
      const r = await api(tsToken, 'task.create', { team_id: tsTeamId, name, due_at: dueAt, assignee_ids: [ownerSeatTs] })
      assert.equal(r.code, 0, `建 ${name} 应成功: ${JSON.stringify(r)}`)
      return r.data.instance_id as number
    }
await mk('今日边界早', `${todayDate} 00:00:00`)
await mk('今日中段', `${todayDate} 09:00:00`)
await mk('今日深夜', `${todayDate} 23:59:59`)
    const doneId = await mk('今日已完成', `${todayDate} 10:00:00`)
    await mk('昨日不入', `${yesterday} 12:00:00`)
    await mk('次日不入', `${tomoDate} 00:00:00`)

    // 已完成今日任务
    const done = await api(tsToken, 'task.complete', { team_id: tsTeamId, instance_id: doneId })
    assert.equal(done.code, 0, `完成今日任务应成功: ${JSON.stringify(done)}`)

    // 不传 time_scope：保持旧行为（分页、全量、today_count 角标）
    const normal = await api(tsToken, 'task.list', { team_id: tsTeamId, relation: 'mine', completed: false })
    assert.equal(normal.code, 0)
    assert.equal(normal.data.today_count, 3, 'today_count 角标 = 今日未完结 3 条（00:00/09:00/23:59；已完成与 null 不计）')

    // time_scope=today：一次拉全，无分页
    const todayR = await api(tsToken, 'task.list', {
      team_id: tsTeamId, relation: 'mine', completed: false,
      page: 1, page_size: 2, // 传分页也应被忽略
      time_scope: 'today',
    })
    assert.equal(todayR.code, 0)
    const names = (todayR.data.instances as Array<{ name: string }>).map((i) => i.name)
    assert.equal(todayR.data.total, 3, 'today total = 今日未完结条数')
    assert.equal(names.length, 3, '一次拉全（无视 page_size=2）')
    assert.deepEqual(names, ['今日边界早', '今日中段', '今日深夜'], '从早到晚按 due_at 排序')
    assert.equal(todayR.data.today_count, 3, 'today_count 角标与今日行集一致')

    // time_scope=bad：忽略，保持分页旧行为（fail-closed）
    const bad = await api(tsToken, 'task.list', { team_id: tsTeamId, relation: 'mine', completed: false, page: 1, page_size: 2, time_scope: 'bad' })
    assert.equal(bad.code, 0)
    assert.equal(bad.data.instances.length, 2, 'time_scope=bad 忽略，回到分页')

    // 清理本用例商店数据
    const TaskInstances = (await import('../app/models/TaskInstances.js')).default
    await TaskInstances.query().where('team_id', tsTeamId).delete()
  })

  // 批 L-15 C6 乙：`task.list` 的 `date` 由「端上真送、服务端从不读」的静默失效
  // 补成真读点——按 due_at 当日窗 [date 00:00, 次日 00:00) 在**分页前**下沉过滤。
  // 本用例锁四件事：① 半开区间含当日 00:00:00 与 23:59:59、排跨日与 due_at=null；
  // ② 作用域收窄带动两枚 *_count（*_count 的既有口径＝「当前筛选作用域的全量统计」）；
  // ③ 非法值不 400（形态非法 2026/13/01、历法非法  一律降级为不过滤）；
  // ④ 过滤发生在分页前——total 随日窗而变，page_size 仍生效。
  test('date 当日窗过滤：含两端边界/排跨日/排 null、*_count 随作用域、非法值降级不过滤（2026-10-04 批 L-15 C6 乙）', async () => {
    // 同「今日时间轴」组：本组自带老板，避免会话席位与本案席位不是同一行（详见该组注释）
    const dsOwner = await login(`tlfp-ds-${process.pid}-${Date.now()}`, '日期筛老板')
    const dsToken = dsOwner.token
    const dsUserId = dsOwner.userId
    const team = await Teams.create({
      name: `日期筛选店-${process.pid}-${Date.now()}`, address: '测试路3号', status: 'active', sort_order: 0, created_by: dsUserId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    const dsTeamId = team.id
    await seedMember({ teamId: dsTeamId, userId: dsUserId, role: 'owner', status: 'active', joinedAt: nowISO() })
    const ownerSeatDs = await memberIdOf(dsUserId, dsTeamId)

    const today = new Date()
    const fm = (dt: Date) => `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
    const todayDate = fm(today)
    const yesterday = fm(new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1))
    const tomorrow = fm(new Date(today.getFullYear(), today.getMonth(), today.getDate() + 1))

    const mk = async (name: string, dueAt: string | null) => {
      const r = await api(dsToken, 'task.create', { team_id: dsTeamId, name, due_at: dueAt, assignee_ids: [ownerSeatDs] })
      assert.equal(r.code, 0, `建 ${name} 应成功: ${JSON.stringify(r)}`)
    }
    await mk('D-昨', `${yesterday} 12:00:00`)
    await mk('D-今早', `${todayDate} 00:00:00`)
    await mk('D-今深夜', `${todayDate} 23:59:59`)
    await mk('D-明早', `${tomorrow} 00:00:00`)
    await mk('D-无截止', null)

    // ① 今日窗：两条今日边界都进，跨日与 null 都不进
    const dToday = await api(dsToken, 'task.list', { team_id: dsTeamId, relation: 'mine', date: todayDate })
    assert.equal(dToday.code, 0)
    const todayNames = (dToday.data.instances as Array<{ name: string }>).map((i) => i.name).sort()
    assert.deepEqual(todayNames, ['D-今早', 'D-今深夜'], 'date=今日 → 只回该日 due_at 行集（含 00:00:00 与 23:59:59 两端）')
    assert.equal(dToday.data.total, 2, 'total 随日窗收窄')

    // ② 作用域收窄带动角标：筛到昨日 → today_count 必为 0（窗内无今日到期行）
    const dYes = await api(dsToken, 'task.list', { team_id: dsTeamId, relation: 'mine', date: yesterday })
    assert.equal(dYes.code, 0)
    assert.equal((dYes.data.instances as Array<{ name: string }>).length, 1, 'date=昨日 → 只回昨日那条')
    assert.equal(dYes.data.today_count, 0, 'today_count 与行集同作用域（筛到昨日则今日数归零）')

    // ③ 非法值不 400、降级为不过滤（与 relation／time_scope=bad 同口径）
    const badShape = await api(dsToken, 'task.list', { team_id: dsTeamId, relation: 'mine', date: '2026/13/01' })
    assert.equal(badShape.code, 0, 'date 形态非法不得收紧成 400')
    assert.equal(badShape.data.total, 5, '形态非法＝不过滤，回全量 5 条')
    const badCalendar = await api(dsToken, 'task.list', { team_id: dsTeamId, relation: 'mine', date: '2026-13-45' })
    assert.equal(badCalendar.code, 0)
    assert.equal(badCalendar.data.total, 5, '历法非法（形态过关、日期不存在）同样不过滤——dayWindow 回读校验兜住')

    // ④ 分页在日窗之后：page_size 仍生效，total 是日窗全量而非当页
    const paged = await api(dsToken, 'task.list', { team_id: dsTeamId, relation: 'mine', date: todayDate, page: 1, page_size: 1 })
    assert.equal(paged.code, 0)
    assert.equal(paged.data.instances.length, 1, 'page_size 仍生效')
    assert.equal(paged.data.total, 2, 'total 是日窗全量，不随页变化')

    const TaskInstancesD = (await import('../app/models/TaskInstances.js')).default
    await TaskInstancesD.query().where('team_id', dsTeamId).delete()
  })
})
