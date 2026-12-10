// tests/task_window.spec.ts — Phase 3 available_at 时间窗口门禁
// 覆盖：available_at 未到 → 400 阻止完成；available_at 已过 → 正常完成；
//       available_at = null → 不拦截（无时间窗）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './factory_helper.js'
import { login } from './helpers'
// OD-12-C 批 5-I：文案面取自单源（app 侧那句带动态 `${available_at}` 后缀，故只共有前段），code 面改断 `ERROR_CODES`
import { COPY } from './fixtures/error-copy.js'
import { ERROR_CODES } from '../app/services/util.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const { completeInstance } = await import('../app/services/TaskService.js')

function nowISO() { return new Date().toISOString() }

test.group('任务 available_at 时间窗口', (group) => {
  let teamId = 0
  let ownerId = 0

  group.setup(async () => {
    const owner = await login(`tw-owner-${process.pid}-${Date.now()}`, '窗口测试老板')
    void (owner.data.token)
    ownerId = owner.data.user_id

    const team = await Teams.create({
      name: `窗口测试店-${process.pid}`, address: '测试路1号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = team.id

    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
  })

  group.teardown(async () => {
    await TaskInstances.query().where('team_id', teamId).delete()
    await TaskTemplates.query().where('team_id', teamId).delete()
  })

  test('completeInstance 在 available_at 之前调用 → 400 且状态仍 pending', async () => {
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: '前置窗口-模板', type: 'simple', cycle_type: 'daily',
      due_time: '18:00', assignee_ids: JSON.stringify([ownerId]),
      enabled: true, mode: 2, priority: 'P2', origin: 'template', scope: 'store',
      created_by: ownerId, created_at: nowISO(), updated_at: nowISO(),
    })

    const futureAvail = new Date(Date.now() + 2 * 3600 * 1000).toISOString()
    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tpl.id, name: '前置窗口任务',
      rule_text: null, threshold: 80, description: null,
      assignee_id: ownerId, assignee_ids: JSON.stringify([ownerId]), available_at: futureAvail, due_at: null, status: 'pending',
      reject_count: 0, notified: false, completed_at: null, completed_by: JSON.stringify([]),
      mode: 2, origin: 'manual', priority: 'P2', target: 'fixed',
      creator_id: ownerId, verify_history: JSON.stringify([]),
      created_at: nowISO(), updated_at: nowISO(),
    })

    const actor = { id: ownerId, openid: `tw-owner-${process.pid}` }
    let threw: any = null
    try {
      await completeInstance(teamId, inst.id, actor)
    } catch (e) { threw = e }

    assert.ok(threw, '应抛出异常')
    assert.strictEqual(threw.code, ERROR_CODES.badRequest, `错误码应为 400，实际: ${threw.code}`)
    assert.match(threw.message, COPY.task_window_not_open, `错误文案应包含"未到可完成时间"，实际: ${threw.message}`)

    const after = await TaskInstances.find(inst.id)
    assert.ok(after, '实例应仍存在')
    assert.strictEqual(after!.status, 'pending', '状态应仍为 pending')
    assert.strictEqual(after!.completed_at, null, 'completed_at 应为 null')
  })

  test('completeInstance 在 available_at 之后调用 → success 且状态 verified', async () => {
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: '后置窗口-模板', type: 'simple', cycle_type: 'daily',
      due_time: '18:00', assignee_ids: JSON.stringify([ownerId]),
      enabled: true, mode: 2, priority: 'P2', origin: 'template', scope: 'store',
      created_by: ownerId, created_at: nowISO(), updated_at: nowISO(),
    })

    const pastAvail = new Date(Date.now() - 2 * 3600 * 1000).toISOString()
    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tpl.id, name: '后置窗口任务',
      rule_text: null, threshold: 80, description: null,
      assignee_id: ownerId, assignee_ids: JSON.stringify([ownerId]), available_at: pastAvail, due_at: null, status: 'pending',
      reject_count: 0, notified: false, completed_at: null, completed_by: JSON.stringify([]),
      mode: 2, origin: 'manual', priority: 'P2', target: 'fixed',
      creator_id: ownerId, verify_history: JSON.stringify([]),
      created_at: nowISO(), updated_at: nowISO(),
    })

    const actor = { id: ownerId, openid: `tw-owner-${process.pid}` }
    const result = await completeInstance(teamId, inst.id, actor)

    assert.strictEqual(result.status, 'verified', `返回状态应为 verified，实际: ${result.status}`)
    assert.strictEqual(result.completed, true, 'completed 应为 true')
    assert.ok(result.completed_at, 'completed_at 应有值')

    const after = await TaskInstances.find(inst.id)
    assert.ok(after, '实例应仍存在')
    assert.strictEqual(after!.status, 'verified', 'DB 状态应为 verified')
    assert.ok(after!.completed_at, 'DB completed_at 应有值')
  })

  test('available_at = null → 不拦截，直接完成', async () => {
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: '无窗口-模板', type: 'simple', cycle_type: 'daily',
      due_time: '18:00', assignee_ids: JSON.stringify([ownerId]),
      enabled: true, mode: 2, priority: 'P2', origin: 'template', scope: 'store',
      created_by: ownerId, created_at: nowISO(), updated_at: nowISO(),
    })

    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tpl.id, name: '无窗口任务',
      rule_text: null, threshold: 80, description: null,
      assignee_id: ownerId, assignee_ids: JSON.stringify([ownerId]), available_at: null, due_at: null, status: 'pending',
      reject_count: 0, notified: false, completed_at: null, completed_by: JSON.stringify([]),
      mode: 2, origin: 'manual', priority: 'P2', target: 'fixed',
      creator_id: ownerId, verify_history: JSON.stringify([]),
      created_at: nowISO(), updated_at: nowISO(),
    })

    const actor = { id: ownerId, openid: `tw-owner-${process.pid}` }
    const result = await completeInstance(teamId, inst.id, actor)

    assert.strictEqual(result.status, 'verified', `返回状态应为 verified，实际: ${result.status}`)
    assert.strictEqual(result.completed, true, 'completed 应为 true')

    const after = await TaskInstances.find(inst.id)
    assert.ok(after, '实例应仍存在')
    assert.strictEqual(after!.status, 'verified', 'DB 状态应为 verified')
  })
})

// tests/task_window.spec.ts — Phase 5 completion_nature 三态判定
// 覆盖：normal（正常完成）/ overdue（超时完成）/ early（提前完成）
test.group('任务 completion_nature 完成性质', (group) => {
  let teamId = 0
  let ownerId = 0

  group.setup(async () => {
    const owner = await login(`tw-nature-${process.pid}-${Date.now()}`, '性质测试老板')
    ownerId = owner.data.user_id

    const team = await Teams.create({
      name: `性质测试店-${process.pid}`, address: '测试路1号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = team.id

    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
  })

  group.teardown(async () => {
    await TaskInstances.query().where('team_id', teamId).delete()
    await TaskTemplates.query().where('team_id', teamId).delete()
  })

  test('normal：完成时刻 ∈ [available_at, due_at]', async () => {
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: 'normal-模板', type: 'simple', cycle_type: 'daily',
      due_time: '18:00', assignee_ids: JSON.stringify([ownerId]),
      enabled: true, mode: 2, priority: 'P2', origin: 'template', scope: 'store',
      created_by: ownerId, created_at: nowISO(), updated_at: nowISO(),
    })

    const pastAvail = new Date(Date.now() - 3 * 3600 * 1000).toISOString()
    const futureDue = new Date(Date.now() + 3 * 3600 * 1000).toISOString()
    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tpl.id, name: 'normal任务',
      rule_text: null, threshold: 80, description: null,
      assignee_id: ownerId, assignee_ids: JSON.stringify([ownerId]), available_at: pastAvail, due_at: futureDue, status: 'pending',
      reject_count: 0, notified: false, completed_at: null, completed_by: JSON.stringify([]),
      mode: 2, origin: 'manual', priority: 'P2', target: 'fixed',
      creator_id: ownerId, verify_history: JSON.stringify([]),
      created_at: nowISO(), updated_at: nowISO(),
    })

    const actor = { id: ownerId, openid: `tw-nature-${process.pid}` }
    await completeInstance(teamId, inst.id, actor)

    const after = await TaskInstances.find(inst.id)
    assert.ok(after, '实例应存在')
    assert.strictEqual(after!.completion_nature, 'normal', `应为 normal，实际: ${after!.completion_nature}`)
  })

  test('overdue：完成时刻 > due_at', async () => {
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: 'overdue-模板', type: 'simple', cycle_type: 'daily',
      due_time: '18:00', assignee_ids: JSON.stringify([ownerId]),
      enabled: true, mode: 2, priority: 'P2', origin: 'template', scope: 'store',
      created_by: ownerId, created_at: nowISO(), updated_at: nowISO(),
    })

    const pastDue = new Date(Date.now() - 2 * 3600 * 1000).toISOString()
    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tpl.id, name: 'overdue任务',
      rule_text: null, threshold: 80, description: null,
      assignee_id: ownerId, assignee_ids: JSON.stringify([ownerId]), available_at: null, due_at: pastDue, status: 'pending',
      reject_count: 0, notified: false, completed_at: null, completed_by: JSON.stringify([]),
      mode: 2, origin: 'manual', priority: 'P2', target: 'fixed',
      creator_id: ownerId, verify_history: JSON.stringify([]),
      created_at: nowISO(), updated_at: nowISO(),
    })

    const actor = { id: ownerId, openid: `tw-nature-${process.pid}` }
    await completeInstance(teamId, inst.id, actor)

    const after = await TaskInstances.find(inst.id)
    assert.ok(after, '实例应存在')
    assert.strictEqual(after!.completion_nature, 'overdue', `应为 overdue，实际: ${after!.completion_nature}`)
  })

  test('early：完成时刻 < available_at 且 allow_early 放行 → early', async () => {
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: 'early-模板', type: 'simple', cycle_type: 'daily',
      due_time: '18:00', allow_early: true, assignee_ids: JSON.stringify([ownerId]),
      enabled: true, mode: 2, priority: 'P2', origin: 'template', scope: 'store',
      created_by: ownerId, created_at: nowISO(), updated_at: nowISO(),
    })

    const futureAvail = new Date(Date.now() + 3 * 3600 * 1000).toISOString()
    const futureDue = new Date(Date.now() + 6 * 3600 * 1000).toISOString()
    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tpl.id, name: 'early任务',
      rule_text: null, threshold: 80, description: null,
      assignee_id: ownerId, assignee_ids: JSON.stringify([ownerId]), available_at: futureAvail, due_at: futureDue, status: 'pending',
      reject_count: 0, notified: false, completed_at: null, completed_by: JSON.stringify([]),
      mode: 2, origin: 'manual', priority: 'P2', target: 'fixed', allow_early: true,
      creator_id: ownerId, verify_history: JSON.stringify([]),
      created_at: nowISO(), updated_at: nowISO(),
    })

    const actor = { id: ownerId, openid: `tw-nature-${process.pid}` }
    // 提前完成需要 earlyConfirm=true + earlyReason 非空
    await completeInstance(teamId, inst.id, actor, undefined, undefined, true, '提前完成原因')

    const after = await TaskInstances.find(inst.id)
    assert.ok(after, '实例应存在')
    assert.strictEqual(after!.completion_nature, 'early', `应为 early，实际: ${after!.completion_nature}`)
    assert.strictEqual(after!.early_completed, true, 'early_completed 应为 true')
  })

  test('无 available_at 和 due_at → normal', async () => {
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: '无时窗-模板', type: 'simple', cycle_type: 'daily',
      due_time: '18:00', assignee_ids: JSON.stringify([ownerId]),
      enabled: true, mode: 2, priority: 'P2', origin: 'template', scope: 'store',
      created_by: ownerId, created_at: nowISO(), updated_at: nowISO(),
    })

    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tpl.id, name: '无时窗任务',
      rule_text: null, threshold: 80, description: null,
      assignee_id: ownerId, assignee_ids: JSON.stringify([ownerId]), available_at: null, due_at: null, status: 'pending',
      reject_count: 0, notified: false, completed_at: null, completed_by: JSON.stringify([]),
      mode: 2, origin: 'manual', priority: 'P2', target: 'fixed',
      creator_id: ownerId, verify_history: JSON.stringify([]),
      created_at: nowISO(), updated_at: nowISO(),
    })

    const actor = { id: ownerId, openid: `tw-nature-${process.pid}` }
    await completeInstance(teamId, inst.id, actor)

    const after = await TaskInstances.find(inst.id)
    assert.ok(after, '实例应存在')
    assert.strictEqual(after!.completion_nature, 'normal', `应为 normal，实际: ${after!.completion_nature}`)
  })
})
