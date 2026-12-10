// tests/task_countersign_submit.spec.ts — 会签语义 × task.submit（P1-2 红线）
//
// 背景：TaskService.submitInstance（表单提交入口）曾全程不读 inst.mode，
//   两条路径都无条件置 completed_at/verified → 会签（mode=1）任务被单人提交即完成，
//   且 completed_by 恒为空（从不累积签署人）。而 completeInstance 是正确实现
//   （累积 signed、全员签满才 completedAt），两入口语义不一致。
//
// 本 spec 走 simple fallback（模板无 task_complete 挂载）这一**确定性**路径
//   （不依赖 AI），钉死候选 A 语义：
//     ① mode=1 单人提交 → 不完成（completed_at 保持 null），completed_by 含本人
//     ② mode=1 全员提交 → completed_at 落值、status=verified
//     ③ mode=1 同人重复提交 → 409（不重复签署）
//     ④ mode=2（或签）→ 行为不变：单人提交即完成（回归护栏）
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './factory_helper.js'
import { COPY_RE } from './fixtures/error-copy.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const Users = (await import('../app/models/Users.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
import { seedMember } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()

test.group('会签语义 × task.submit（P1-2 红线）', (group) => {
  let teamId = 0
  let uidA = 0
  let uidB = 0
  const createdUserIds: number[] = []
  const createdTplIds: number[] = []
  const createdInstIds: number[] = []

  group.setup(async () => {
    const team = await Teams.create({
      name: `会签提交测试店-${process.pid}-${Date.now()}`, address: '会签路1号', status: 'active', sort_order: 0, created_by: 1, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    teamId = team.id

    const ua = await Users.create({ openid: `tsub_a_${Date.now()}`, nickname: '提交甲', display_name: '提交甲' } as any)
    const ub = await Users.create({ openid: `tsub_b_${Date.now()}`, nickname: '提交乙', display_name: '提交乙' })
    uidA = ua.id
    uidB = ub.id
    createdUserIds.push(ua.id, ub.id)
    for (const u of [ua, ub]) {
      await seedMember({ teamId: teamId, userId: u.id, role: 'staff', status: 'active', joinedAt: nowISO(),
      })
    }
  })

  group.teardown(async () => {
    // 按本 spec 创建的 id 精确回收（禁全表删——测试库是从 app 克隆的共享模板）
    if (createdInstIds.length) await TaskInstances.query().whereIn('id', createdInstIds).delete()
    if (createdTplIds.length) await TaskTemplates.query().whereIn('id', createdTplIds).delete()
    await Members.query().where('team_id', teamId).delete()
    if (createdUserIds.length) await Users.query().whereIn('id', createdUserIds).delete()
    await Teams.query().where('id', teamId).delete()
  })

  /** 无 task_complete 挂载的模板 → 走 simple fallback（确定性，不依赖 AI） */
  async function makeTemplate(): Promise<number> {
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: `会签模板-${Date.now()}-${Math.random()}`, type: 'simple',
      cycle_type: 'daily', enabled: true, mode: 2, priority: 'P2',
      origin: 'template', scope: 'store', created_at: nowISO(), updated_at: nowISO(),
    } as any)
    createdTplIds.push(tpl.id)
    return tpl.id
  }

  async function makeInstance(tplId: number, mode: number): Promise<number> {
    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tplId, name: `会签任务-${Date.now()}-${Math.random()}`,
      target: 'fixed', assignee_id: uidA, assignee_ids: JSON.stringify([uidA, uidB]),
      status: 'pending', reject_count: 0, notified: false,
      completed_by: JSON.stringify([]), priority: 'P2', mode, origin: 'manual',
      verify_history: JSON.stringify([]), creator_id: 1, deleted_at: null,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    createdInstIds.push(inst.id)
    return inst.id
  }

  const actor = (id: number, name: string) => ({ id, openid: `act_${id}`, name })

  test('① mode=1 会签：单人提交不完成，completed_by 含本人', async () => {
    const { submitInstance } = await import('../app/services/TaskService.js')
    const tplId = await makeTemplate()
    const instId = await makeInstance(tplId, 1)

    await submitInstance(teamId, instId, { note: '甲提交' }, actor(uidA, '提交甲') as any)

    const after = await TaskInstances.find(instId)
    assert.equal(after?.completed_at, null, '会签未签满时 completed_at 必须为 null（曾经被单人直接写值）')
    assert.notEqual(after?.status, 'verified', '会签未签满时不得置 verified')
    assert.deepEqual(JSON.parse(after?.completed_by ?? '[]'), [uidA], 'completed_by 必须累积签署人（曾经恒为空数组）')
  })

  test('② mode=1 会签：全员提交后才完成', async () => {
    const { submitInstance } = await import('../app/services/TaskService.js')
    const tplId = await makeTemplate()
    const instId = await makeInstance(tplId, 1)

    await submitInstance(teamId, instId, { note: '甲提交' }, actor(uidA, '提交甲') as any)
    await submitInstance(teamId, instId, { note: '乙提交' }, actor(uidB, '提交乙') as any)

    const after = await TaskInstances.find(instId)
    assert.ok(after?.completed_at, '全员签署后 completed_at 应落值')
    assert.equal(after?.status, 'verified', '全员签署后 status 应为 verified')
    const signed = JSON.parse(after?.completed_by ?? '[]').map(Number).sort()
    assert.deepEqual(signed, [uidA, uidB].sort(), 'completed_by 应含全部签署人')
  })

  test('③ mode=1 会签：同人重复提交 → 409', async () => {
    const { submitInstance } = await import('../app/services/TaskService.js')
    const tplId = await makeTemplate()
    const instId = await makeInstance(tplId, 1)

    await submitInstance(teamId, instId, { note: '甲提交' }, actor(uidA, '提交甲') as any)
    let msg = ''
    try {
      await submitInstance(teamId, instId, { note: '甲再提交' }, actor(uidA, '提交甲') as any)
    } catch (e: any) { msg = e?.message ?? String(e) }
    assert.match(msg, COPY_RE.countersign_resubmit_rejected, `重复签署应被拒，实际: ${msg}`)
  })

  test('④ mode=2 或签：单人提交即完成（行为不变）', async () => {
    const { submitInstance } = await import('../app/services/TaskService.js')
    const tplId = await makeTemplate()
    const instId = await makeInstance(tplId, 2)

    await submitInstance(teamId, instId, { note: '甲提交' }, actor(uidA, '提交甲') as any)

    const after = await TaskInstances.find(instId)
    assert.ok(after?.completed_at, '或签单人提交应即完成')
    assert.equal(after?.status, 'verified', '或签单人提交后 status 应为 verified')
  })
})