// tests/w23_rebuild_chain_kind_filter.spec.ts — 批E·W-23 红线：rebuildApprovalChain
// 清旧链必须**排除抄送行**（kind='cc'），其余旧审批行一律置 done。
//
// 缺陷（二检报告 §二 W-23 真残留，-13）：FlowEngine.rebuildApprovalChain 的
//   「旧 task 全部置 done」无 kind 谓词 → 混合 kind 重建后 cc 行被置 done 且不重建，
//   抄送语义丢失。批E 首版修法 = `.where('kind','approval')`（等值），红线 = 混合 kind 重建后 cc 行原样。
// 第二版缺陷（批F 全量 MP 套件抓到，本档补第二条红线）：等值谓词把 **kind 不等于 'approval'
//   的合法审批行一并排除在清理面外** —— approval_tasks.kind 列默认值是「审批处理」
//   （canon 口径：任务种类 approval / withdraw / reopen 等），凡建单未显式写 kind 的行
//   （历史数据、以及 MP 夹具 seedCanon 的形状）退回/重建后永远挂在 pending。
//   修法 = 改排除式（只跳 'cc'，NULL 与默认值行照旧置 done）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './factory_helper.js'

const nowISO = () => new Date().toISOString()
const Teams = (await import('../app/models/Teams.js')).default
const Users = (await import('../app/models/Users.js')).default
const ApprovalTasks = (await import('../app/models/ApprovalTasks.js')).default
const { rebuildApprovalChain } = await import('../app/services/lib/FlowEngine.js')
const { seedMember } = await import('./fixtures/member-seed.js')

test.group('W-23 rebuildApprovalChain kind 过滤（红线）', (group) => {
  let teamId = 0
  /** 审批人的 **`members.id`**——`approval_tasks.approver_id` 的外键指向 members(id) */
  let approverId = 0
  /** 审批人的 **`users.id`**——只用于建店列与清理，禁混进人员列 */
  let approverUserId = 0
  const businessId = 900000 + (Date.now() % 90000)

  group.setup(async () => {
    const u = await Users.create({ openid: `w23-ap-${Date.now()}`, nickname: 'W23审批人', display_name: 'W23审批人' } as any)
    approverUserId = Number(u.id)
    const team = await Teams.create({
      name: `W23店-${Date.now()}`, address: 'x', status: 'active', sort_order: 0, created_by: approverUserId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    teamId = team.id
    // 【取值域】`approval_tasks.approver_id` / `instance.member_id` 一律落 members.id。
    //   原先直接写 users.id：全量跑里两侧自增序列拉开即撞 `approval_tasks_approver_id_foreign`
    //   （单跑绿＝同号碰巧也有那个席位，属假绿）。
    const seat = await seedMember({
      teamId, userId: approverUserId, role: 'owner', status: 'active', joinedAt: nowISO(),
    })
    approverId = Number(seat.id)
  })

  group.teardown(async () => {
    await ApprovalTasks.query().where('business_type', 'leave').where('business_id', businessId).delete()
    await TeamMembersCleanup()
    await Teams.query().where('id', teamId).delete()
    await Users.query().where('id', approverUserId).delete()
  })
  async function TeamMembersCleanup() {
    const Members = (await import('../app/models/Members.js')).default
    await Members.query().where('team_id', teamId).delete()
  }

  test('混合 kind（approval+cc）重建后：旧 approval 置 done、cc 行原样保留且新链重建', async () => {
    await ApprovalTasks.create({
      team_id: teamId, business_type: 'leave', business_id: businessId,
      node_seq: 1, node_key: 'n1', node_name: '店长审批',
      approver_id: approverId, status: 'pending',
      comment: null, review_at: null, transferred_to: null, kind: 'approval',
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    const cc = await ApprovalTasks.create({
      team_id: teamId, business_type: 'leave', business_id: businessId,
      node_seq: 2, node_key: 'cc:n1', node_name: '📋 抄送老板',
      approver_id: approverId, status: 'cc',
      comment: null, review_at: null, transferred_to: null, kind: 'cc',
      created_at: nowISO(), updated_at: nowISO(),
    } as any)

    const created = await rebuildApprovalChain({
      businessType: 'leave', businessId, teamId,
      definition: { nodes: [{ key: 'n1', name: '店长审批', approver_type: 'user', approver_value: approverId }] },
      instance: { member_id: approverId, days: 1 },
      opts: { skipAutoApprove: true },
    })
    assert.ok(created.length >= 1, '新审批链应重建出来')

    const oldApproval = await ApprovalTasks.query()
      .where('business_type', 'leave').where('business_id', businessId)
      .where('kind', 'approval').where('id', 'not in', created.map((t) => t.id))
    assert.ok(oldApproval.length >= 1, '前提：应检出至少一条旧 approval 行')
    assert.deepEqual(
      oldApproval.filter(t => t.status !== 'done').map(t => t.id),
      [],
      '旧 approval 行应全部置 done',
    )

    const ccAfter = await ApprovalTasks.find(cc.id)
    assert.equal(ccAfter?.kind, 'cc', 'cc 行 kind 不变')
    assert.equal(ccAfter?.status, 'cc',
      `cc 行必须原样保留（修复前被无 kind 谓词的清链改成 done 且不重建 → 抄送语义丢失）`)
  })

  test('非 approval 形状的旧审批行（列默认值「审批处理」/ NULL / withdraw）重建后同样置 done，只跳 cc', async () => {
    const mk = (kind: string | null, seq: number) => ApprovalTasks.create({
      team_id: teamId, business_type: 'leave', business_id: businessId,
      node_seq: seq, node_key: `n${seq}`, node_name: `节点${seq}`,
      approver_id: approverId, status: 'pending',
      comment: null, review_at: null, transferred_to: null, kind,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    const legacyDefault = await mk('审批处理', 11)
    const nullKind = await mk(null, 12)
    const withdraw = await mk('withdraw', 13)
    const ccAgain = await mk('cc', 14)

    const created = await rebuildApprovalChain({
      businessType: 'leave', businessId, teamId,
      definition: { nodes: [{ key: 'n1', name: '店长审批', approver_type: 'user', approver_value: approverId }] },
      instance: { member_id: approverId, days: 1 },
      opts: { skipAutoApprove: true },
    })
    assert.ok(created.length >= 1, '新审批链应重建出来')

    for (const [label, id] of [['列默认值「审批处理」', legacyDefault.id], ['NULL', nullKind.id], ['withdraw', withdraw.id]] as const) {
      const row = await ApprovalTasks.find(id as number)
      assert.equal(row?.status, 'done', `kind=${label} 的旧审批行必须被清链置 done（等值 kind='approval' 会把它漏在 pending）`)
    }
    const ccRow = await ApprovalTasks.find(ccAgain.id as number)
    assert.equal(ccRow?.status, 'pending', 'cc 行仍不得被清链改动')
  })
})
