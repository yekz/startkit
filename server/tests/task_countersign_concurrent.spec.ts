// tests/task_countersign_concurrent.spec.ts — 会签并发签署不丢更新（P1-1 红线）
//
// 背景：completeInstance 的会签签署是「读快照 → 内存计算 → 全量覆写」，全程无锁。
//   两笔并发各自基于同一份旧快照计算后互相覆盖（lost update）→ 后写者抹掉先写者的签名
//   → completed_by 只留一人、completed_at 恒 null → 任务**永久卡 pending**，
//   且两个请求都返回成功（故障静默）。
//
// 修复：把「重读（forUpdate 行锁）→ 会签计算 → 落库」收进同一事务（项目既有范式，
//
// 本 spec 钉死：
//   ① 两人真并发完成 → completed_by 含两人、completed_at 落值、status=verified
//   ② 同一人并发重复完成 → 不得双签名（幂等/冲突语义不破坏）
//   ③ 或签（mode=2）并发 → 仍正常完成（回归护栏）
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const Users = (await import('../app/models/Users.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
import { seedMember } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()

test.group('会签并发签署不丢更新（P1-1 红线）', (group) => {
  let teamId = 0
  let uidA = 0
  let uidB = 0
  const createdUserIds: number[] = []
  const createdTplIds: number[] = []
  const createdInstIds: number[] = []

  group.setup(async () => {
    const team = await Teams.create({
      name: `会签并发测试店-${process.pid}-${Date.now()}`, address: '并发路1号', status: 'active', sort_order: 0, created_by: 1, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    teamId = team.id
    const ua = await Users.create({ openid: `ccs_a_${Date.now()}`, nickname: '并发甲', display_name: '并发甲' } as any)
    const ub = await Users.create({ openid: `ccs_b_${Date.now()}`, nickname: '并发乙', display_name: '并发乙' } as any)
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

  async function makeInstance(mode: number): Promise<number> {
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: `并发模板-${Date.now()}-${Math.random()}`, type: 'simple',
      cycle_type: 'daily', enabled: true, mode: 2, priority: 'P2',
      origin: 'template', scope: 'store', created_at: nowISO(), updated_at: nowISO(),
    } as any)
    createdTplIds.push(tpl.id)
    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tpl.id, name: `并发任务-${Date.now()}-${Math.random()}`,
      target: 'fixed', assignee_id: uidA, assignee_ids: JSON.stringify([uidA, uidB]),
      status: 'pending', reject_count: 0, notified: false,
      completed_by: JSON.stringify([]), priority: 'P2', mode, origin: 'manual',
      verify_history: JSON.stringify([]), creator_id: 1, deleted_at: null,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    createdInstIds.push(inst.id)
    return inst.id
  }

  test('① 两人真并发完成 → 签名不丢、任务完成', async () => {
    const { completeInstance } = await import('../app/services/TaskService.js')
    const instId = await makeInstance(1)

    // 真并发：两请求同时进入（无行锁时会各自基于旧快照覆写 → 只留一人）
    await Promise.allSettled([
      completeInstance(teamId, instId, { id: uidA } as any),
      completeInstance(teamId, instId, { id: uidB } as any),
    ])

    const after = await TaskInstances.find(instId)
    const signed = JSON.parse(after?.completed_by ?? '[]').map(Number).sort()
    assert.deepEqual(signed, [uidA, uidB].sort(),
      `并发签署丢更新：completed_by 应为两人，实际 ${JSON.stringify(signed)}`)
    assert.ok(after?.completed_at, '两人签满后 completed_at 应落值（无锁时恒 null → 任务永卡 pending）')
    assert.equal(after?.status, 'verified', '签满后 status 应为 verified')
  })

  test('② 同一人并发重复完成 → 不得双签名', async () => {
    const { completeInstance } = await import('../app/services/TaskService.js')
    const instId = await makeInstance(1)

    await Promise.allSettled([
      completeInstance(teamId, instId, { id: uidA } as any),
      completeInstance(teamId, instId, { id: uidA } as any),
    ])

    const after = await TaskInstances.find(instId)
    const signed = JSON.parse(after?.completed_by ?? '[]').map(Number)
    assert.equal(signed.filter((x: number) => x === uidA).length, 1, '同一人不得被重复计入签署名单')
    assert.equal(after?.completed_at, null, '仅一人签署（会签未满）时不得置完成')
  })

  test('③ 或签（mode=2）并发 → 仍正常完成（回归护栏）', async () => {
    const { completeInstance } = await import('../app/services/TaskService.js')
    const instId = await makeInstance(2)

    await Promise.allSettled([
      completeInstance(teamId, instId, { id: uidA } as any),
      completeInstance(teamId, instId, { id: uidB } as any),
    ])

    const after = await TaskInstances.find(instId)
    assert.ok(after?.completed_at, '或签任一完成即应落 completed_at')
    assert.equal(after?.status, 'verified', '或签完成后 status 应为 verified')
  })
})