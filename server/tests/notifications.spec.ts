// tests/notifications.spec.ts — 系统内通知中心验收
// 方案 docs/方案/-系统内通知中心模块方案.md +  分类化改造（飞书对话式）
// 覆盖：
//   ① service.createNotification 落库（字段完整 + dispatch_status=pending + channels 序列化）
//   ② notification.list 权限（只能看自己）/ 分页 / 未读优先
//   ③ notification.unread_count 计数
//   ④ notification.read 单条 + 全部 + 幂等
//   ⑤ dispatch 聚合状态机：全通道成功→sent / 失败重试3次→failed / 空 channel→skipped / limit 分批
//   ⑥ notification.conversations 分类聚合（分组/未读/最后一条摘要/排序/跨用户隔离）
//   ⑦ notification.list notify_type 过滤 + order=time 纯时间序（分类内对话视图）
//   ⑧ notification.read notify_type 限定（分类内全部已读，只清本分类）
// 方法：HTTP 集成（bootstrap 已启 server）+ 直调 service.fail（dispatch 注入 fake sender，不打真实飞书）
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import { login } from './helpers'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'

// ── 动态 import（factory_helper 已 boot Ignitor，provider 已注册）──
const Notifications = (await import('../app/models/Notifications.js')).default

/** 快捷：POST /api（统一入口，action 协议） */
async function callApi(token: string, action: string, data: Record<string, unknown>) {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  const j: any = await res.json()
  return j as { code: number; msg: string; data: any }
}

/** 直调 dispatch 核心（注入 fake sender；façade+service 直调范式，同 leave_notify.spec） */
async function dispatchWith(sender: (row: any, channel: string) => Promise<boolean>, limit = 50) {
  const svc = await import('../app/services/notification.js')
  return svc.dispatchPendingNotifications(limit, sender)
}

const nowISO = () => new Date().toISOString()

test.group('Notifications', (group) => {
  let userA: number
  let userB: number
  let tokenA: string
  let tokenB: string
  let teamId = 1

  group.setup(async () => {
    const a = await login('ntf-user-a', '通知用户A')
    const b = await login('ntf-user-b', '通知用户B')
    userA = a.data.user_id
    userB = b.data.user_id
    tokenA = a.data.token
    tokenB = b.data.token
  })

  // 涉敏 test 顶部手动调用：清空整张通知表（本模块专属表，且 dispatch 是「全量消费」
  // 语义）——不清空则前序 test 及并行其他 spec 的 createNotification 落库会污染
  // 后续「精确未读计数 / dispatch sent 计数」断言（实测 6 失败全是数据耦合）。
  async function clearNotifications() {
    await Notifications.query().delete()
  }

  test('service.createNotification 落库：字段完整 + pending + channels 序列化', async () => {
    await clearNotifications()
    const svc = await import('../app/services/notification.js')
    // 造数即判据（OD-12-C 批 2 体例：测试自造的 payload 留本文件做具名常量，不进文案单源）——
    // data 只写一次，入参与期望落库 JSON 共用同一份，不再各抄一遍字面量。
    const wechatData = { thing1: { value: '年假' }, thing2: { value: '已通过' } }
    const row = await svc.createNotification({
      userId: userA,
      teamId,
      notifyType: 'leave_result',
      title: '请假审批结果',
      content: '您的年假申请已通过',
      page: 'pages/approval/detail?kind=leave&id=1&team_id=1',
      data: wechatData,
      channels: ['feishu'],
    })
    assert.ok(row!.id)
    const db = await Notifications.find(row!.id)
    assert.ok(db)
    assert.equal(db!.user_id, userA)
    assert.equal(db!.notify_type, 'leave_result')
    assert.equal(db!.page, 'pages/approval/detail?kind=leave&id=1&team_id=1')
    assert.equal(db!.dispatch_status, 'pending')
    assert.equal(db!.channels, JSON.stringify(['feishu']), 'channels 应以 JSON 字符串落库')
    assert.equal(db!.data_json, JSON.stringify(wechatData))
    assert.equal(db!.read_at, null)
  })

  test('service.createNotification actor：来源人落库 + 归一化（0/负数=系统）+ list 出参补头像', async () => {
    await clearNotifications()
    const svc = await import('../app/services/notification.js')
    const Users = (await import('../app/models/Users.js')).default
    // 给 userB 一个头像 + 展示名（display_name 优先于 nickname——与线上展示口径一致），供 actor 资料补齐断言
    const actorUser = await Users.find(userB)
    await actorUser!.merge({ avatar_url: 'https://cdn.example.com/avatar-b.png', nickname: '催办人B', display_name: '催办人B' }).save()
    // ① 有来源人：催办场景（催办人=userB）
    const withActor = await svc.createNotification({
      userId: userA, teamId, notifyType: 'approval_remind',
      title: '催办', content: '请尽快审批', page: 'pages/approval/detail?kind=leave&id=1&team_id=1',
      actorUserId: userB,
    })
    assert.equal(withActor!.actor_user_id, userB, '来源人应落库')
    // ② 系统通知：不传 actor → null
    const sysRow = await svc.createNotification({
      userId: userA, teamId, notifyType: 'task_remind',
      title: '任务到期', content: '巡逻打卡', page: 'pages/task-detail/index?instance_id=1&team_id=1',
    })
    assert.equal(sysRow!.actor_user_id, null, '未传 actor 应落 null（系统触发）')
    // ③ 归一化：operatorId=0（系统自动账变语义）→ null
    const zeroRow = await svc.createNotification({
      userId: userA, teamId, notifyType: 'task_escalate',
      title: '任务升级', content: '超时升级', page: 'pages/task-detail/index?instance_id=9&team_id=1',
      actorUserId: 0,
    })
    assert.equal(zeroRow!.actor_user_id, null, 'actorUserId=0 应归一化为 null（系统）')
    // ④ list 出参：actor_name/avatar_url 批量补齐，系统行为 null
    const list = await svc.listNotifications(userA, 1, 20, { notifyType: 'approval_remind' })
    const it = list.items.find((x) => Number(x.id) === Number(withActor!.id))
    assert.ok(it, '应能取回 actor 行')
    assert.equal(it.actor_name, '催办人B', 'actor_name 应补齐（nickname 兜底链）')
    assert.equal(it.actor_avatar_url, 'https://cdn.example.com/avatar-b.png', 'actor_avatar_url 应补齐')
    const sysList = await svc.listNotifications(userA, 1, 20, { notifyType: 'task_remind' })
    assert.equal(sysList.items[0]!.actor_name, null, '系统通知 actor_name 应为 null')
    assert.equal(sysList.items[0]!.actor_avatar_url, null, '系统通知 actor_avatar_url 应为 null')
  })

  test('notification.list：只能看自己（跨用户不可见）+ 未读优先 + 分页字段', async () => {
    await clearNotifications()
    // 用 service.createNotification 造数（与 dispatch 组一致的可读落库路径；factory 落库与
    // spec 进程读取存在进程级 DB 上下文不一致问题，实证——见疑点报告）。
    const svc = await import('../app/services/notification.js')
    // A 造 3 条（1 已读 + 2 未读）；B 造 1 条（验证跨用户不可见）
    await svc.createNotification({ userId: userA, teamId, notifyType: 'leave_result', title: '已读1', content: 'c', page: `pages/approval/detail?kind=leave&id=${userA}&team_id=${teamId}` })
    await svc.createNotification({ userId: userA, teamId, notifyType: 'task_remind', title: '未读1', content: 'c', page: `pages/approval/detail?kind=leave&id=${userA}&team_id=${teamId}` })
    const readRow = await svc.createNotification({ userId: userA, teamId, notifyType: 'approval_remind', title: '未读2', content: 'c', page: `pages/approval/detail?kind=leave&id=${userA}&team_id=${teamId}` })
    await readRow!.merge({ read_at: nowISO() }).save()
    await svc.createNotification({ userId: userB, teamId, notifyType: 'leave_result', title: 'B的', content: 'c', page: `pages/approval/detail?kind=leave&id=${userB}&team_id=${teamId}` })

    const r = await callApi(tokenA, 'notification.list', { page: 1, page_size: 20 })
    assert.equal(r.code, 0)
    assert.ok(Array.isArray(r.data.items))
    assert.equal(r.data.items.length, 3, 'A 只能看到自己的 3 条')
    assert.equal(r.data.total, 3)
    assert.equal(r.data.unread, 2, 'A 有 2 条未读')
    assert.ok(r.data.items.some((i: any) => i.read_at === null), '列表应含未读项')
    // 未读优先：前 2 条 read_at 必为 null
    assert.equal(r.data.items[0].read_at, null)
    assert.equal(r.data.items[1].read_at, null)
    assert.ok(r.data.items.every((i: any) => i.page.includes(`id=${userA}`) || !i.page.includes(`id=${userB}`)))
  })

  test('notification.unread_count：计数正确（只算未读）', async () => {
    await clearNotifications()
    const svc = await import('../app/services/notification.js')
    // A/B 各造 2 未读（read_at null）
    for (const u of [userA, userB]) {
      await svc.createNotification({ userId: u, teamId, notifyType: 'task_remind', title: '未读', content: 'c', page: 'pages/task-detail/index?team_id=1' })
      await svc.createNotification({ userId: u, teamId, notifyType: 'task_remind', title: '未读', content: 'c', page: 'pages/task-detail/index?team_id=1' })
    }
    const bCount = await callApi(tokenB, 'notification.unread_count', {})
    assert.equal(bCount.code, 0)
    assert.equal(bCount.data.count, 2, 'B 有 2 条未读')
  })

  test('notification.read：单条已读 + 幂等；read 后 unread 减一', async () => {
    await clearNotifications()
    const svc = await import('../app/services/notification.js')
    // A 造 2 条未读 pending，作为「原 2 未读」的确定性前提
    for (let i = 0; i < 2; i++) {
      await svc.createNotification({ userId: userA, teamId, notifyType: 'task_remind', title: '未读', content: 'c', page: 'pages/task-detail/index?team_id=1' })
    }
    const one = await Notifications.query().where('user_id', userA).whereNull('read_at').where('dispatch_status', 'pending').first()
    assert.ok(one, '应有 pending 未读')
    const r = await callApi(tokenA, 'notification.read', { id: one!.id })
    assert.equal(r.code, 0)
    const after = await Notifications.find(one!.id)
    assert.ok(after!.read_at, '单条读后 read_at 应有值')
    // 形态锁：read_at 经 query builder 直写（不经 Lucid prepare），必须落东八区空格形态。
    // 'Z' 后缀 = 严格模式 1292 的前兆（测试环境 sql_mode 放宽会截断假绿，PITFALLS ）
    assert.doesNotMatch(String(after!.read_at), /Z$/, 'read_at 不得带 Z 后缀')
    assert.match(String(after!.read_at), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/, 'read_at 应为东八区 YYYY-MM-DD HH:mm:ss')
    // 幂等：重复读不报错
    const again = await callApi(tokenA, 'notification.read', { id: one!.id })
    assert.equal(again.code, 0)
    // 未读数 -1
    const u = await callApi(tokenA, 'notification.unread_count', {})
    assert.equal(u.data.count, 1, '原 2 未读 → 读后 1')
  })

  test('notification.read：全部已读（无 id）', async () => {
    await clearNotifications()
    const svc = await import('../app/services/notification.js')
    // B 造 2 条未读，全部已读后清零
    for (let i = 0; i < 2; i++) {
      await svc.createNotification({ userId: userB, teamId, notifyType: 'approval_remind', title: '未读', content: 'c', page: 'pages/approval/detail?team_id=1&kind=leave&id=1' })
    }
    const r = await callApi(tokenB, 'notification.read', {})
    assert.equal(r.code, 0)
    const remain = await Notifications.query().where('user_id', userB).whereNull('read_at').count('* as c')
    assert.equal(Number((remain as any)[0]?.$extras?.c ?? 0), 0, 'B 全部已读后无未读')
    // 形态锁（全部已读同样走 builder 直写 read_at）
    const oneRead = await Notifications.query().where('user_id', userB).whereNotNull('read_at').first()
    assert.ok(oneRead?.read_at)
    assert.doesNotMatch(String(oneRead!.read_at), /Z$/, 'read_at 不得带 Z 后缀')
    assert.match(String(oneRead!.read_at), /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)
  })

  test('notification.conversations：分类聚合 + 未读数 + 最后一条摘要 + 按最后时间倒序', async () => {
    await clearNotifications()
    const svc = await import('../app/services/notification.js')
    // A 造 4 条：leave_result×2（首条已读）+ task_remind×1 + approval_remind×1；
    // 落库顺序 L1 → T1 → L2 → P1（id 递增），各组 last_id：leave_result=3 / approval_remind=4 / task_remind=2，
    // 期望会话按最后一条 id 倒序：approval_remind → leave_result → task_remind
    const l1 = await svc.createNotification({ userId: userA, teamId, notifyType: 'leave_result', title: '请假1', content: '最早的请假', page: 'pages/approval/detail?kind=leave&id=1&team_id=1' })
    await l1!.merge({ read_at: nowISO() }).save()
    const t1 = await svc.createNotification({ userId: userA, teamId, notifyType: 'task_remind', title: '任务', content: '任务到期提醒', page: 'pages/task-detail/index?instance_id=1&team_id=1' })
    const l2Title = '请假2'
    const l2Content = '最新的请假'
    const l2 = await svc.createNotification({ userId: userA, teamId, notifyType: 'leave_result', title: l2Title, content: l2Content, page: 'pages/approval/detail?kind=leave&id=2&team_id=1' })
    const p1 = await svc.createNotification({ userId: userA, teamId, notifyType: 'approval_remind', title: '催办', content: '请尽快审批', page: 'pages/approval/detail?kind=leave&id=3&team_id=1' })
    // B 造 1 条：验证跨用户隔离（A 的会话不含 B 的分类计数）
    //   仍取一个 A 侧没有的分类，越界泄漏时 convs.length 仍会变 4（隔离判据不变）。
    await svc.createNotification({ userId: userB, teamId, notifyType: 'expiry_remind', title: 'B的', content: 'B 的到期提醒', page: 'pages/expiry/index?team_id=1' })

    const r = await callApi(tokenA, 'notification.conversations', {})
    assert.equal(r.code, 0)
    const convs = r.data as any[]
    assert.equal(convs.length, 3, 'A 应聚合出 3 个分类')
    // 排序：按最后一条 id 倒序 → approval_remind(P1=4) → leave_result(L2=3) → task_remind(T1=2)
    assert.deepEqual(convs.map((c) => c.notify_type), ['approval_remind', 'leave_result', 'task_remind'])
    const leave = convs[1]
    assert.equal(leave.total, 2)
    assert.equal(leave.unread, 1, 'leave_result 2 条中 1 条已读')
    assert.equal(leave.last_id, l2!.id)
    assert.equal(leave.last_content, l2Content, '最后一条摘要应为 id 最大者')
    assert.equal(leave.last_title, l2Title)
    assert.ok(leave.last_time, 'last_time 应有值')
    assert.equal(convs[0].last_id, p1!.id)
    assert.equal(convs[0].unread, 1)
    assert.equal(convs[2].last_id, t1!.id)
    assert.equal(convs[2].total, 1)
  })

  test('notification.list：notify_type 过滤 + order=time 纯 id 倒序（未读不重排）', async () => {
    await clearNotifications()
    const svc = await import('../app/services/notification.js')
    // R1(已读 leave) → U1(未读 task) → R2(已读 leave)：order=time 期望严格 id 倒序 [R2, U1, R1]，
    // 未读优先排序则会把 U1 顶到最前——此差异即断言点
    const r1 = await svc.createNotification({ userId: userA, teamId, notifyType: 'leave_result', title: 'R1', content: 'c', page: 'pages/approval/detail?kind=leave&id=1&team_id=1' })
    await r1!.merge({ read_at: nowISO() }).save()
    const u1 = await svc.createNotification({ userId: userA, teamId, notifyType: 'task_remind', title: 'U1', content: 'c', page: 'pages/task-detail/index?instance_id=1&team_id=1' })
    const r2 = await svc.createNotification({ userId: userA, teamId, notifyType: 'leave_result', title: 'R2', content: 'c', page: 'pages/approval/detail?kind=leave&id=2&team_id=1' })
    await r2!.merge({ read_at: nowISO() }).save()

    // notify_type 过滤：只看 leave_result
    const filtered = await callApi(tokenA, 'notification.list', { page: 1, page_size: 20, notify_type: 'leave_result' })
    assert.equal(filtered.code, 0)
    assert.equal(filtered.data.total, 2)
    assert.ok(filtered.data.items.every((i: any) => i.notify_type === 'leave_result'))

    // order=time：严格 id 倒序（未读 U1 不得插队到最前）
    const timed = await callApi(tokenA, 'notification.list', { page: 1, page_size: 20, order: 'time' })
    assert.equal(timed.code, 0)
    const ids = timed.data.items.map((i: any) => Number(i.id))
    assert.deepEqual(ids, [r2!.id, u1!.id, r1!.id].map(Number), 'order=time 应为纯 id 倒序')
    // total/unread 口径不受过滤影响（无 notify_type 时）
    assert.equal(timed.data.unread, 1)
  })

  test('notification.read：notify_type 限定分类内全部已读（其他分类不受影响）', async () => {
    await clearNotifications()
    const svc = await import('../app/services/notification.js')
    // A：task_remind 未读×2 + approval_remind 未读×1；只清 task_remind
    for (let i = 0; i < 2; i++) {
      await svc.createNotification({ userId: userA, teamId, notifyType: 'task_remind', title: '任务未读', content: 'c', page: 'pages/task-detail/index?instance_id=1&team_id=1' })
    }
    await svc.createNotification({ userId: userA, teamId, notifyType: 'approval_remind', title: '催办未读', content: 'c', page: 'pages/approval/detail?kind=leave&id=1&team_id=1' })
    const r = await callApi(tokenA, 'notification.read', { notify_type: 'task_remind' })
    assert.equal(r.code, 0)
    assert.equal(r.data.updated, 2, '只应清掉 task_remind 的 2 条')
    const remain = await Notifications.query().where('user_id', userA).whereNull('read_at').select('notify_type')
    assert.equal(remain.length, 1, 'approval_remind 的 1 条应保持未读')
    assert.equal(String(remain[0]?.notify_type), 'approval_remind')
  })

  test('dispatch：全通道成功 → sent（sent_at 落库）', async () => {
    await clearNotifications()
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({ userId: userA, teamId, notifyType: 'swap_result', title: '换班结果', content: '换班已通过', page: 'pages/swap/index/index?team_id=1', channels: ['feishu'] })
    const res = await dispatchWith(async () => true)
    assert.equal(res.sent, 1)
    const db = await Notifications.find(row!.id)
    assert.equal(db!.dispatch_status, 'sent')
    assert.ok(db!.sent_at)
  })

  test('dispatch：单通道失败重试 3 次 → failed（last_error 脱敏断言）', async () => {
    await clearNotifications()
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({ userId: userA, teamId, notifyType: 'approval_remind', title: '审批催办', content: '请尽快审批', page: 'pages/approval/detail?team_id=1&kind=leave&id=1', channels: ['feishu'] })
    // 模拟连续 3 轮失败（每轮 retry_count+1）
    for (let i = 0; i < 3; i++) {
      await dispatchWith(async () => false)
    }
    const db = await Notifications.find(row!.id)
    assert.equal(db!.dispatch_status, 'failed')
    assert.equal(db!.retry_count, 3)
    assert.ok(!db!.last_error || !db!.last_error.includes('https://'), 'last_error 不得含 URL')
    // 重试超限后不再处理（failed 终态）
    const res = await dispatchWith(async () => true)
    assert.equal(res.sent, 0)
  })

  test('dispatch：channels 空数组 → skipped（仅站内，不重试不失败）', async () => {
    await clearNotifications()
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({ userId: userA, teamId, notifyType: 'leave_result', title: '仅站内', content: '站内通知', page: 'pages/approval/detail?kind=leave&id=9&team_id=1' })
    const res = await dispatchWith(async () => true)
    assert.equal(res.skipped, 1)
    const db = await Notifications.find(row!.id)
    assert.equal(db!.dispatch_status, 'skipped')
    assert.equal(db!.retry_count, 0)
  })

  test('dispatch：limit 分批（只处理前 N 条 pending）', async () => {
    await clearNotifications()
    const svc = await import('../app/services/notification.js')
    for (let i = 0; i < 3; i++) {
      await svc.createNotification({ userId: userA, teamId, notifyType: 'task_remind', title: `分批${i}`, content: '任务提醒', page: 'pages/task-detail/index?instance_id=1&team_id=1', channels: ['feishu'] })
    }
    const res = await dispatchWith(async () => true, 2)
    assert.equal(res.sent, 2)
    const pending = await Notifications.query().where('user_id', userA).where('dispatch_status', 'pending').count('* as c')
    assert.equal(Number((pending as any)[0]?.$extras?.c ?? 0) >= 1, true, '剩余应仍 pending（待下轮）')
  })
})