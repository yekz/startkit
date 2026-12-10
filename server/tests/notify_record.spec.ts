// tests/notify_record.spec.ts — 通知发送记录（老板审核视角全量只读查询）验收
// 方案 docs/方案/-通知发送记录审核方案.md
// 覆盖：
//   ① 权限：非 owner 调 notify_record.list → 403
//   ② owner 全量列表：字段齐全 + id 倒序 + total 正确 + label 中文化
//   ③ 状态筛选：skipped（仅站内）/ sent（外发成功）各自命中
//   ④ notify_type 筛选：命中 + 非法类型 400
//   ⑤ 已读状态：markNotificationsRead 后行内 read_at 非空
//   ⑥ 分页：page_size 生效
// 方法：HTTP 集成（bootstrap 已启 server）+ 直调 service（createNotification / dispatch 注入 fake sender）
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'
import { TeamFactory } from '../database/factories/team_factory.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const Notifications = (await import('../app/models/Notifications.js')).default

const nowISO = () => new Date().toISOString()

async function login(code: string, nickname = ''): Promise<{ token: string; userId: number }> {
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

/** 自建 team + owner member（assertOwner 前置：任一 active 店 owner_id 命中） */
async function createOwnerTeam(codePrefix: string) {
  const who = await login(`${codePrefix}-${process.pid}-${Date.now()}`)
  const team = await TeamFactory.merge({
    name: `${codePrefix}测试店`,
    address: '测试路1号',
    status: 'active',
    sort_order: 0,
    created_by: who.userId,
    version: 1,
    created_at: nowISO(),
    updated_at: nowISO(),
  }).create()
  await seedMember({
    teamId: team.id,
    userId: who.userId,
    role: 'owner',
    status: 'active',
    joinedAt: nowISO(),
  })
  return { token: who.token, teamId: team.id, userId: who.userId }
}

/** 清空通知表（审核列表 = 全表查询，须隔离其他用例残留） */
async function resetRows() {
  await Notifications.query().delete()
}

/** 造一条站内通知（channels=[] → dispatch 后 skipped 仅站内） */
async function createInApp(userId: number, notifyType: string, title: string, content: string) {
  const svc = await import('../app/services/notification.js')
  return svc.createNotification({
    userId,
    teamId: 1,
    notifyType,
    title,
    content,
    page: 'pages/index/index?team_id=1',
    channels: [],
  })
}

/** 造一条外发通知并消费为 sent（fake sender 恒成功，零真实外发） */
async function createSent(userId: number, notifyType: string, title: string) {
  const svc = await import('../app/services/notification.js')
  const row = await svc.createNotification({
    userId,
    teamId: 1,
    notifyType,
    title,
    content: '外发内容',
    page: 'pages/index/index?team_id=1',
    channels: ['feishu'],
  })
  const res = await svc.dispatchPendingNotifications(50, async () => true)
  assert.ok(res.sent >= 1, 'dispatch 应至少 sent 1 条')
  return row
}

test.group('NotifyRecord', (group) => {
  let ownerToken: string
  let ownerId: number
  let staffToken: string

  group.setup(async () => {
    const owner = await createOwnerTeam('nr-owner')
    ownerToken = owner.token
    ownerId = owner.userId
    const staff = await login('nr-staff')
    staffToken = staff.token
  })

  group.teardown(async () => {
    await resetRows()
  })

  test('权限：非 owner 调 notify_record.list → 403', async () => {
    const r = await api(staffToken, 'notify_record.list', {})
    assert.equal(r.code, 403, `staff list 应 403: ${JSON.stringify(r)}`)
  })

  test('全量列表：字段齐全 + id 倒序 + total 正确 + label 中文化', async () => {
    await resetRows()
    //   （本例只验列表形状与 label 中文化，不验通知点语义）。
    await createInApp(ownerId, 'task_remind', '月初发放', '任务提醒 +100')
    await createSent(ownerId, 'approval_pending', '待审批提醒结果')
    const r = await api(ownerToken, 'notify_record.list', {})
    assert.equal(r.code, 0, `list 应成功: ${JSON.stringify(r)}`)
    const d = r.data
    assert.equal(d.total, 2, `total 应为 2: ${JSON.stringify(d.total)}`)
    assert.equal(d.items.length, 2)
    // id 倒序：后造的 approval_pending 在前
    assert.equal(d.items[0].notify_type, 'approval_pending')
    assert.ok(d.items[0].id > d.items[1].id, `应按 id 倒序: ${d.items[0].id} > ${d.items[1].id}`)
    // 字段齐全
    for (const item of d.items) {
      for (const k of ['id', 'created_at', 'notify_type', 'label', 'user_id',
        'dispatch_status', 'title', 'content', 'read_at', 'channels', 'page']) {
        assert.ok(k in item, `行应含字段 ${k}`)
      }
      assert.ok(item.label && item.label !== item.notify_type, `label 应中文化: ${item.label}`)
      assert.equal(item.user_id, ownerId)
      assert.equal(item.read_at, null, '未读记录 read_at 应为 null')
    }
    // 外发行状态与通道
    const sentRow = d.items.find((x: any) => x.notify_type === 'approval_pending')
    assert.equal(sentRow.dispatch_status, 'sent')
    assert.deepEqual(sentRow.channels, ['feishu'])
    // 仅站内行状态
    const skippedRow = d.items.find((x: any) => x.notify_type === 'task_remind')
    assert.equal(skippedRow.dispatch_status, 'skipped')
    assert.deepEqual(skippedRow.channels, [])
  })

  test('状态筛选：sent / skipped 各自命中', async () => {
    await resetRows()
    await createInApp(ownerId, 'task_remind', '站内A', '内容A')
    await createSent(ownerId, 'approval_pending', '外发B')
    const sent = await api(ownerToken, 'notify_record.list', { status: 'sent' })
    assert.equal(sent.code, 0)
    assert.equal(sent.data.total, 1)
    assert.equal(sent.data.items[0].dispatch_status, 'sent')
    const skipped = await api(ownerToken, 'notify_record.list', { status: 'skipped' })
    assert.equal(skipped.code, 0)
    assert.equal(skipped.data.total, 1)
    assert.equal(skipped.data.items[0].dispatch_status, 'skipped')
  })

  test('notify_type 筛选命中；非法类型 400', async () => {
    await resetRows()
    await createInApp(ownerId, 'task_remind', '站内A', '内容A')
    await createSent(ownerId, 'approval_pending', '外发B')
    const ok = await api(ownerToken, 'notify_record.list', { notify_type: 'task_remind' })
    assert.equal(ok.code, 0)
    assert.equal(ok.data.total, 1)
    assert.equal(ok.data.items[0].notify_type, 'task_remind')
    const bad = await api(ownerToken, 'notify_record.list', { notify_type: 'ghost_type' })
    assert.equal(bad.code, 400, `非法 notify_type 应 400: ${JSON.stringify(bad)}`)
  })

  test('已读状态：markNotificationsRead 后行内 read_at 非空', async () => {
    await resetRows()
    const row = await createInApp(ownerId, 'task_escalate', '任务升级', '任务 -3')
    await createInApp(ownerId, 'task_remind', '未读的', '内容B')
    const svc = await import('../app/services/notification.js')
    await svc.markNotificationsRead(ownerId, row!.id)
    const r = await api(ownerToken, 'notify_record.list', { notify_type: 'task_escalate' })
    assert.equal(r.code, 0)
    assert.equal(r.data.items.length, 1)
    assert.ok(r.data.items[0].read_at, `已读记录 read_at 应非空: ${JSON.stringify(r.data.items[0])}`)
  })

  test('分页：page_size 生效 + total 不变', async () => {
    await resetRows()
    for (let i = 0; i < 3; i++) {
      await createInApp(ownerId, 'task_remind', `批量${i}`, `内容${i}`)
    }
    const r = await api(ownerToken, 'notify_record.list', { page: 1, page_size: 2 })
    assert.equal(r.code, 0)
    assert.equal(r.data.total, 3, 'total 应为全量 3')
    assert.equal(r.data.items.length, 2, 'page_size=2 应只返回 2 条')
    assert.equal(r.data.page, 1)
    const r2 = await api(ownerToken, 'notify_record.list', { page: 2, page_size: 2 })
    assert.equal(r2.data.items.length, 1, '第 2 页应剩 1 条')
  })
})
