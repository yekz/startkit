// tests/task_escalate_closed_revive_guards.spec.ts — 已关闭实例走升级处置腿的**契约锁**（原待办 :24，归档）
//
// 契约（逐字裁「甲＝补 closed 守卫」，R-SCHD-22 同批由「不设状态门」反转为「只设 closed 终态门」）：
//    `handleEscalation` 锁内重读拦 `status === 'closed'`，故管理端三条处置腿
//    （reassign／forceDone／reopen）对已关闭实例一律 409「任务已关闭，无法处置」，
//    实例状态与 `closed_at`／`closed_by` 均不得被改动。
//    对照同域其余写路径同闸＝complete／submit／manualVerifyInstance
//    见 `err.conflict('任务已关闭…')`，批量关闭 closeTaskInstances 对 closed 直接 skip。
//
// 本档去留＝契约本身：摘掉 closed 守卫即三条翻转即红；端上不可达（admin-web 四处调用点全在
//   status==='escalated' 门后、reassign 那条腿零调用点），本档守的是「直连 API＋schedule.manage」那条腿。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { login } from './helpers'
import './factory_helper.js'
// OD-12-C 批 5-I：三条腿的文案面取自单源、code 面取自 `ERROR_CODES`（禁写数字字面量）；
// 「打回重做」是本档自己传给 `reopen` 的 note **入参**（服务端不回显它做判据）＝测试数据，留本文件具名常量。
import { COPY } from './fixtures/error-copy.js'
import { ERROR_CODES } from '../app/services/util.js'

const SEED_REOPEN_NOTE = '打回重做'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const { handleEscalation } = await import('../app/services/TaskService.js')

const nowISO = () => new Date().toISOString()

test.group('升级处置腿对 closed 实例的契约（三条腿恒 409、实例不动）', (group) => {
  let teamId = 0
  let ownerId = 0
  let staffA = 0
  let staffB = 0

  group.setup(async () => {
    const owner = await login(`tec-boss-${Date.now()}`, '处置复活老板')
    const a = await login(`tec-a-${Date.now()}`, '处置复活店员A')
    const b = await login(`tec-b-${Date.now()}`, '处置复活店员B')
    ownerId = owner.data.user_id; staffA = a.data.user_id; staffB = b.data.user_id

    const team = await Teams.create({
      name: `处置复活店-${process.pid}`, address: '测试', status: 'active',
      sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = team.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
    await seedMember({ teamId: teamId, userId: staffA, role: 'staff', status: 'active', joinedAt: nowISO() })
    await seedMember({ teamId: teamId, userId: staffB, role: 'staff', status: 'active', joinedAt: nowISO() })
  })

  group.teardown(async () => {
    await TaskInstances.query().where('team_id', teamId).delete()
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
  })

  /** 已关闭实例：形状对齐 closeTaskInstances 的落库结果（status/closed_at/closed_by 三件齐） */
  async function seedClosedTask(name: string) {
    return TaskInstances.create({
      team_id: teamId, name,
      origin: 'manual', business_type: null, business_id: null,
      target: 'fixed', role_id: null,
      assignee_id: staffA, assignee_ids: JSON.stringify([staffA]),
      status: 'closed', escalated_at: null,
      closed_at: nowISO(), closed_by: ownerId,
      due_at: null, available_at: null,
      completed_by: JSON.stringify([]),
      checkpoint_photos: null, client_token: null, photo_file_id: null,
      image_url: null, ai_result: null, verify_history: null,
      note: '人工关闭', creator_id: ownerId, reject_count: 0, notified: false,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
  }

  const actor = () => ({ id: ownerId, openid: String(ownerId), nickname: '处置复活老板' }) as any

  test('reassign：closed 实例 409，状态与责任人、关闭痕迹均不动', async () => {
    const t = await seedClosedTask('关闭后重派契约锁')
    await assert.rejects(
      () => handleEscalation(teamId, t.id, 'reassign', { assignee_id: staffB }, actor()),
      (e: any) => e?.code === ERROR_CODES.conflict && COPY.task_closed_prefix.test(String(e?.message)),
      '契约＝closed 是业务终态，reassign 必 409「任务已关闭，无法处置」'
    )

    const after = await TaskInstances.find(t.id)
    assert.strictEqual(after!.status, 'closed', '409 后不得被拉回 pending')
    assert.strictEqual(after!.assignee_id, staffA, '被拒的转派不得改动责任人')
    assert.ok(after!.closed_at, 'closed_at 保持')
    assert.strictEqual(Number(after!.closed_by), ownerId, 'closed_by 保持')
  })

  test('forceDone：closed 实例 409，不落 verified、不写 completed_at', async () => {
    const t = await seedClosedTask('关闭后强完契约锁')
    await assert.rejects(
      () => handleEscalation(teamId, t.id, 'forceDone', {}, actor()),
      (e: any) => e?.code === ERROR_CODES.conflict && COPY.task_closed_prefix.test(String(e?.message)),
      '契约＝同一处置腿家族一律拦 closed，forceDone 不得例外'
    )

    const after = await TaskInstances.find(t.id)
    assert.strictEqual(after!.status, 'closed', '不得被直写成 verified')
    assert.strictEqual(after!.completed_at, null, 'completed_at 不得凭空出现＝同一实例两套终态')
    assert.ok(after!.closed_at, 'closed_at 保持')
  })

  test('reopen：closed 实例 409，不回 pending、reject_count 不清零', async () => {
    const t = await seedClosedTask('关闭后打回契约锁')
    await TaskInstances.query().where('id', t.id).update({ reject_count: 2 })

    await assert.rejects(
      () => handleEscalation(teamId, t.id, 'reopen', { note: SEED_REOPEN_NOTE }, actor()),
      (e: any) => e?.code === ERROR_CODES.conflict && COPY.task_closed_prefix.test(String(e?.message)),
      '契约＝reopen 同样不看 closed 放行'
    )

    const after = await TaskInstances.find(t.id)
    assert.strictEqual(after!.status, 'closed', '不得被放回流转')
    assert.strictEqual(Number(after!.reject_count), 2, '驳回计数不得被清零')
    assert.strictEqual(after!.note, '人工关闭', 'note 不得被处置留言覆写')
    assert.ok(after!.closed_at, 'closed_at 保持')
  })
})
