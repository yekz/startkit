// tests/task_close.spec.ts — 任务实例关闭态 + 升级停用（方案 docs/方案/archive/-任务关闭态与升级停用方案.md，归档件仅溯源）
//
// 四项裁定：D1 closed 终态（不复用软删）/ D2 超拒一直退回重做 /
// D3 扣分与升级解耦（保留逾期扣分、只停升级）/ D4 存量 escalated 保留人工处置。
//
// 本 spec 覆盖三块：
//   ② closed 状态口径：列表/今日待办/统计分母/写路径拦截
//   ③ task.escalate_enabled 关闭（默认）时 cron 只 emit task:overdue 不升级、超拒恒 rejected；
//      开启时升级行为恢复（可逆性回归）
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const Notifications = (await import('../app/models/Notifications.js')).default

const nowISO = () => new Date().toISOString()
const localStamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

async function login(code: string): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname: `TC-${code}` }),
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

type InstOverrides = Record<string, unknown>

test.group('任务实例批量关闭（task.batchClose）', (group) => {
  let ownerToken = ''
  let ownerId = 0
  let staffToken = ''
  let staffId = 0
  let teamId = 0
  let otherTeamId = 0
  let seq = 0
  /** 今天（本地墙钟日）的某个时刻 —— 让实例落在 task.today / task.stats 的当日窗口内 */
  const todayAt = (offsetMin = 0) => localStamp(new Date(Date.now() + offsetMin * 60 * 1000))
  /** 今天 12:00 —— 任意跑批时刻都落在当日窗口内（深夜跑批用 offset 会跨天，stats 口径按 due_at 当天过滤） */
  const todayNoon = () => {
    const d = new Date()
    d.setHours(12, 0, 0, 0)
    return localStamp(d)
  }

  async function mkInst(status: string, o: InstOverrides = {}): Promise<any> {
    seq += 1
    return await TaskInstances.create({
      team_id: teamId,
      template_id: null,
      name: `关闭用例-${seq}`,
      assignee_id: staffId,
      assignee_ids: JSON.stringify([staffId]),
      completed_by: JSON.stringify([]),
      due_at: todayAt(seq * 10),
      status,
      reject_count: 0,
      priority: 'P2',
      mode: 2,
      origin: 'manual',
      notified: false,
      parent_id: null,
      escalated_at: null,
      creator_id: ownerId,
      created_at: nowISO(),
      updated_at: nowISO(),
      ...o,
    } as any)
  }

  group.setup(async () => {
    const tag = `${process.pid}-${Date.now()}`
    const owner = await login(`tc-owner-${tag}`)
    const staff = await login(`tc-staff-${tag}`)
    const other = await login(`tc-other-${tag}`)
    ownerToken = owner.token
    ownerId = owner.userId
    staffToken = staff.token
    staffId = staff.userId

    const st = await Teams.create({
      name: `关闭用例店-${tag}`, address: '测试路9号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = st.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
    await seedMember({ teamId: teamId, userId: staffId, role: 'staff', status: 'active', joinedAt: nowISO() })
    // 【取值域】`assignee_id/assignee_ids/creator_id` 与「只能提交自己的任务」的比对都落
    //   **members.id**；登录返回的 staffId 是 users.id，不换算则提交腿按席位号比对必 403。
    staffId = await memberIdOf(staffId, teamId)

    const st2 = await Teams.create({
      name: `关闭用例别店-${tag}`, address: '测试路10号', status: 'active', sort_order: 0, created_by: other.userId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    otherTeamId = st2.id
    await seedMember({ teamId: otherTeamId, userId: other.userId, role: 'owner', status: 'active', joinedAt: nowISO() })
  })

  group.teardown(async () => {
    await TaskInstances.query().whereIn('team_id', [teamId, otherTeamId]).delete()
    await TaskTemplates.query().whereIn('team_id', [teamId, otherTeamId]).delete()
    await Notifications.query().whereIn('team_id', [teamId, otherTeamId]).delete()
    await Members.query().whereIn('team_id', [teamId, otherTeamId]).delete()
    await Teams.query().whereIn('id', [teamId, otherTeamId]).delete()
  })

  test('① 店员调 task.batchClose → 403（权限点 schedule.manage）', async () => {
    const inst = await mkInst('pending')
    const r = await api(staffToken, 'task.batchClose', { team_id: teamId, instance_ids: [inst.id] })
    assert.equal(r.code, 403, `店员应被 403 拦: ${JSON.stringify(r)}`)
    const after = await TaskInstances.findOrFail(inst.id)
    assert.equal(after.status, 'pending', '被拦后状态不得变化')
  })

  test('② 老板批量关闭 pending + submitted → closed=2，落 closed_at / closed_by / 原因', async () => {
    const a = await mkInst('pending')
    const b = await mkInst('submitted')
    const r = await api(ownerToken, 'task.batchClose', {
      team_id: teamId, instance_ids: [a.id, b.id], note: '模板重复生成，不再需要',
    })
    assert.equal(r.code, 0, JSON.stringify(r))
    assert.equal(r.data.closed, 2, JSON.stringify(r.data))
    assert.deepEqual(r.data.skipped, [], '无可关闭项被跳过')
    for (const id of [a.id, b.id]) {
      const row = await TaskInstances.findOrFail(id)
      assert.equal(row.status, 'closed', `实例 ${id} 应已关闭`)
      assert.ok(row.closed_at, `实例 ${id} 应落 closed_at`)
      assert.equal(Number(row.closed_by), ownerId, `实例 ${id} 应落 closed_by`)
      assert.equal(row.note, '模板重复生成，不再需要', `实例 ${id} 应落关闭原因`)
    }
  })

  test('③ 部分成功：已完成 / 已关闭 / 打卡任务进 skipped，其余照关', async () => {
    const done = await mkInst('verified')
    const already = await mkInst('closed', { closed_at: nowISO(), closed_by: ownerId })
    const punch = await mkInst('pending', { origin: 'punch', business_type: 'punch' })
    const todo = await mkInst('pending')
    const r = await api(ownerToken, 'task.batchClose', {
      team_id: teamId, instance_ids: [done.id, already.id, punch.id, todo.id],
    })
    assert.equal(r.code, 0, JSON.stringify(r))
    assert.equal(r.data.closed, 1, `只应关 1 条: ${JSON.stringify(r.data)}`)
    assert.equal(r.data.skipped.length, 3, JSON.stringify(r.data))
    const skippedIds = r.data.skipped.map((s: any) => Number(s.instance_id)).sort()
    assert.deepEqual(skippedIds, [done.id, already.id, punch.id].sort())
    assert.equal((await TaskInstances.findOrFail(todo.id)).status, 'closed')
    assert.equal((await TaskInstances.findOrFail(done.id)).status, 'verified', '已完成不得被关闭')
  })

  test('④ 幂等：重复关闭同一实例 → skipped，closed_at 不被覆盖', async () => {
    const inst = await mkInst('pending')
    const first = await api(ownerToken, 'task.batchClose', { team_id: teamId, instance_ids: [inst.id] })
    assert.equal(first.data.closed, 1)
    const closedAt = (await TaskInstances.findOrFail(inst.id)).closed_at
    const again = await api(ownerToken, 'task.batchClose', { team_id: teamId, instance_ids: [inst.id] })
    assert.equal(again.code, 0)
    assert.equal(again.data.closed, 0, JSON.stringify(again.data))
    assert.equal(again.data.skipped.length, 1)
    assert.equal((await TaskInstances.findOrFail(inst.id)).closed_at, closedAt, 'closed_at 不得被二次覆盖')
  })

  test('⑤ 跨店实例 id → skipped（任务不存在），本店项照常关闭', async () => {
    const foreign = await TaskInstances.create({
      team_id: otherTeamId, template_id: null, name: '别店任务',
      assignee_id: null, assignee_ids: JSON.stringify([]), completed_by: JSON.stringify([]), due_at: todayAt(120), status: 'pending',
      reject_count: 0, priority: 'P2', mode: 2, origin: 'manual', notified: false,
      parent_id: null, escalated_at: null, creator_id: null,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    const mine = await mkInst('pending')
    const r = await api(ownerToken, 'task.batchClose', {
      team_id: teamId, instance_ids: [foreign.id, mine.id],
    })
    assert.equal(r.code, 0, JSON.stringify(r))
    assert.equal(r.data.closed, 1, JSON.stringify(r.data))
    assert.equal(r.data.skipped.length, 1)
    assert.equal(Number(r.data.skipped[0].instance_id), foreign.id)
    assert.equal((await TaskInstances.findOrFail(foreign.id)).status, 'pending', '别店任务不得被改动')
  })

  test('⑥ 关闭后写路径拦截：submit / complete / manualVerify / escalate.handle 全部 409', async () => {
    const inst = await mkInst('pending')
    await api(ownerToken, 'task.batchClose', { team_id: teamId, instance_ids: [inst.id] })
    const submitted = await api(staffToken, 'task.submit', { team_id: teamId, instance_id: inst.id, note: '做完' })
    assert.equal(submitted.code, 409, `已关闭任务不得提交: ${JSON.stringify(submitted)}`)
    // complete 须用负责人身份（staff）调用：owner 非负责人，会先被「仅任务负责人可操作」403 拦下，
    // 拿不到 closed 的 409，测不出本用例要验的东西（三处写路径守卫同为「权限优先」序）。
    const completed = await api(staffToken, 'task.complete', { team_id: teamId, instance_id: inst.id })
    assert.equal(completed.code, 409, `已关闭任务不得完成: ${JSON.stringify(completed)}`)
    const verified = await api(ownerToken, 'task.manualVerify', { team_id: teamId, instance_id: inst.id, passed: true })
    assert.equal(verified.code, 409, `已关闭任务不得核验: ${JSON.stringify(verified)}`)
    // 同族第 4 枚＝升级处置腿（「甲」补 closed 守卫，R-SCHD-22 随之反转）。
    // 端上四处调用点全在 status==='escalated' 门后，故这里直连 API 验服务端闸；
    // 守卫在锁内重读之后、action 分支之前，reassign 缺 assignee_id 也先拿到 closed 的 409。
    for (const action of ['reassign', 'forceDone', 'reopen']) {
      const handled = await api(ownerToken, 'task.escalate.handle', {
        team_id: teamId, instance_id: inst.id, action,
      })
      assert.equal(handled.code, 409, `已关闭任务不得走升级处置腿 ${action}: ${JSON.stringify(handled)}`)
    }
    const still = await TaskInstances.findOrFail(inst.id)
    assert.equal(still.status, 'closed', '三条处置腿 409 后实例仍为 closed')
    assert.ok(still.closed_at, 'closed_at 不被处置腿抹掉')
  })

  test('⑦ task.list：默认不含已关闭，status=closed 可筛出', async () => {
    const inst = await mkInst('pending')
    await api(ownerToken, 'task.batchClose', { team_id: teamId, instance_ids: [inst.id] })
    const normal = await api(ownerToken, 'task.list', { team_id: teamId, page_size: 100 })
    assert.equal(normal.code, 0)
    assert.ok(!normal.data.instances.some((i: any) => Number(i.id) === Number(inst.id)), '默认列表不应出现已关闭任务')
    const filtered = await api(ownerToken, 'task.list', { team_id: teamId, status: 'closed', page_size: 100 })
    assert.equal(filtered.code, 0)
    assert.ok(filtered.data.instances.some((i: any) => Number(i.id) === Number(inst.id)), '按 closed 筛选应能查出')
  })

  test('⑧ task.today：pending 与 today_list 均不含已关闭', async () => {
    const inst = await mkInst('pending', { due_at: todayAt(30) })
    await api(ownerToken, 'task.batchClose', { team_id: teamId, instance_ids: [inst.id] })
    const today = await api(staffToken, 'task.today', { team_id: teamId })
    assert.equal(today.code, 0)
    assert.ok(!today.data.pending.some((i: any) => Number(i.id) === Number(inst.id)), '待办不应含已关闭')
    assert.ok(!today.data.today_list.some((i: any) => Number(i.id) === Number(inst.id)), '今日时间轴不应含已关闭')
  })

  test('⑨ task.stats：total 分母剔除已关闭（关闭越多完成率不被拉低）', async () => {
    const before = await api(ownerToken, 'task.stats', { team_id: teamId })
    assert.equal(before.code, 0)
    // due_at 必须落在「今天」（stats 按 due_at 的日期过滤）；mkInst 默认偏移随 seq 累加会跨天，故显式钉死当天 12:00
    const inst = await mkInst('pending', { due_at: todayNoon() })
    const mid = await api(ownerToken, 'task.stats', { team_id: teamId })
    assert.equal(mid.data.total, before.data.total + 1, '新增一条未关闭任务应进入分母')
    await api(ownerToken, 'task.batchClose', { team_id: teamId, instance_ids: [inst.id] })
    const after = await api(ownerToken, 'task.stats', { team_id: teamId })
    assert.equal(after.data.total, before.data.total, '关闭后应退出分母')
  })

  test('⑩ 入参校验：instance_ids 为空 / 超 100 条 → 400', async () => {
    const empty = await api(ownerToken, 'task.batchClose', { team_id: teamId, instance_ids: [] })
    assert.equal(empty.code, 400, JSON.stringify(empty))
    const tooMany = await api(ownerToken, 'task.batchClose', {
      team_id: teamId, instance_ids: Array.from({ length: 101 }, (_, i) => 900000 + i),
    })
    assert.equal(tooMany.code, 400, JSON.stringify(tooMany))
  })
})

test.group('升级停用开关（task.escalate_enabled）', (group) => {
  let ownerId = 0
  let staffId = 0
  let teamId = 0
  let tplId = 0
  const taskName = `逾期停升用例-${process.pid}-${Date.now()}`

  async function setFlag(v: boolean): Promise<void> {
    const { configSet, clearConfigCache } = await import('../app/services/ConfigService.js')
    await configSet('task.escalate_enabled', v ? 'true' : 'false', null)
    clearConfigCache()
  }

  /** 造一条「已逾期」实例：due_at = 5h 前，模板 deadline_hours=4 → isOverdue=true */
  async function mkOverdue(): Promise<any> {
    return await TaskInstances.create({
      team_id: teamId, template_id: tplId, name: taskName,
      assignee_id: staffId, assignee_ids: JSON.stringify([staffId]),
      completed_by: JSON.stringify([]),
      due_at: localStamp(new Date(Date.now() - 5 * 3600 * 1000)),
      status: 'pending', reject_count: 0, priority: 'P2', mode: 2, origin: 'manual',
      notified: false, parent_id: null, escalated_at: null, creator_id: ownerId,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
  }

  group.setup(async () => {
    const tag = `${process.pid}-${Date.now()}`
    const owner = await login(`tc2-owner-${tag}`)
    const staff = await login(`tc2-staff-${tag}`)
    ownerId = owner.userId
    staffId = staff.userId
    const st = await Teams.create({
      name: `停升用例店-${tag}`, address: '测试路11号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = st.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
    await seedMember({ teamId: teamId, userId: staffId, role: 'staff', status: 'active', joinedAt: nowISO() })
    // 【取值域】`assignee_id/assignee_ids/creator_id` 与「只能提交自己的任务」的比对都落
    //   **members.id**；登录返回的 staffId 是 users.id，不换算则提交腿按席位号比对必 403。
    staffId = await memberIdOf(staffId, teamId)
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: '停升用例模板', deadline_hours: 4, enabled: true,
      created_by: ownerId, created_at: nowISO(), updated_at: nowISO(),
    } as any)
    tplId = tpl.id
  })

  group.teardown(async () => {
    await setFlag(false)
    await TaskInstances.query().where('team_id', teamId).delete()
    await TaskTemplates.query().where('team_id', teamId).delete()
    await Notifications.query().where('team_id', teamId).delete()
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
    const { configDelete } = await import('../app/services/ConfigService.js')
    await configDelete('task.escalate_enabled', ownerId).catch(() => undefined)
  })

  test('⑪ 开关关闭（默认）：cron 不升级、不发通知，也不再发射 task:overdue（扣分腿随积分域 2026-10-22 下线）', async () => {
    await setFlag(false)
    await Notifications.query().where('team_id', teamId).delete()
    const inst = await mkOverdue()

    // 见证听筒：任务 ⑪/⑫ 只关心「本实例有没有被发射」，故仍按 instanceId 过滤，
    // 不受同进程其他 spec 的事件噪声影响。
    const emitter = (await import('@adonisjs/core/services/emitter')).default
    const overdue: any[] = []
    const onOverdue = (p: any) => { overdue.push(p) }
    emitter.on('task:overdue' as any, onOverdue)

    const TaskEscalateTask = (await import('../app/tasks/task_escalate.task.js')).default
    await new TaskEscalateTask().run()
    emitter.off('task:overdue' as any, onOverdue)

    const row = await TaskInstances.findOrFail(inst.id)
    assert.equal(row.status, 'pending', '开关关闭时不得置 escalated')
    assert.equal(row.escalated_at, null, '开关关闭时 escalated_at 应保持为空')
    const ntf = await Notifications.query().where('team_id', teamId).where('notify_type', 'task_escalate')
    assert.equal(ntf.length, 0, `开关关闭时不应产生升级通知: ${ntf.length} 条`)
    // （唯一消费方 PointsListener 同批删除）——此处由「必须发射」翻转为「不得再发射」。
    assert.ok(
      !overdue.some((p: any) => Number(p.instanceId) === Number(inst.id)),
      `停用模式不得再发射 task:overdue（扣分腿已下线，收到 ${overdue.length} 条事件）`,
    )
  })

  test('⑫ 开关开启：cron 恢复置 escalated + 发升级通知，但同样不再发射 task:overdue（可逆性回归）', async () => {
    await setFlag(true)
    await Notifications.query().where('team_id', teamId).delete()
    const inst = await mkOverdue()

    const emitter = (await import('@adonisjs/core/services/emitter')).default
    const overdue: any[] = []
    const onOverdue = (p: any) => { overdue.push(p) }
    emitter.on('task:overdue' as any, onOverdue)
    const TaskEscalateTask = (await import('../app/tasks/task_escalate.task.js')).default
    await new TaskEscalateTask().run()
    emitter.off('task:overdue' as any, onOverdue)

    const row = await TaskInstances.findOrFail(inst.id)
    assert.equal(row.status, 'escalated', '开关开启时应恢复升级')
    assert.ok(row.escalated_at, '应落 escalated_at')
    const ntf = await Notifications.query().where('team_id', teamId).where('notify_type', 'task_escalate')
    assert.ok(ntf.length >= 1, '开关开启时 owner 应收到升级通知')
    // 发射腿的删除不得只发生在停用分支：升级主链路照旧，扣分事件源一并消失。
    assert.ok(
      !overdue.some((p: any) => Number(p.instanceId) === Number(inst.id)),
      `升级分支同样不得发射 task:overdue（扣分腿已下线，收到 ${overdue.length} 条事件）`,
    )
  })

  test('⑬ 开关关闭 + 超拒：连续 3 次核验不通过恒为 rejected，不升级', async () => {
    await setFlag(false)
    const { manualVerifyInstance } = await import('../app/services/TaskService.js')
    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tplId, name: '超拒退回用例',
      assignee_id: staffId, assignee_ids: JSON.stringify([staffId]),
      completed_by: JSON.stringify([]),
      due_at: localStamp(new Date(Date.now() + 3600 * 1000)),
      status: 'pending', reject_count: 0, priority: 'P2', mode: 2, origin: 'manual',
      notified: false, parent_id: null, escalated_at: null, creator_id: ownerId,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    for (let i = 1; i <= 3; i++) {
      const r = await manualVerifyInstance(teamId, inst.id, false, `不通过${i}`, { id: ownerId, openid: String(ownerId) })
      assert.equal(r.status, 'rejected', `第 ${i} 次不通过应保持 rejected（D2 一直退回重做）`)
    }
    const row = await TaskInstances.findOrFail(inst.id)
    assert.equal(row.status, 'rejected')
    assert.equal(row.escalated_at, null, '关闭态下不得置 escalated_at')
  })
})
