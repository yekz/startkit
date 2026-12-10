// tests/approval_pending_notify.spec.ts — 待审批通知（approval_pending）验收
// 方案 docs/方案/-待审批通知方案.md
//
// 背景（根治）：审批单提交/中间节点推进全程静默，审批人只能主动刷审批中心或等手动催办。
// 覆盖：
//   ① notifyPendingNodes 直调：只通知当前节点 + 同审批人多节点去重 + 零 pending no-op
//      （载体＝approval_tasks 通用链，business_type 取引擎未挂标签的 `task`，走「审批单」回落形态）
//   ② 通知点配置联动：notify_point.save 对 approval_pending 可配置（canon 枚举自动放行）
// 方法：HTTP 集成（bootstrap 独立 server；comments_service.spec GROUP3 同款建店基座）
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'
import { TeamFactory } from '../database/factories/team_factory.js'

const Notifications = (await import('../app/models/Notifications.js')).default
const ApprovalTasks = (await import('../app/models/ApprovalTasks.js')).default
const NotificationPointConfigs = (await import('../app/models/NotificationPointConfigs.js')).default
// canon 枚举同源：label 的应然值取自 canon `notification_type` desc 的生成物，不在 spec 里抄第二份字面量。
const { DESC } = await import('../app/canon-enums.generated.js')

const nowISO = () => new Date().toISOString()

async function login(code: string, nickname: string): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname }),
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

/** 建店 + owner 成员（可追加其他角色成员） */
async function createTeam(ownerId: number, extra: Array<{ userId: number; role: string }> = []) {
  const team = await TeamFactory.merge({
    name: `待审批通知店-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    address: '测试路1号',
    status: 'active',
    sort_order: 0,
    created_by: ownerId,
    version: 1,
    created_at: nowISO(),
    updated_at: nowISO(),
  }).create()
  const rows = [
    { team_id: team.id, user_id: ownerId, role: 'owner', status: 'active', joined_at: nowISO() },
    ...extra.map((e) => ({ team_id: team.id, user_id: e.userId, role: e.role, status: 'active', joined_at: nowISO() })),
  ]
  for (const r of rows) {
    await seedMember({
      teamId: r.team_id, userId: r.user_id, role: r.role, status: r.status, joinedAt: r.joined_at,
    })
  }
  return team.id
}

// 动态 import（factory_helper 已 boot）
const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
import { seedMember, memberIdOf } from './fixtures/member-seed.js'

test.group('待审批通知 · approval_pending', (group) => {
  let ownerToken: string
  let ownerId: number
  let staffId: number
  let teamId: number

  group.setup(async () => {
    const owner = await login(`apn-owner-${process.pid}-${Date.now()}`, '待审批通知老板')
    const staff = await login(`apn-staff-${process.pid}-${Date.now()}`, '待审批通知店员')
    ownerToken = owner.token
    ownerId = owner.userId
    void (staff.token)
    staffId = staff.userId
    teamId = await createTeam(ownerId, [{ userId: staffId, role: 'staff' }])

    // 【取值域换算】建店要吃 `users.id`，但 `approval_tasks.approver_id` 与
    //   `notifications.user_id` 的外键都指向 **members(id)**（库内实存
    //   `approval_tasks_approver_id_foreign` 等）。故建店后一律换成**席位主键**，
    //   本组后续所有人员列/收件人列都用它——按 users.id 写只是「同号碰巧也有席位」才不炸。
    ownerId = await memberIdOf(ownerId, teamId)
    staffId = await memberIdOf(staffId, teamId)
  })

  group.teardown(async () => {
    // 通知点配置行还原（test ④ 落过 enabled=false，不清会泄漏给其他 spec）
    await NotificationPointConfigs.query().delete()
    const svc = await import('../app/services/notification.js')
    svc.resetPointConfigCache()
    await Notifications.query().where('notify_type', 'approval_pending').delete()
    if (teamId) {
      const SerialCounters = (await import('../app/models/SerialCounters.js')).default
      await ApprovalTasks.query().where('team_id', teamId).delete()
      // serial_counters.team_id → teams 有 FK（审批单号发放落行），须先于删店清除
      await SerialCounters.query().where('team_id', teamId).delete()
      await Members.query().where('team_id', teamId).delete()
      await Teams.query().where('id', teamId).delete()
    }
  })

  /** 取本店 approval_pending 通知行 */
  async function pendingNotifs() {
    return Notifications.query().where('notify_type', 'approval_pending').where('team_id', teamId).orderBy('id', 'asc')
  }



  test('notifyPendingNodes 直调：只通知当前节点（未来节点不通知）+ 或签同节点去重 + 零 pending no-op', async () => {
    await Notifications.query().where('notify_type', 'approval_pending').delete()
    // 手工造 3 个 pending 节点：seq1 或签两任务（owner + staff）+ seq2 未来节点（owner）
    // FlowEngine 语义：多节点链所有节点一次性建成 pending，当前节点 = 首个 pending node_seq
    const mk = (nodeSeq: number, nodeKey: string, nodeName: string, approverId: number) => ApprovalTasks.create({
      team_id: teamId,
      business_type: 'task',
      business_id: 990001,
      node_seq: nodeSeq,
      node_key: nodeKey,
      node_name: nodeName,
      approver_id: approverId,
      status: 'pending',
      comment: null,
      review_at: null,
      transferred_to: null,
      kind: 'approval',
    })
    await mk(1, 'n1', '初审', ownerId)
    await mk(1, 'n1b', '初审或签', staffId)
    await mk(2, 'n2', '复审', ownerId)

    const { notifyPendingNodes } = await import('../app/services/lib/ApprovalRemind.js')
    await notifyPendingNodes({ businessType: 'task', businessId: 990001, teamId })

    let rows = await pendingNotifs()
    assert.equal(rows.length, 2, `只应通知当前节点（seq1）两名审批人，实际 ${rows.length}`)
    const byUser = new Map<number, string>()
    for (const r of rows) byUser.set(r.user_id, r.content)
    assert.ok(byUser.has(ownerId), '当前节点审批人 owner 应被通知')
    assert.ok(byUser.has(staffId), '当前节点或签人 staff 应被通知')
    for (const [, content] of byUser) {
      assert.ok(content.includes('初审'), `content 应为当前节点名（非未来节点「复审」）: ${content}`)
    }

    // 零 pending 单 → no-op（驳回/终态场景天然不通知）
    await notifyPendingNodes({ businessType: 'task', businessId: 990002, teamId })
    rows = await pendingNotifs()
    assert.equal(rows.length, 2, '零 pending 不应新增通知行')
  })

  test('通知点配置联动：notify_point.list 含 approval_pending 且可保存', async () => {
    const list = await api(ownerToken, 'notify_point.list', {})
    assert.equal(list.code, 0, `list 应成功: ${JSON.stringify(list)}`)
    const item = (list.data as any[]).find((x) => x.notify_type === 'approval_pending')
    assert.ok(item, 'list 应包含 approval_pending 通知点')
    assert.equal(item.label, DESC.notification_type!.approval_pending, 'label 应等于 canon notification_type 的 desc（同源，不在 spec 抄第二份）')

    const save = await api(ownerToken, 'notify_point.save', { notify_type: 'approval_pending', enabled: false, external: false, cc_user_ids: [] })
    assert.equal(save.code, 0, `approval_pending 应可配置: ${JSON.stringify(save)}`)

    // enabled=false 后 createNotification 直接跳过（不落库）
    // 注意：配置有进程内 30s 缓存——HTTP save 只失效 server 进程缓存，测试进程直调须手动 reset
    const svc = await import('../app/services/notification.js')
    svc.resetPointConfigCache()
    const row = await svc.createNotification({
      userId: ownerId,
      teamId,
      notifyType: 'approval_pending',
      title: '禁用后不应落库',
      content: 'x',
      page: `pages/approval/detail?kind=task&id=1&team_id=${teamId}`,
      channels: ['feishu'],
    })
    assert.equal(row, null, '禁用点 createNotification 应返回 null')
  })
})
