// tests/task_list_origin_filter.spec.ts — task.list 来源（origin）过滤下推回归（建）
//   枚举现只余 manual／template ⇒ 全档改钉 origin='template'（模板生成的实例）；判据本体
//   「来源过滤必须下推到 SQL、不许前端本地筛」一字未动。
//
// 为什么必须过滤下推到 SQL（本机 regression 目标）：
// 卡片类查询要取「我参与的、未完成的、origin='template' 的实例」。
// 若 SQL 不做来源过滤，前端只能在已加载的那一页里本地筛 —— 而默认排序是 `due_at DESC` +
// 分页 20：该实例的 due_at 取在过去（模拟逾期未完成），
// 它就排在 `due_at DESC` 的最末，**落在第 1 页之外**，本地过滤必然漏 → 卡片永远不显示。
// 这正是 task_list_filter_pushdown.spec.ts（「任务消失」）同族的过滤下推缺陷。
//
// 本 spec 造 24 条 due 在未来的任务占满第 1 页，把唯一的 template 任务（due 在过去）
// 挤到第 25 位 —— 逐字节还原上述场景。任何一条回到「本地过滤」实现都会红。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const nowISO = () => new Date().toISOString()

async function login(code: string): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname: `TO-${code}` }),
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

test.group('task.list 来源过滤（工作台交接班任务卡片）', (group) => {
  let ownerToken = ''
  let ownerId = 0
  let clerkToken = ''
  let clerkId = 0
  let teamId = 0
  let handoverId = 0
  let handoverCompleted = false

  const HANDOVER_NAME = '模板生成任务（2026-01-01）'

  group.setup(async () => {
    const owner = await login(`to-owner-${process.pid}-${Date.now()}`)
    const clerk = await login(`to-clerk-${process.pid}-${Date.now()}`)
    ownerToken = owner.token
    ownerId = owner.userId
    clerkToken = clerk.token
    clerkId = clerk.userId

    const team = await Teams.create({
      name: `来源过滤店-${process.pid}-${Date.now()}`, address: '测试路3号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = team.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
    await seedMember({ teamId: teamId, userId: clerkId, role: 'staff', status: 'active', joinedAt: nowISO() })
    // 人员列（assignee_ids / creator_id）取值域＝members.id；token 已在上面取好，改名不影响登录身份
    clerkId = await memberIdOf(clerkId, teamId)

    const ts = nowISO()
    // ── 背景噪音：24 条 due 在未来的普通任务，assignee = 接班人，按 due_at DESC 占满第 1 页 20 条还有余 ──
    for (let i = 1; i <= 24; i++) {
      const day = String(i).padStart(2, '0')
      await TaskInstances.create({
        team_id: teamId, template_id: null, name: `噪音任务-${day}`,
        assignee_ids: JSON.stringify([clerkId]), due_at: `2027-01-${day} 18:00:00`,
        status: 'pending', mode: 0, priority: 'P2', origin: 'manual',
        creator_id: ownerId, reject_count: 0, early_completed: false, notified: false,
        created_at: ts, updated_at: ts,
      })
    }

    // ── 唯一一条 origin=template 实例（mode=1，due 在过去 → DESC 排全店第 25 位）──
    const ho = await TaskInstances.create({
      team_id: teamId, template_id: null, name: HANDOVER_NAME, business_type: null,
      assignee_ids: JSON.stringify([clerkId]), due_at: '2026-01-01 10:00:00',
      status: 'pending', mode: 1, priority: 'P1', origin: 'template',
      creator_id: ownerId, reject_count: 0, early_completed: false, notified: false,
      created_at: ts, updated_at: ts,
    })
    handoverId = ho.id
  })

  group.teardown(async () => {
    await TaskInstances.query().where('team_id', teamId).delete()
  })

  test('origin=template 必须命中被挤出第 1 页的模板实例（本地过滤会漏 → 此断言是下推的回归红线）', async () => {
    // 前提自证：不带 origin 时第 1 页里确实没有它（还原「本地过滤」的输入集）
    const page1 = await api(clerkToken, 'task.list', { team_id: teamId, relation: 'mine', completed: false, page: 1, page_size: 20 })
    assert.equal(page1.code, 0)
    assert.equal(page1.data.total, 25, '接班人 mine+未完成 共 25 条（24 噪音 + 1 交接班）')
    assert.equal(
      (page1.data.instances as any[]).filter((i) => i.origin === 'template').length, 0,
      '第 1 页不含交接班任务——本地过滤方案的输入集里根本没它，卡片必不显示',
    )

    // 过滤下推：同一用户同一作用域，SQL 层直接收窄到来源
    const r = await api(clerkToken, 'task.list', {
      team_id: teamId, relation: 'mine', completed: false, origin: 'template', page: 1, page_size: 20,
    })
    assert.equal(r.code, 0)
    assert.equal(r.data.total, 1, `origin=template 应恰命中 1 条，实际 ${r.data.total}`)
    assert.equal(r.data.instances[0]?.name, HANDOVER_NAME)
    assert.equal(r.data.instances[0]?.origin, 'template')
    assert.equal(r.data.instances[0]?.mode, 1, '模板实例任务')
  })

  test('origin 非法值降级为「不过滤」且不下 400（可选查询参数，与 relation/time_scope 同口径）', async () => {
    const bad = await api(clerkToken, 'task.list', { team_id: teamId, relation: 'mine', completed: false, page: 1, page_size: 20, origin: '__not_an_enum__' })
    assert.equal(bad.code, 0, '非法 origin 不报错（白名单降级，非 Vine 必填）')
    assert.equal(bad.data.total, 25, '非法值等同不传：回到全来源计数')
    const empty = await api(clerkToken, 'task.list', { team_id: teamId, relation: 'mine', completed: false, origin: '' })
    assert.equal(empty.code, 0)
    assert.equal(empty.data.total, 25, '空串同样降级为不过滤')
  })

  test('origin 与「按人过滤」正交：owner 不带 relation 时仍能看到全店的交接班任务', async () => {
    // owner 是店 owner（管理态全店可见），不是该实例的负责人 → relation=mine 下必然看不到
    const mine = await api(ownerToken, 'task.list', { team_id: teamId, relation: 'mine', origin: 'template' })
    assert.equal(mine.code, 0)
    assert.equal(mine.data.total, 0, 'owner 不是交接班负责人，relation=mine 下不命中')

    // 不带 relation：可见域内按来源收窄，仍能捞到那一条（证明 origin 不是「按人」的镜像实现）
    const all = await api(ownerToken, 'task.list', { team_id: teamId, origin: 'template' })
    assert.equal(all.code, 0)
    assert.equal(all.data.total, 1)
    assert.equal(all.data.instances[0]?.name, HANDOVER_NAME)
  })

  test('任务完成后立刻掉出 card 数据源：origin=template + completed=false 过滤实例已签完的任务', async () => {
    const before = await api(clerkToken, 'task.list', { team_id: teamId, relation: 'mine', completed: false, origin: 'template' })
    assert.equal(before.code, 0)
    assert.equal(before.data.total, 1, '完成前：工作台卡片有数据')

    if (!handoverCompleted) {
      const done = await api(clerkToken, 'task.complete', { team_id: teamId, instance_id: handoverId })
      assert.equal(done.code, 0, `实例签署应成功: ${JSON.stringify(done)}`)
      handoverCompleted = true
    }

    const after = await api(clerkToken, 'task.list', { team_id: teamId, relation: 'mine', completed: false, origin: 'template' })
    assert.equal(after.code, 0)
    assert.equal(after.data.total, 0, '实例完成（全员签署）→ 未完成视角为空 → 工作台卡片不再显示')

    // 反面自证：它确实存在，只是不在「未完成」集里（避免把「消失」误判成「被删」）
    const all = await api(clerkToken, 'task.list', { team_id: teamId, relation: 'mine', completed: true, origin: 'template' })
    assert.equal(all.code, 0)
    assert.equal(all.data.total, 1, '同一任务落在已完成视角')
  })
})
