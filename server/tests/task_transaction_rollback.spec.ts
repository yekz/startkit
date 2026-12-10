// tests/task_transaction_rollback.spec.ts — AUD2-P0-3 批 1：TaskService 状态推进链事务与并发红线
//
// 本批要修的真实缺陷形态（回源码重取证结论，见 docs/方案/-AUD2-P0-3-核心写路径事务专项方案.md §三）：
//   TaskService 的「读快照 → 内存计算 → 全量覆写」（会签 completed_by 累积、驳回 reject_count 递增）
//   全程无事务无锁。`forUpdate()` 的行锁只在事务内持续，无事务时锁随单条 SELECT 立即释放，
//   故两笔并发各自基于同一份旧值计算后互相覆盖（lost update），且两个请求都返回成功（故障静默）。
//
// 因此本 spec 的红线是**并发丢更新**与**事务边界归属**，不是「注入失败看回滚」：
//   加固后每个方法在事务内的业务写只有 1 跳（AI attach 与事件 emit 按方案 §3.2 一律留在 commit 后），
//   单跳写失败=该写本身失败，回滚与否同义反复、零信息量（方案 §五 用例 #6 对 createInstance 的判定推广至此）。
//
// 钉死：
//   ① submitInstance 会签并发双签 → 两个签名都在（丢更新不复现）
//   ② manualVerifyInstance 并发双驳 → reject_count 累积为 2（递增不得被并发吞掉 = 超拒门槛）
//   ③ 外层已开事务时调用 → 被调方的写随外层事务一起回滚（双模签名；防 LendingService 嵌套事务类回归）
//   ④ batchCloseInstances 逐条一个事务 → 单条失败不牵连其余（partial-success 契约，证伪「整体大事务」误改）
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import mysql from 'mysql2/promise'
import { getTestDbConfig } from './helpers'

import './factory_helper.js'

const MYSQL_CFG = getTestDbConfig()
async function run(sql: string) {
  const conn = await mysql.createConnection(MYSQL_CFG)
  try { await conn.query(sql) } finally { await conn.end() }
}

const nowISO = () => new Date().toISOString()

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const Users = (await import('../app/models/Users.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const lucidDb = (await import('@adonisjs/lucid/services/db')).default

const { submitInstance, manualVerifyInstance, batchCloseInstances } = await import('../app/services/TaskService.js')
import { seedMember } from './fixtures/member-seed.js'

/** 每对并发跑几轮：并发窗口依赖 await 交错，单轮可能偶然串行，多轮把「不复现」钉成结论 */
const ROUNDS = 5

test.group('TaskService 状态推进链事务与并发红线（AUD2-P0-3 批 1）', (group) => {
  let teamId = 0
  let uidA = 0
  let uidB = 0
  const createdUserIds: number[] = []
  const createdTplIds: number[] = []
  const createdInstIds: number[] = []

  group.setup(async () => {
    const team = await Teams.create({
      name: `事务红线测试店-${process.pid}-${Date.now()}`, address: '事务路1号', status: 'active', sort_order: 0, created_by: 1, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    teamId = team.id
    const ua = await Users.create({ openid: `tx_a_${Date.now()}`, nickname: '事务甲', display_name: '事务甲' } as any)
    const ub = await Users.create({ openid: `tx_b_${Date.now()}`, nickname: '事务乙', display_name: '事务乙' } as any)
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

  /** 无 task_complete 挂载的模板 → submitInstance 走 simple 分支（确定性，不依赖 AI） */
  async function makeTemplate(): Promise<number> {
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: `事务模板-${Date.now()}-${Math.random()}`, type: 'simple',
      cycle_type: 'daily', enabled: true, mode: 2, priority: 'P2',
      origin: 'template', scope: 'store', created_at: nowISO(), updated_at: nowISO(),
    } as any)
    createdTplIds.push(tpl.id)
    return tpl.id
  }

  async function makeInstance(tplId: number, mode: number): Promise<number> {
    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tplId, name: `事务任务-${Date.now()}-${Math.random()}`,
      target: 'fixed', assignee_id: uidA, assignee_ids: JSON.stringify([uidA, uidB]),
      status: 'pending', reject_count: 0, notified: false,
      completed_by: JSON.stringify([]), priority: 'P2', mode, origin: 'manual',
      verify_history: JSON.stringify([]), creator_id: 1, deleted_at: null,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    createdInstIds.push(inst.id)
    return inst.id
  }

  const actor = (id: number) => ({ id, openid: `act_${id}` }) as any

  // ── ① 会签并发双签 ──
  test('① submitInstance 会签（mode=1）并发双签 → 两个签名都在、签满即完成', async () => {
    const tplId = await makeTemplate()
    const lost: number[] = []
    for (let i = 0; i < ROUNDS; i++) {
      const instId = await makeInstance(tplId, 1)
      await Promise.allSettled([
        submitInstance(teamId, instId, { note: '甲提交' }, actor(uidA)),
        submitInstance(teamId, instId, { note: '乙提交' }, actor(uidB)),
      ])
      const after = await TaskInstances.find(instId)
      const signed = JSON.parse(after?.completed_by ?? '[]').map(Number).sort((x: number, y: number) => x - y)
      if (signed.length !== 2) lost.push(i)
      assert.ok(after?.completed_at, `第 ${i} 轮：两人签满后 completed_at 必须落值（丢更新时恒 null → 任务永久卡 pending）`)
      assert.equal(after?.status, 'verified', `第 ${i} 轮：签满后 status 应为 verified`)
    }
    assert.deepEqual(lost, [], `${lost.length}/${ROUNDS} 轮并发签署发生丢更新（completed_by 只剩一人）`)
  })

  // ── ② 人工核验并发驳回计数 ──
  test('② manualVerifyInstance 并发双驳 → reject_count 累积为 2（递增不得被并发吞掉）', async () => {
    const tplId = await makeTemplate()
    const swallowed: number[] = []
    for (let i = 0; i < ROUNDS; i++) {
      const instId = await makeInstance(tplId, 2)
      await Promise.allSettled([
        manualVerifyInstance(teamId, instId, false, '甲驳', actor(uidA)),
        manualVerifyInstance(teamId, instId, false, '乙驳', actor(uidB)),
      ])
      const after = await TaskInstances.find(instId)
      if (Number(after?.reject_count) !== 2) swallowed.push(i)
    }
    assert.deepEqual(swallowed, [],
      `${swallowed.length}/${ROUNDS} 轮并发核验把 reject_count 从 2 吞成 ${swallowed.length ? 1 : 2}——递增计数丢更新会架空「超拒升级」门槛`)
  })

  // ── ③ 外层事务回滚联动（双模签名） ──
  test('③ 外层已开事务时调用 submitInstance → 外层回滚则任务写一并回滚', async () => {
    const tplId = await makeTemplate()
    const instId = await makeInstance(tplId, 2)

    const trx = await lucidDb.transaction()
    try {
      // 加固签名：末参传外部事务时被调方必须复用该事务（禁自开第二层）
      await (submitInstance as any)(teamId, instId, { note: '编排内提交' }, actor(uidA), trx)
    } finally {
      await trx.rollback()
    }

    const after = await TaskInstances.find(instId)
    assert.deepEqual(JSON.parse(after?.completed_by ?? '[]'), [],
      '外层事务回滚后 completed_by 必须保持空数组——被调方自开事务=编排方失去原子性（LendingService 嵌套事务同族形状）')
    assert.equal(after?.status, 'pending', '外层事务回滚后 status 必须保持 pending')
  })

  // ── ④ 批量关闭逐条事务隔离（partial-success 契约） ──
  test('④ batchCloseInstances 中间一条注入失败 → 前后两条照样关闭、失败项进 skipped', async () => {
    const tplId = await makeTemplate()
    const id1 = await makeInstance(tplId, 2)
    const id2 = await makeInstance(tplId, 2)
    const id3 = await makeInstance(tplId, 2)

    // 只打断第 2 条的关闭写（条件 trigger 精准注入，禁整表无条件——否则前置校验用例一起红，失去归因）
    await run(`CREATE TRIGGER trg_batch_close_inject BEFORE UPDATE ON task_instances
      FOR EACH ROW BEGIN IF NEW.status = 'closed' AND OLD.id = ${id2} THEN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'inject'; END IF; END`)

    let result: Awaited<ReturnType<typeof batchCloseInstances>> | undefined
    let threw: unknown = null
    try {
      result = await batchCloseInstances(teamId, [id1, id2, id3], '批量收口', actor(uidA))
    } catch (e) {
      threw = e
    } finally {
      await run('DROP TRIGGER IF EXISTS trg_batch_close_inject')
    }

    assert.equal(threw, null, `单条注入失败不得冒泡中断整批（partial-success 契约）：${String(threw)}`)
    const rows = await TaskInstances.query().whereIn('id', [id1, id2, id3])
      .orderBy('id', 'asc') as Array<{ id: number; status: string | null }>
    const statusOf = new Map(rows.map((r) => [Number(r.id), r.status]))
    assert.equal(statusOf.get(id1), 'closed', '第 1 条须已提交（逐条事务，不被后续失败牵连）')
    assert.equal(statusOf.get(id2), 'pending', '第 2 条须回滚为 pending（该条自身事务内失败）')
    assert.equal(statusOf.get(id3), 'closed', '第 3 条须继续处理（整体大事务误改契约时它会被牵连或根本不执行）')
    assert.deepEqual(result?.skipped.map((s) => Number(s.instance_id)), [id2], '失败项须进 skipped[]，供列表逐条提示')
    assert.equal(result?.closed, 2, 'closed 计数须为 2')
  })
})
