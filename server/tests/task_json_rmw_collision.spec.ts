// tests/task_json_rmw_collision.spec.ts — AUD2-P0-3 批 3a：三处「无锁 JSON 读-改-写」并发丢更新红线
//
// 缺陷形态（回源码重取证，见 docs/方案/-AUD2-P0-3-核心写路径事务专项方案.md §7.1 A1/A2/A3）：
//   这三处不是「裸写丢审计」，而是 **整列 JSON 全量覆写**——
//   读实例/清单行 → 在内存里往数组塞一项 → `JSON.stringify` 覆盖整列 → `save()`。
//   两笔并发各自基于同一份旧数组计算，后写者把前者的整列覆盖掉，且两个请求都返回成功（故障静默）。
//   `forUpdate()` 的行锁只在事务内持续，无事务时锁随单条 SELECT 立即释放 ⇒ 现状等于完全没有串行化。
//
// 钉死（每对并发跑 ROUNDS 轮，把「不复现」钉成结论）：
//      同形态判据仍由 ② 负责人并发腿承载）
//   ② mutateMembers 并发双加负责人 → assignee_ids 两人都在 + assignee_id 首项不被清空
//   ③ upsertCustomField 并发 upsert 两个不同 key → 两个字段都在（清单行锁串行化）
//   ④ verifyInstance 并发双核验 → verify_history 累积 2 条
//      （原站点 `task_follower_authoritative.spec.ts` 的 T1/T2 盯的是同一函数的 follower 分支，
import { test } from '@japa/runner'
import assert from 'node:assert/strict'

import './factory_helper.js'
import { COPY } from './fixtures/error-copy.js'
import { ERROR_CODES } from '../app/services/util.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const Users = (await import('../app/models/Users.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const TaskLists = (await import('../app/models/TaskLists.js')).default

const { addAssignee, removeAssignee, verifyInstance } = await import('../app/services/TaskService.js')
const { upsertCustomField } = await import('../app/services/lib/task-lists.js')
import { seedMember } from './fixtures/member-seed.js'

const ROUNDS = 5
const nowISO = () => new Date().toISOString()

test.group('TaskService 无锁 JSON RMW 并发丢更新红线（AUD2-P0-3 批 3a）', (group) => {
  let teamId = 0
  let uidA = 0
  let uidB = 0
  const createdUserIds: number[] = []
  const createdTplIds: number[] = []
  const createdInstIds: number[] = []
  const createdListIds: number[] = []

  group.setup(async () => {
    const team = await Teams.create({
      name: `成员RMW测试店-${process.pid}-${Date.now()}`, address: 'RMW路1号', status: 'active', sort_order: 0, created_by: 1, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    teamId = team.id
    const ua = await Users.create({ openid: `rmw_a_${Date.now()}`, nickname: '成员甲', display_name: '成员甲' } as any)
    const ub = await Users.create({ openid: `rmw_b_${Date.now()}`, nickname: '成员乙', display_name: '成员乙' } as any)
    createdUserIds.push(ua.id, ub.id)
    // 业务人员列（assignee_id／assignee_ids／creator_id／task_lists.members.user_id／created_by）
    // 的取值域一律是 **members.id**；users.id 只用于建行与清理。
    for (const [u, which] of [[ua, 'A'], [ub, 'B']] as const) {
      const seat = await seedMember({ teamId: teamId, userId: u.id, role: 'staff', status: 'active', joinedAt: nowISO() })
      if (which === 'A') uidA = Number(seat.id)
      else uidB = Number(seat.id)
    }
  })

  group.teardown(async () => {
    if (createdInstIds.length) {
      await TaskInstances.query().whereIn('id', createdInstIds).delete()
    }
    if (createdListIds.length) await TaskLists.query().whereIn('id', createdListIds).delete()
    if (createdTplIds.length) await TaskTemplates.query().whereIn('id', createdTplIds).delete()
    await Members.query().where('team_id', teamId).delete()
    if (createdUserIds.length) await Users.query().whereIn('id', createdUserIds).delete()
    await Teams.query().where('id', teamId).delete()
  })

  async function makeInstance(opts: { withAssignee?: boolean } = {}): Promise<number> {
    const withAssignee = opts.withAssignee !== false
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: `RMW模板-${Date.now()}-${Math.random()}`, type: 'simple',
      cycle_type: 'daily', enabled: true, mode: 2, priority: 'P2',
      origin: 'template', scope: 'store', created_at: nowISO(), updated_at: nowISO(),
    } as any)
    createdTplIds.push(tpl.id)
    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tpl.id, name: `RMW任务-${Date.now()}-${Math.random()}`,
      target: 'fixed', assignee_id: withAssignee ? uidA : null,
      assignee_ids: JSON.stringify(withAssignee ? [uidA] : []),
      status: 'pending', reject_count: 0, notified: false,
      completed_by: JSON.stringify([]), priority: 'P2', mode: 2, origin: 'manual',
      verify_history: JSON.stringify([]), creator_id: uidA, deleted_at: null,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    createdInstIds.push(inst.id)
    return inst.id
  }

  async function makeList(): Promise<number> {
    const list = await TaskLists.create({
      team_id: teamId, name: `RMW清单-${Date.now()}-${Math.random()}`.slice(0, 50),
      members: JSON.stringify([{ user_id: uidA, role: 'owner' }]),
      custom_fields: JSON.stringify([]), created_by: uidA,
      created_at: nowISO(), updated_at: nowISO(), deleted_at: null,
    } as any)
    createdListIds.push(list.id)
    return list.id
  }

  const actor = (id: number) => ({ id, openid: `act_${id}` }) as any
  const idsOf = (raw: string | null) => JSON.parse(raw ?? '[]').map(Number).sort((x: number, y: number) => x - y)

  // ── ② 负责人并发双加 ──
  test('② addAssignee 并发双加负责人 → assignee_ids 两人都在且 assignee_id 首项仍在列表内', async () => {
    const lost: number[] = []
    for (let i = 0; i < ROUNDS; i++) {
      const instId = await makeInstance({ withAssignee: false })
      await Promise.allSettled([
        addAssignee(teamId, instId, uidA, actor(uidA)),
        addAssignee(teamId, instId, uidB, actor(uidA)),
      ])
      const after = await TaskInstances.find(instId)
      const assignees = idsOf(after?.assignee_ids ?? null)
      if (assignees.length !== 2) lost.push(i)
      assert.ok(after?.assignee_id != null && assignees.includes(Number(after.assignee_id)),
        `第 ${i} 轮：assignee_id 须始终是 assignee_ids 的成员`)
    }
    assert.deepEqual(lost, [],
      `${lost.length}/${ROUNDS} 轮并发加负责人发生丢更新（assignee_ids 只剩一人）`)
  })

  // ── ③ 清单自定义字段并发 upsert ──
  test('③ upsertCustomField 并发写入两个不同 key → 两个字段都在', async () => {
    const lost: number[] = []
    for (let i = 0; i < ROUNDS; i++) {
      const listId = await makeList()
      await Promise.allSettled([
        upsertCustomField(teamId, listId, { key: 'f1', type: 'text', label: '字段一' }, actor(uidA)),
        upsertCustomField(teamId, listId, { key: 'f2', type: 'number', label: '字段二' }, actor(uidA)),
      ])
      const after = await TaskLists.find(listId)
      const keys = (JSON.parse(after?.custom_fields ?? '[]') as Array<{ key: string }>).map((f) => f.key).sort()
      if (keys.length !== 2) lost.push(i)
    }
    assert.deepEqual(lost, [],
      `${lost.length}/${ROUNDS} 轮并发 upsert 自定义字段丢字段（后写者整列覆盖）——清单行须 FOR UPDATE 串行化`)
  })

  // ── ④ 核验历史并发双写 ──
  test('④ verifyInstance 并发双核验 → verify_history 累积 2 条', async () => {
    const swallowed: number[] = []
    for (let i = 0; i < ROUNDS; i++) {
      const instId = await makeInstance()
      await Promise.allSettled([
        verifyInstance(instId, teamId, { by_channel: '甲' }, actor(uidA)),
        verifyInstance(instId, teamId, { by_channel: '乙' }, actor(uidB)),
      ])
      const after = await TaskInstances.find(instId)
      if (JSON.parse(after?.verify_history ?? '[]').length !== 2) swallowed.push(i)
    }
    assert.deepEqual(swallowed, [],
      `${swallowed.length}/${ROUNDS} 轮并发核验把 verify_history 从 2 条吞成 1 条——核验留痕丢失即审计链断裂`)
  })

  // ── ⑤ 重复加同一成员判 409（换靶自 task_follower_authoritative T1）──
  test('⑤ addAssignee 加已在名单里的人 → 409「已在任务中」且整列不被改写', async () => {
    const instId = await makeInstance({ withAssignee: true })
    const before = idsOf((await TaskInstances.find(instId))?.assignee_ids ?? null)
    await assert.rejects(
      () => addAssignee(teamId, instId, uidA, actor(uidA)),
      (e: any) => e?.code === ERROR_CODES.conflict
        && COPY.task_member_already_in.test(String(e?.message)),
      `重复加同一成员须判 409「已在任务中」（整列覆写前的冲突闸），实际: ${JSON.stringify(before)}`,
    )
    const after = idsOf((await TaskInstances.find(instId))?.assignee_ids ?? null)
    assert.deepEqual(after, before, '409 分支须在写库前抛出，assignee_ids 不得被改写')
  })

  // ── ⑥ 删不在名单里的人判 409；删在列的最后一人→整列空且旧列首项同步清空（换靶自 T2）──
  test('⑥ removeAssignee 删非成员 → 409「不在任务中」；删末位成员 → assignee_id 首项同步清空', async () => {
    const instId = await makeInstance({ withAssignee: true })
    await assert.rejects(
      () => removeAssignee(teamId, instId, uidB, actor(uidA)),
      (e: any) => e?.code === ERROR_CODES.conflict
        && COPY.task_member_not_in.test(String(e?.message)),
      '删不在名单里的人须判 409「不在任务中」（禁静默成功，旧端行为）',
    )
    await removeAssignee(teamId, instId, uidA, actor(uidA))
    const after = await TaskInstances.find(instId)
    const assignees = idsOf(after?.assignee_ids ?? null)
    assert.deepEqual(assignees, [], '末位成员移除后 assignee_ids 应为空数组')
    assert.strictEqual(after?.assignee_id, null,
      'assignee_ids 清空时旧的 assignee_id 单列首项须同步置空（详情/列表的存量字段）')
  })
})
