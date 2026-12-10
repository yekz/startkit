// tests/p2_approval_task_correctness_guards.spec.ts — 审批与任务正确性红线（审计批二 N-21 / N-22 / N-23）
// 缺陷全文、根因与裁定：docs/方案/-系统缺陷审计批二修复方案.md（主表见 -系统缺陷审计-新增缺陷批次）
//
//   N-21 会签重启只清 completed_at 不清 completed_by → 原签署人再提交恒 409，任务永久卡死
//   N-22 提前完成的入参在 controller+validator 不透传 → service 已实现的功能在 HTTP 面恒 409
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import mysql from 'mysql2/promise'
import { getTestDbConfig, login } from './helpers'
import { BASE_URL } from './bootstrap.js'
import { COPY_RE } from './fixtures/error-copy.js'
import { ERROR_CODES } from '../app/services/util.js'

import './factory_helper.js'
import { TeamFactory } from '../database/factories/team_factory.js'

const MYSQL_CFG = getTestDbConfig()
const nowISO = () => new Date().toISOString()

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember, openidOf } = await import('./fixtures/member-seed.js')
const ApprovalFlows = (await import('../app/models/ApprovalFlows.js')).default
const ApprovalFlowVersions = (await import('../app/models/ApprovalFlowVersions.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const { restartInstance, completeInstance } = await import('../app/services/TaskService.js')
const { updateFlow } = await import('../app/services/ApprovalFlowService.js')

async function api(token: string, data: Record<string, unknown>) {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(data),
  })
  return res.json() as Promise<{ code: number; msg: string; data: any }>
}
// login 会为每个 openid 建 admin_sessions（FK→users）及派生行——删用户前须先清，
// 逐条容错（表/列不符时跳过），范式同 serial_number_concurrent.spec
async function cleanupUsers(ids: number[]) {
  if (!ids.length) return
  const conn = await mysql.createConnection(MYSQL_CFG)
  try {
    for (const t of ['admin_sessions', 'user_prefs', 'notify_channels', 'impersonation_sessions', 'error_log', 'audit_logs']) {
      for (const id of ids) {
        await conn.query(`DELETE FROM ${t} WHERE user_id = ?`, id).catch(() => {})
      }
    }
    await conn.query(`DELETE FROM users WHERE id IN (${ids.map(() => '?').join(',')})`, ids)
  } finally { await conn.end() }
}

/** 建店 + 老板席位行。入参是 **users.id**（登录返回），返回里带 `seatId`（members.id）——
 *  业务人员列（created_by / creator_id / approver_id）一律用后者。 */
async function seedTeam(name: string, ownerUserId: number) {
  const team = await TeamFactory.merge({
    name, address: '测试', status: 'active',
    sort_order: 0, created_by: ownerUserId, version: 1,
    created_at: nowISO(), updated_at: nowISO(),
  }).create()
  const seat = await seedMember({ teamId: team.id, userId: ownerUserId, role: 'owner', status: 'active', joinedAt: nowISO() })
  return { team, seatId: Number(seat.id) }
}

// ── N-21：会签重启 ───────────────────────────────────────
test.group('N-21 会签任务重启清签署人（红线）', (group) => {
  let teamId = 0
  let aId = 0
  let bId = 0
  let instId = 0

  group.setup(async () => {
    const a = await TaskInstanceSeed('a')
    aId = a.a; bId = a.b; teamId = a.teamId
    instId = a.instId
  })

  async function TaskInstanceSeed(tag: string) {
    const Users = (await import('../app/models/Users.js')).default
    const ua = await Users.create({ openid: `p2n21a_${tag}_${Date.now()}`, nickname: '会签A', display_name: '会签A' } as any)
    const ub = await Users.create({ openid: `p2n21b_${tag}_${Date.now()}`, nickname: '会签B', display_name: '会签B' } as any)
    const team = await Teams.create({
      name: `N-21店-${tag}-${Date.now()}`, address: 'x', status: 'active', sort_order: 0, created_by: ua.id, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    await seedMember({ teamId: team.id, userId: ua.id, role: 'owner', status: 'active', joinedAt: nowISO() })
    await seedMember({ teamId: team.id, userId: ub.id, role: 'staff', status: 'active', joinedAt: nowISO() })
    const inst = await TaskInstances.create({
      team_id: team.id, name: '会签已签满实例', status: 'verified', mode: 1, template_id: null,
      assignee_id: ua.id, assignee_ids: JSON.stringify([ua.id, ub.id]),
      completed_by: JSON.stringify([ua.id, ub.id]), completed_at: nowISO(),
      origin: 'manual', priority: 'P2', reject_count: 0,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    return { teamId: team.id, a: ua.id, b: ub.id, instId: inst.id, userIds: [ua.id, ub.id] }
  }

  group.teardown(async () => {
    await TaskInstances.query().where('id', instId).delete()
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
    await cleanupUsers([aId, bId])
  })

  test('restart 后 completed_by 清空且原签署人可重新签署（保留即永久卡死）', async () => {
    await restartInstance(teamId, instId, { id: aId, openid: String(aId) } as any)
    const after = await TaskInstances.find(instId)
    assert.equal(after!.status, 'pending')
    assert.deepEqual(JSON.parse(String(after!.completed_by)), [], '重启=会签重来，completed_by 必须清空')

    // 原签署人 A 重新签署不得被「您已完成该任务的会签」拦截
    const r: any = await completeInstance(teamId, instId, { id: aId, openid: String(aId) } as any)
    assert.ok(r, 'A 应能重新签署')
    const after2 = await TaskInstances.find(instId)
    assert.deepEqual(JSON.parse(String(after2!.completed_by)), [aId], '重签后 completed_by 只含本轮签名')
  })
})

// ── N-22：提前完成 HTTP 透传 ─────────────────────────────
test.group('N-22 task.complete 透传提前完成二次确认（红线）', (group) => {
  let teamId = 0
  /** users.id —— login 返回的登录者身份，仅用于清理 */
  let aId = 0
  /** members.id —— 负责人列（assignee_id / assignee_ids）的取值域，判据 `Number(actor.id)` 也落这一域 */
  let aSeatId = 0
  let aToken = ''
  let instId = 0

  group.setup(async () => {
    const a = await login('p2n22-a', 'P2N22A')
    aId = a.data.user_id; aToken = a.data.token
    const { team, seatId } = await seedTeam('N-22提前完成店', aId)
    teamId = team.id
    aSeatId = seatId
    const tomorrow = new Date(Date.now() + 24 * 3600 * 1000)
    const pad = (n: number) => String(n).padStart(2, '0')
    const avail = `${tomorrow.getFullYear()}-${pad(tomorrow.getMonth() + 1)}-${pad(tomorrow.getDate())} 12:00:00`
    const inst = await TaskInstances.create({
      team_id: teamId, name: '允许提前完成任务', status: 'pending', mode: 2, template_id: null,
      assignee_id: aSeatId, assignee_ids: JSON.stringify([aSeatId]),
      origin: 'manual', priority: 'P2', reject_count: 0,
      available_at: avail, allow_early: true, early_completed: false,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    instId = inst.id
  })

  group.teardown(async () => {
    await TaskInstances.query().where('id', instId).delete()
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
    await cleanupUsers([aId])
  })

  test('对照：未带确认参数 → 409 needConfirm 语义保持', async () => {
    const j = await api(aToken, { action: 'task.complete', data: { team_id: teamId, instance_id: instId } })
    // OD-12-C 批 5-H＝体例第 1 条：原判据只验「非 0」＋文案交替形；现文案面进单源、code 面多钉一枚 409
    //（`TaskService.ts:1174` 走 `err.conflict`）＝零枚删除、零枚放宽，交替形判据本体一字未动
    assert.strictEqual(j.code, ERROR_CODES.conflict, `未带确认参数须 409，实际 code=${j.code} msg=${j.msg}`)
    assert.match(j.msg, COPY_RE.task_early_complete_needconfirm)
  })

  test('带 early_confirm + early_reason → 放行且原因落库（HTTP 面必须可满足）', async () => {
    const j = await api(aToken, {
      action: 'task.complete',
      data: { team_id: teamId, instance_id: instId, early_confirm: true, early_reason: '交接已口头确认' },
    })
    assert.equal(j.code, 0, `二次确认应可放行，实际 code=${j.code} msg=${j.msg}`)
    const after = await TaskInstances.find(instId)
    assert.equal(after!.early_reason, '交接已口头确认', 'early_reason 必须透传落库')
    assert.equal(after!.early_completed, true, 'early_completed 标记落库')
  })
})

// ── N-23：expense 多节点配置侧 fail-closed ───────────────
test.group('N-23 expense 审批链配置必须单节点（fail-closed 红线）', (group) => {
  const teamIds: number[] = []
  /** users.id —— 只用于验收与 teardown 清理 */
  let ownerUserId = 0
  /** members.id —— 业务人员列与 service actor 的取值域 */
  let ownerSeatId = 0
  const flowIds: number[] = []

  const twoNodes = {
    name: 'flow-2',
    nodes: [
      { key: 'manager', name: '店长审批', approver_type: 'role', approver_value: 'manager', fallback_chain: [] },
      { key: 'owner', name: '老板审批', approver_type: 'role', approver_value: 'owner', fallback_chain: [] },
    ],
  }
  const oneNode = {
    name: 'flow-1',
    nodes: [
      { key: 'owner', name: '老板审批', approver_type: 'role', approver_value: 'owner', fallback_chain: [] },
    ],
  }
  const withBranch = {
    name: 'flow-b',
    nodes: [{ key: 'owner', name: '老板审批', approver_type: 'role', approver_value: 'owner', fallback_chain: [] }],
    branches: [{
      condition: { field: 'amount', op: 'gte', value: 100 },
      branch_nodes: [
        { key: 'm', name: '店长', approver_type: 'role', approver_value: 'manager', fallback_chain: [] },
        { key: 'o', name: '老板', approver_type: 'role', approver_value: 'owner', fallback_chain: [] },
      ],
    }],
  }

  group.setup(async () => {
    const owner = await login('p2n23-boss', 'P2N23Boss')
    ownerUserId = owner.data.user_id
  })

  group.teardown(async () => {
    if (flowIds.length) {
      await ApprovalFlowVersions.query().whereIn('flow_id', flowIds).delete()
      await ApprovalFlows.query().whereIn('id', flowIds).delete()
    }
    for (const sid of teamIds) {
      await Members.query().where('team_id', sid).delete()
      await Teams.query().where('id', sid).delete()
    }
    await cleanupUsers([ownerUserId])
  })

  // uk_active_per_team：同店同 business_type 仅一条 active → 每用例独立建店，互不碰撞
  async function seedFlow(businessType: string) {
    const { team, seatId } = await seedTeam(`N-23流程店-${businessType}-${Date.now()}`, ownerUserId)
    teamIds.push(team.id)
    ownerSeatId = seatId
    const row = await ApprovalFlows.create({
      team_id: team.id, business_type: businessType, name: `p2n23-${businessType}`,
      version: 1, is_active: true, definition: JSON.stringify(oneNode),
      created_by: seatId, updated_by: seatId, created_at: nowISO(), updated_at: nowISO(),
    } as any)
    flowIds.push(row.id)
    return row.id
  }

  /**
   * 判据入参＝**会话 actor**（openid 锚）。2026-11-09 起 `ApprovalFlowService` 的权限判据
   * 不再接受裸 id：`auth_user.id` 属 users.id 空间，按 `members.id` 解释会取到别人的行（P1 越权）。
   * 这里用 owner 的 openid 锚 + 席位 id（仅供审计列），与控制器传 `auth_user` 同形。
   */
  async function ownerActor() {
    return { id: ownerSeatId, openid: await openidOf(ownerUserId) }
  }

  test('expense 流程保存 2 节点 → 400 拒绝（放行即线上审批全卡死）', async () => {
    const flowId = await seedFlow('expense')
    const r = await updateFlow(await ownerActor(), flowId, twoNodes as any)
    assert.strictEqual(r.code, ERROR_CODES.badRequest, `多节点 expense 必须 fail-closed，实际 code=${r.code}`)
    // OD-12-C 批 5-H：交替形判据本体一字未动，逐字搬进单源 `COPY_RE.expense_flow_single_node_rejected`
    assert.match(String(r.msg), COPY_RE.expense_flow_single_node_rejected)
  })

  test('expense 流程带多节点 branches（替换主链）同样 400', async () => {
    const flowId = await seedFlow('expense')
    const r = await updateFlow(await ownerActor(), flowId, withBranch as any)
    assert.notEqual(r.code, 0, 'branches 命中即替换主链为多节点，同样必须拒绝')
  })

  test('对照：expense 单节点保存正常通过', async () => {
    const flowId = await seedFlow('expense')
    const r = await updateFlow(await ownerActor(), flowId, oneNode as any)
    assert.equal(r.code, 0, `单节点 expense 不受影响，实际 msg=${String(r.msg)}`)
  })

  test('对照：leave 多节点流程不受误伤', async () => {
    const flowId = await seedFlow('leave')
    const r = await updateFlow(await ownerActor(), flowId, twoNodes as any)
    assert.equal(r.code, 0, `leave 两级审批是合法形态，实际 msg=${String(r.msg)}`)
  })
})
