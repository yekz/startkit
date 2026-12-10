// tests/approval_flows.spec.ts — 审批流程管理集成验收（P2-1 版本历史/回滚 + P0-2 语义校验）
// 覆盖：approval_flow.update 变更留快照 + version+1；history 倒序列表；rollback 恢复历史版本；
//       非法 definition（P0-2 语义白名单）→ 400；非 owner → 403
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'
import { login } from './helpers'
// OD-12-C 批 5-H：本支那枚自定义流名后缀是服务端模板产出（`ApprovalFlowService.ts:377`／`:393`），面值进单源
import { COPY_TEXT } from './fixtures/error-copy.js'
import type { FlowDefinition } from '../app/services/lib/FlowEngine.js'

const OWNER_OPENID = 'o_fake_owner_001'
const TAG = `aflow-${process.pid}`

const Teams = (await import('../app/models/Teams.js')).default
const ApprovalFlows = (await import('../app/models/ApprovalFlows.js')).default
const ApprovalFlowVersions = (await import('../app/models/ApprovalFlowVersions.js')).default
const ApprovalTasks = (await import('../app/models/ApprovalTasks.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
// 自建店 + 老板席位行（原写死 TEAM_2 = 2 吃基线预置店，模板克隆后该行不存在）
const { seedOwnerTeam } = await import('./fixtures/owner-team.js')

/** 合法简版 def（对齐引擎 schema：2 节点依次审批） */
function makeDef(name: string): FlowDefinition & { name: string } {
  return {
    name: `flow-${name}`,
    nodes: [
      { key: 'manager', name: '店长审批', approver_type: 'role', approver_value: 'manager', fallback_chain: ['owner'] },
      { key: 'owner', name: '老板审批', approver_type: 'role', approver_value: 'owner', fallback_chain: [] },
    ],
  }
}

async function callFlow(token: string, action: string, data: Record<string, unknown>) {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  return (await res.json()) as { code: number; msg: string; data?: any }
}

test.group('审批流程管理', (group) => {
  let ownerToken = ''
  let ownerSeatId = 0
  let teamId = 0

  group.setup(async () => {
    const owner = await login(OWNER_OPENID, '示例老板')
    ownerToken = owner.data.token
    const seeded = await seedOwnerTeam(`${TAG}-流程店`, owner.data.user_id)
    teamId = seeded.teamId
    ownerSeatId = seeded.seatId
  })

  group.teardown(async () => {
    const flowIds = (await ApprovalFlows.query().where('team_id', teamId)).map((r) => r.id)
    if (flowIds.length) {
      await ApprovalFlowVersions.query().whereIn('flow_id', flowIds).delete()
      await ApprovalTasks.query().where('team_id', teamId).delete()
      await ApprovalFlows.query().whereIn('id', flowIds).delete()
    }
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
  })

  test('update：变更留快照 + version 递增；history 倒序可见', async () => {
    const defV1 = JSON.stringify(makeDef('v1'))
    const createdFlow = await ApprovalFlows.create({
      team_id: teamId, business_type: 'leave', name: 'test-flow',
      version: 1, is_active: true, definition: defV1,
      // 自动生成 Model（normalizeDateTime 钩子）——created_at/updated_at 传 ISO 字符串
      created_by: ownerSeatId, updated_by: ownerSeatId, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    })
    const flowId = createdFlow.id

    // update v1 → v2
    const defV2 = makeDef('v2')
    const r = await callFlow(ownerToken, 'approval_flow.update', { id: flowId, definition: defV2 })
    assert.strictEqual(r.code, 0, JSON.stringify(r))
    assert.strictEqual(r.data.version, 2, 'update 后 version 应 +1')

    // history：1 条（v1 快照）
    const h = await callFlow(ownerToken, 'approval_flow.history', { id: flowId })
    assert.strictEqual(h.code, 0)
    assert.strictEqual(h.data.length, 1, '应恰有 1 条 v1 快照')
    const snap = JSON.parse(h.data[0].definition)
    assert.strictEqual(snap.name, 'flow-v1', '快照内容应为变更前 definition')
    assert.strictEqual(h.data[0].version, 1, '快照 version 为变更前版本号')
  })

  test('rollback：回滚到 v1 → 内容恢复 + 再 bump；history 追加', async () => {
    // 自足：独立建 flow（v1）→ update 到 v2 → rollback 到 v1 快照
    // 本组 makeDef 为店长+老板两节点，expense 配置面 fail-closed 仅许单节点
    const flow = await ApprovalFlows.create({
      team_id: teamId, business_type: 'lend', name: 'test-flow-rb',
      version: 1, is_active: true, definition: JSON.stringify(makeDef('v1')),
      created_by: ownerSeatId, updated_by: ownerSeatId, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    })
    // update → v2（留 v1 快照）
    const u = await callFlow(ownerToken, 'approval_flow.update', { id: flow.id, definition: makeDef('v2') })
    assert.strictEqual(u.code, 0, JSON.stringify(u))
    assert.strictEqual(u.data.version, 2)

    // 历史快照应为 v1
    const hBefore = await callFlow(ownerToken, 'approval_flow.history', { id: flow.id })
    assert.strictEqual(hBefore.code, 0)
    assert.strictEqual(hBefore.data.length, 1, 'update 后应有 1 条 v1 快照')
    const v1Snap = hBefore.data[0]
    assert.strictEqual(v1Snap.version, 1)

    // rollback → v3（再次快照 v2 + 恢复 v1 内容 + bump）
    const rb = await callFlow(ownerToken, 'approval_flow.rollback', { id: flow.id, version_id: v1Snap.id })
    assert.strictEqual(rb.code, 0, JSON.stringify(rb))
    assert.strictEqual(rb.data.version, 3, '回滚后 version 应再 bump')
    assert.strictEqual(JSON.parse(rb.data.definition).name, 'flow-v1', 'definition 应恢复为 v1 内容')

    const hAfter = await callFlow(ownerToken, 'approval_flow.history', { id: flow.id })
    assert.strictEqual(hAfter.data.length, 2, '回滚前快照 + v1 快照 = 2 条')
  })

  test('update：语义非法 definition（P0-2 白名单）→ 400；非 owner → 403', async () => {
    // 自足：独立建 flow
    const flow = await ApprovalFlows.create({
      team_id: teamId, business_type: 'swap', name: 'test-flow-bad',
      version: 1, is_active: true, definition: JSON.stringify(makeDef('v1')),
      created_by: ownerSeatId, updated_by: ownerSeatId, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    })

    // op 白名单外
    const bad = makeDef('bad')
    bad.nodes[0]!.auto_approve_when = { field: 'x', op: 'contains' as any, value: '1' }
    const rBad = await callFlow(ownerToken, 'approval_flow.update', { id: flow.id, definition: bad })
    assert.strictEqual(rBad.code, 400, `非法 op 应 400：${JSON.stringify(rBad)}`)

    // 非 owner staff → 403
    const staff = await login('flows-staff', '店员')
    await seedMember({
      teamId: teamId, userId: staff.data.user_id, role: 'staff', status: 'active',
      joinedAt: new Date().toISOString(),
    })
    const rStaff = await callFlow(staff.data.token, 'approval_flow.update', { id: flow.id, definition: makeDef('x') })
    assert.strictEqual(rStaff.code, 403, `staff 无权管理流程：${JSON.stringify(rStaff)}`)
  })

  test('P2-3 抄送节点：cc_nodes 校验通过 + preview 返回抄送解析（cc_steps）', async () => {
    const flow = await ApprovalFlows.create({
      team_id: teamId, business_type: 'stock', name: 'test-flow-cc',
      version: 1, is_active: true, definition: JSON.stringify(makeDef('v1')),
      created_by: ownerSeatId, updated_by: ownerSeatId, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    })

    // 带 cc_nodes 的合法定义（抄送人 = owner 本人）
    const def = makeDef('cc')
    def.cc_nodes = [
      { key: 'cc-owner', name: '抄送老板', approver_type: 'user', approver_value: String(ownerSeatId), fallback_chain: [] },
    ]
    const u = await callFlow(ownerToken, 'approval_flow.update', { id: flow.id, definition: def })
    assert.strictEqual(u.code, 0, `cc_nodes 应通过 schema 校验：${JSON.stringify(u)}`)
    assert.strictEqual(u.data.version, 2)

    // preview 应返回主链 steps + cc_steps（抄送人已解析）
    const p = await callFlow(ownerToken, 'approval_flow.preview', { id: flow.id, team_id: teamId, mock_form: {} })
    assert.strictEqual(p.code, 0, JSON.stringify(p))
    assert.strictEqual(p.data.node_count, 2, '主链 2 节点')
    assert.strictEqual(p.data.steps.length, 2)
    assert.ok(Array.isArray(p.data.cc_steps), '应返回 cc_steps 数组')
    assert.strictEqual(p.data.cc_steps.length, 1, '抄送节点 1 条')
    assert.strictEqual(p.data.cc_steps[0].node_key, 'cc-owner')
    assert.strictEqual(p.data.cc_steps[0].approver_user_id, ownerSeatId, '抄送人应解析为 owner')
    assert.strictEqual(p.data.cc_steps[0].resolved_by, `user:${ownerSeatId}`)

    // 非法 cc_nodes（op 白名单外）→ 400
    const bad = makeDef('bad-cc')
    bad.cc_nodes = [{ key: 'cc-x', name: '坏抄送', approver_type: 'user', approver_value: '', fallback_chain: [] }]
    const rBad = await callFlow(ownerToken, 'approval_flow.update', { id: flow.id, definition: bad })
    assert.strictEqual(rBad.code, 400, `非法 cc_nodes（user 必填 approver_value）应 400：${JSON.stringify(rBad)}`)
  })

  test('P2-3 attachCcTasks：definition.cc_nodes 解析为 kind=cc 任务，无可解析抄送人则静默跳过', async () => {
    const { resolveCcTasks, attachCcTasks } = await import('../app/services/lib/FlowEngine.js')
    const instance = { member_id: ownerSeatId }

    // cc_nodes 含可解析（user=owner）+ 不可解析（form_field 引用 instance 不存在字段 → userId null）→ 仅 1 条落库
    const def = makeDef('cc-lib')
    def.cc_nodes = [
      { key: 'cc-owner', name: '抄送老板', approver_type: 'user', approver_value: String(ownerSeatId), fallback_chain: [] },
      { key: 'cc-field', name: '抄送表单人', approver_type: 'form_field', approver_value: 'cc_user_id', fallback_chain: [] },
    ]
    const tasks = await resolveCcTasks(def!, instance, teamId)
    assert.strictEqual(tasks.length, 1, '仅可解析的抄送人生成任务（form_field 无值跳过）')
    assert.strictEqual(tasks[0]!.nodeKey, 'cc:cc-owner')
    assert.strictEqual(tasks[0]!.kind, 'cc')
    assert.strictEqual(tasks[0]!.status, 'cc')
    assert.strictEqual(tasks[0]!.nodeSeq, 2 + 1, 'nodeSeq 在主链(2节点)之后')

    // attachCcTasks 落库（用真实 ApprovalTasks.create，脱离事务）
    const created: any[] = []
    await attachCcTasks({
      definition: def, instance, teamId,
      businessType: 'swap', businessId: 1,
      create: async (payload: any) => {
        const row = await ApprovalTasks.create(payload)
        created.push(row)
        return row
      },
    })
    assert.strictEqual(created.length, 1, '落库 1 条 cc 任务')
    assert.strictEqual(created[0].kind, 'cc')
    assert.strictEqual(created[0].status, 'cc')
    assert.strictEqual(created[0].business_type, 'swap')
    assert.strictEqual(created[0].approver_id, ownerSeatId)

    // 无 cc_nodes → 空数组（不落库）
    const none = await resolveCcTasks(makeDef('none')!, instance, teamId)
    assert.strictEqual(none.length, 0)
  })

  test('P2-3 接线：真实流程定义 cc_nodes → attachCcTasksByBusiness 读库落库', async () => {
    const { attachCcTasksByBusiness } = await import('../app/services/lib/FlowEngine.js')

    // 其 definition 已含 cc_nodes=[cc-owner(user=ownerSeatId)]，uk_active_per_team 每类型仅 1 条 active）
    const created: any[] = []
    await attachCcTasksByBusiness({
      businessType: 'stock', teamId, businessId: 777001,
      instance: { member_id: ownerSeatId },
      create: async (payload: any) => {
        const row = await ApprovalTasks.create(payload)
        created.push(row)
        return row
      },
    })

    assert.strictEqual(created.length, 1, '读真实流程定义应解析出 1 条抄送')
    assert.strictEqual(created[0].business_type, 'stock')
    assert.strictEqual(created[0].business_id, 777001)
    assert.strictEqual(created[0].kind, 'cc')
    assert.strictEqual(created[0].node_key, 'cc:cc-owner')
    assert.strictEqual(created[0].approver_id, ownerSeatId)
  })
})

// ─── AUD-02：预置 Flow Definition 配置断言（seeder 零覆盖修复）───
//  新增：ApprovalFlowSeeder 的预置 flow 定义此前无任何测试覆盖，
// AUD-02（店长自审 auto_approve_when value_from 取错参照物）正是因零覆盖导致。
// 本组测试直接 import injectFlows() + DB assert，不依赖 HTTP controller。
//
// 批 L-29 片 3 收尾：injectFlows() 对 4 条全局流是 delete+insert
// （02_ApprovalFlowSeeder.ts:82-88）⇒ 每跑一次换一遍自增 id；而 133 迁移播种的
// form_mounts（approval_* 四槽 ref_id 指向原流 id）不随 id 变 ⇒ approvalFlowRefBySlot
// 反查新 id 后挂载失配，下游依赖种子审批挂载的 spec 全量序下静默 400
// （leave_form_content_forward ①③ 复现点：单跑绿、全量红）。本组 teardown 把
// 4 条全局流按原 id 灌回（快照/还原走原生 SQL，形态同 shared_baseline.ts）。
// 的快照/还原脚手架）整组删除：`FLOW_DEFS` 现为零注册业务类型（老板 Q3 甲：审批引擎留作通用能力），
// `injectFlows()` 不产任何全局默认流 ⇒ 「SWAP_FLOW 自审语义」没有对象。审批流程的通用能力
// （create_custom／update／rollback／reset_to_global／cc 节点）仍由本文件其余用例执法。

// ── U-P0-12：补齐 approval_flow.create_custom / list / show / reset_to_global 四条 action 的
//    Japa 集成覆盖。背景：guards.yaml node_ratchet baseline 把这 5 个 action 登记为豁免并注称
//    「由 Japa 集成测试覆盖」，但实测本文件原先只出现 update/rollback/history/preview 四个字面量——
//    create_custom 等 4 条零测试，note 不成立。本组用例让 note 变真，并使豁免可被移除。
//
//    与既有用例及其它 spec 抢同一 (team_id, business_type) 唯一位；group.teardown 清净，零跨 spec 污染。
const B5_BUSINESS_TYPE = 'b5_flow_probe'

/**
 * 清净 B5 探针流程（含其版本快照）。
 * `approval_flow_versions.flow_id` 是指向 `approval_flows` 的 RESTRICT 外键（canon 关系无
 * on_delete=cascade），任何「先删流程」的路径都必须先删快照，否则 delete 直接报
 * `Cannot delete or update a parent row`。AUD2-P0-3 批 2 起 reset 也留快照，故本函数是
 * 本组唯一的清净入口（setup / teardown / 用例内重建前置均走它）。
 */
async function purgeB5Flows(teamId?: number) {
  const q = ApprovalFlows.query().where('business_type', B5_BUSINESS_TYPE)
  if (teamId != null) q.where('team_id', teamId)
  const ids = (await q).map((r) => r.id)
  if (!ids.length) return
  await ApprovalFlowVersions.query().whereIn('flow_id', ids).delete()
  await ApprovalFlows.query().where('business_type', B5_BUSINESS_TYPE).whereIn('id', ids).delete()
}

test.group('U-P0-12：approval_flow.create_custom / list / show / reset_to_global 覆盖', (group) => {
  let ownerToken = ''
  let ownerSeatId = 0
  let teamId = 0
  let globalFlowId = 0

  group.setup(async () => {
    const owner = await login(OWNER_OPENID, '示例老板')
    ownerToken = owner.data.token
    const seeded = await seedOwnerTeam(`${TAG}-B5店`, owner.data.user_id)
    teamId = seeded.teamId
    ownerSeatId = seeded.seatId

    // 自建全局默认（team_id=null）——createCustomFlow 的 copy 源
    await purgeB5Flows()
    const g = await ApprovalFlows.create({
      team_id: null, business_type: B5_BUSINESS_TYPE, name: 'B5 全局默认',
      version: 1, is_active: true, definition: JSON.stringify(makeDef('g')),
      created_by: ownerSeatId, updated_by: ownerSeatId,
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    })
    globalFlowId = g.id
  })

  group.teardown(async () => {
    await purgeB5Flows()
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
  })

  test('create_custom：从全局默认 copy 出店铺自定义流程；重复调用幂等', async () => {
    const r1 = await callFlow(ownerToken, 'approval_flow.create_custom', { team_id: teamId, business_type: B5_BUSINESS_TYPE })
    assert.strictEqual(r1.code, 0, JSON.stringify(r1))
    assert.strictEqual(Number(r1.data.team_id), teamId, '自定义流程应挂在目标店')
    assert.strictEqual(r1.data.business_type, B5_BUSINESS_TYPE)
    assert.strictEqual(JSON.parse(r1.data.definition).name, 'flow-g', 'definition 应来自全局默认')

    // 幂等：已存在 active 店铺自定义 → 返回同一条，不重复建
    const r2 = await callFlow(ownerToken, 'approval_flow.create_custom', { team_id: teamId, business_type: B5_BUSINESS_TYPE })
    assert.strictEqual(r2.code, 0, JSON.stringify(r2))
    assert.strictEqual(r2.data.id, r1.data.id, '重复调用应返回同一条（幂等），而非新建')
    const cnt = await ApprovalFlows.query().where('business_type', B5_BUSINESS_TYPE).where('team_id', teamId)
    assert.strictEqual(cnt.length, 1, '该店该类型只应有 1 条 active 自定义流程')
  })

  test('create_custom：非 owner → 403；缺 business_type → 400', async () => {
    const staff = await login('b5-flow-staff', '店员')
    await seedMember({
      teamId: teamId, userId: staff.data.user_id, role: 'staff', status: 'active',
      joinedAt: new Date().toISOString(),
    })
    const r = await callFlow(staff.data.token, 'approval_flow.create_custom', { team_id: teamId, business_type: B5_BUSINESS_TYPE })
    assert.strictEqual(r.code, 403, `staff 无权创建店铺流程：${JSON.stringify(r)}`)

    const bad = await callFlow(ownerToken, 'approval_flow.create_custom', { team_id: teamId })
    assert.strictEqual(bad.code, 400, `缺 business_type 应 400：${JSON.stringify(bad)}`)
  })

  test('list：按店返回「全局默认 ∪ 本店自定义」', async () => {
    const c = await callFlow(ownerToken, 'approval_flow.create_custom', { team_id: teamId, business_type: B5_BUSINESS_TYPE })
    assert.strictEqual(c.code, 0, JSON.stringify(c))

    const r = await callFlow(ownerToken, 'approval_flow.list', { team_id: teamId })
    assert.strictEqual(r.code, 0, JSON.stringify(r))
    assert.ok(Array.isArray(r.data), 'list 应返回数组')
    const ids = r.data.map((x: any) => x.id)
    assert.ok(ids.includes(globalFlowId), '应含全局默认（team_id=null）')
    assert.ok(ids.includes(c.data.id), '应含本店自定义')
    assert.ok(r.data.every((x: any) => x.team_id === null || Number(x.team_id) === teamId),
      'list 不应泄漏其它店流程')
  })

  test('show：返回 parsedDefinition；非 owner → 403', async () => {
    const c = await callFlow(ownerToken, 'approval_flow.create_custom', { team_id: teamId, business_type: B5_BUSINESS_TYPE })
    const r = await callFlow(ownerToken, 'approval_flow.show', { id: c.data.id })
    assert.strictEqual(r.code, 0, JSON.stringify(r))
    assert.strictEqual(r.data.id, c.data.id)
    assert.strictEqual(r.data.parsedDefinition.name, 'flow-g', 'show 应附带解析后的 definition')

    const staff = await login('b5-show-staff', '店员')
    const r403 = await callFlow(staff.data.token, 'approval_flow.show', { id: c.data.id })
    assert.strictEqual(r403.code, 403, `staff 无权查看：${JSON.stringify(r403)}`)
  })

  test('reset_to_global：店铺自定义置失效；对全局默认调用 → 400', async () => {
    const c = await callFlow(ownerToken, 'approval_flow.create_custom', { team_id: teamId, business_type: B5_BUSINESS_TYPE })
    const r = await callFlow(ownerToken, 'approval_flow.reset_to_global', { id: c.data.id })
    assert.strictEqual(r.code, 0, JSON.stringify(r))

    const after = await ApprovalFlows.find(c.data.id)
    assert.strictEqual(Number(after!.is_active), 0, '回退后店铺自定义应 is_active=false（回落到全局默认）')

    // 全局默认（team_id=null）不是店铺自定义 → 400
    const rBad = await callFlow(ownerToken, 'approval_flow.reset_to_global', { id: globalFlowId })
    assert.strictEqual(rBad.code, 400, `对全局默认做回退应 400：${JSON.stringify(rBad)}`)
  })

  // AUD2-P0-3 批 2 红线①：createCustomFlow 是「幂等读 → INSERT」，两读之间无互斥。
  // 本表**已有**唯一索引 uk_active_per_team(business_type, team_id, is_active)，所以实测症状
  // 不是「落两行脏数据」而是**后到者撞键、raw INSERT 的报错一路冒到 Controller → 前端收到 500**
  // （首轮实测 dev 探针响应体 `Duplicate entry 'b5_flow_probe-2-1' for key
  // 'approval_flows.uk_active_per_team'`；生产 `NODE_ENV=production` 经 `publicErrorText()` 收敛为
  // 「服务内部错误」，裸 SQL 不出网——见 `services/lib/safe-error.ts` 的环境口径）。
  // 补店铺行 FOR UPDATE 后，后到者在锁释放后读到前者已提交
  // 的行、按『已存在』幂等返回；唯一索引继续当最后一道兜底。
  // 服务层直调而非 HTTP：同一事件循环内两条查询链交错更紧，竞态可确定性复现。
  test('并发双插：两路同时 createCustomFlow → 两路皆成功且只 1 条 active（店铺行 FOR UPDATE 串行化）', async () => {
    const { createCustomFlow } = await import('../app/services/ApprovalFlowService.js')
    for (let round = 1; round <= 5; round++) {
      await purgeB5Flows(teamId)
      // 判据入参＝会话 actor（openid 锚）。传裸 members.id 会撞上 2026-11-09 修的 P1 洞形态：
      // 服务层不再按 members.id 猜身份，裸 id 一律 fail-closed（403）⇒ 本用例会假红。
      const ownerActor = { id: ownerSeatId, openid: OWNER_OPENID }
      const req = () => createCustomFlow(ownerActor, teamId, B5_BUSINESS_TYPE)
      const [a, b] = await Promise.all([req(), req()])
      assert.strictEqual(a.code, 0, `第 ${round} 轮甲：${JSON.stringify(a)}`)
      assert.strictEqual(b.code, 0, `第 ${round} 轮乙：${JSON.stringify(b)}`)
      const rows = await ApprovalFlows.query()
        .where('business_type', B5_BUSINESS_TYPE).where('team_id', teamId).where('is_active', true)
      assert.strictEqual(rows.length, 1, `第 ${round} 轮并发创建落 ${rows.length} 条 active 自定义（同店同类型只能有一条）`)
      assert.strictEqual(Number((a as any).data?.id), Number((b as any).data?.id), `第 ${round} 轮两路应返回同一条（后到者走幂等分支）`)
    }
  })

  // AUD2-P0-3 批 2 红线②：reset 是一次**变更**，原实现裸 `save()` 既不 bump version 也不留快照
  // → 本域审计链（approval_flow_versions）在 is_active 上断裂，且乐观锁基准恒停在旧版本。
  test('reset_to_global：置失效须 version 递增 + 留变更前快照（与 update/rollback 同链）', async () => {
    const c = await callFlow(ownerToken, 'approval_flow.create_custom', { team_id: teamId, business_type: B5_BUSINESS_TYPE })
    const before = await ApprovalFlows.find(c.data.id)
    const h0 = await callFlow(ownerToken, 'approval_flow.history', { id: c.data.id })
    const r = await callFlow(ownerToken, 'approval_flow.reset_to_global', { id: c.data.id })
    assert.strictEqual(r.code, 0, JSON.stringify(r))

    const after = await ApprovalFlows.find(c.data.id)
    assert.strictEqual(Number(after!.is_active), 0, '回退后店铺自定义应 is_active=false')
    assert.strictEqual(after!.version, before!.version + 1, '回退是变更：version 必须递增（乐观锁基准不能失真）')
    const h1 = await callFlow(ownerToken, 'approval_flow.history', { id: c.data.id })
    assert.strictEqual(h1.data.length, h0.data.length + 1, '回退前必须留变更前快照，否则审计链断裂')
    const snap = JSON.parse(h1.data[0].definition)
    assert.strictEqual(snap.name, 'flow-g', '快照应为回退前的 definition（来自全局默认的自定义副本）')
  })

  // AUD2-P0-3 批 2 坐实缺陷的收口红线（修法①）：`uk_active_per_team`
  // 的键含 `is_active` → 同店同类型**只容一行 inactive**。原实现「回退留旧行 + 再自定义插新行」
  // 让「自定义→回退→再自定义→再回退」这条正常管理路径在第二轮回退必撞键（探针实测
  // `Duplicate entry 'b5_flow_probe-2-0' for key 'approval_flows.uk_active_per_team'` → 500；
  // 生产响应体经 `publicErrorText()` 收敛为「服务内部错误」，见 §红线①同款口径）。
  // 修法＝`createCustomFlow` 命中 inactive 旧行时**复活**它，
  // 于是每店每类型恒 ≤1 行、索引语义回到本意；**不动 schema、不动索引**。
  test('二轮回退：自定义→回退→再自定义→再回退全绿，同店同类型恒 1 行（复活旧行而非插新行）', async () => {
    await purgeB5Flows(teamId)

    const c1 = await callFlow(ownerToken, 'approval_flow.create_custom', { team_id: teamId, business_type: B5_BUSINESS_TYPE })
    assert.strictEqual(c1.code, 0, `第一轮自定义：${JSON.stringify(c1)}`)
    const r1 = await callFlow(ownerToken, 'approval_flow.reset_to_global', { id: c1.data.id })
    assert.strictEqual(r1.code, 0, `第一轮回退：${JSON.stringify(r1)}`)

    const c2 = await callFlow(ownerToken, 'approval_flow.create_custom', { team_id: teamId, business_type: B5_BUSINESS_TYPE })
    assert.strictEqual(c2.code, 0, `第二轮自定义：${JSON.stringify(c2)}`)

    const r2 = await callFlow(ownerToken, 'approval_flow.reset_to_global', { id: c2.data.id })
    assert.strictEqual(r2.code, 0, `第二轮回退不得撞 uk_active_per_team：${JSON.stringify(r2)}`)

    assert.strictEqual(Number(c2.data.id), Number(c1.data.id), '第二轮自定义应复活已回退的旧行，不得插出第二条')

    const rows = await ApprovalFlows.query().where('business_type', B5_BUSINESS_TYPE).where('team_id', teamId)
    assert.strictEqual(rows.length, 1, '同店同类型恒 ≤1 行——复活手法维持的不变量（active 与 inactive 各一行即回到撞键态）')
  })

  // 复活的**内容**语义：不是把旧副本的 is_active 翻回来，而是「等同于全新自定义」。
  // 否则回退期间总部对全局默认的修改会被静默吞掉（旧定义复活 = 本店停在过期流程）。
  test('复活旧行：重取全局默认的最新定义 + version 递增 + 留变更前快照', async () => {
    await purgeB5Flows(teamId)
    const c1 = await callFlow(ownerToken, 'approval_flow.create_custom', { team_id: teamId, business_type: B5_BUSINESS_TYPE })
    assert.strictEqual(c1.code, 0, JSON.stringify(c1))
    assert.strictEqual((await callFlow(ownerToken, 'approval_flow.reset_to_global', { id: c1.data.id })).code, 0)

    const g = await ApprovalFlows.find(globalFlowId)
    await g!.merge({ definition: JSON.stringify(makeDef('g2')) }).save()

    const mid = await ApprovalFlows.find(c1.data.id)
    const h0 = await callFlow(ownerToken, 'approval_flow.history', { id: c1.data.id })
    const c2 = await callFlow(ownerToken, 'approval_flow.create_custom', { team_id: teamId, business_type: B5_BUSINESS_TYPE })
    assert.strictEqual(c2.code, 0, JSON.stringify(c2))
    assert.strictEqual(JSON.parse(c2.data.definition).name, 'flow-g2', '复活须重取全局默认的最新定义，不得复用回退前的旧副本')
    assert.strictEqual(c2.data.name, `${g!.name}${COPY_TEXT.approval_flow_team_custom_suffix}`, 'name 随全局默认当前值重算')
    assert.strictEqual(c2.data.version, mid!.version + 1, '复活是一次变更：version 须递增（乐观锁基准不能失真）')

    const h1 = await callFlow(ownerToken, 'approval_flow.history', { id: c1.data.id })
    assert.strictEqual(h1.data.length, h0.data.length + 1, '复活前必须留变更前快照，否则审计链在 is_active 上再次断裂')
  })
})