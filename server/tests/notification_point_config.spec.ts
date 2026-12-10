// tests/notification_point_config.spec.ts — 通知点级配置（启停/外发/抄送）验收
// 方案 docs/方案/-通知中心配置方案.md
// 覆盖：
//   ① notify_point.list 返回全部通知点 + 默认配置（无配置行合成默认）
//   ② notify_point.save 保存后生效（enabled=false → createNotification 不落库）
//   ③ external=false → channels 收敛为空 → dispatch 终态 skipped（零外发）
//   ④ cc_user_ids 抄送 → 主行 + N 副本行（同标题/内容/channels，收件人正确）
//   ⑤ 抄送含原始收件人不重复；非法 notify_type / cc_user_ids 400
//   ⑥ 懒默认兼容：未配置点 channels 原样透传（现行为不变）
//   ⑦ 权限：非 owner 调 notify_point.list/save 403
//   ⑧ 微信限流窗口：save 落库回读 + list 透传 + 懒默认 180（新增列语义基座）
// 方法：HTTP 集成（bootstrap 已启 server）+ 直调 service（createNotification / dispatch 注入 fake sender）
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'
import { TeamFactory } from '../database/factories/team_factory.js'
import { VALUES } from '../app/canon-enums.generated.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const NotificationPointConfigs = (await import('../app/models/NotificationPointConfigs.js')).default
const Notifications = (await import('../app/models/Notifications.js')).default
const Users = (await import('../app/models/Users.js')).default

const nowISO = () => new Date().toISOString()

/** 本文件自喂的通知标题语料（OD-12-C 批 5-Z 从两处手抄位收上来）。**不是产品契约**：
 *  现查 `server/app/**` 对该串零命中＝这个 title 从来不由服务端产出（该串是测试自带语料，
 *  与  退役的换班域无关，保留原文只为守住 C 类「本文件具名常量」的正解），
 *  是下面 `createNotification({ title: MOCK_NOTIFY_TITLE })` 自己塞进去、再断它原样落库回读。
 *  ⇒ 不接单源（`error-copy.ts` 只登记服务端真实文案，把测试语料冒充产品契约＝假降）。 */
const MOCK_NOTIFY_TITLE = '换班结果'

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
  // nickname 固定：抄送副本 orig_to 标注断言需要确定的「原收件人」姓名
  const who = await login(`${codePrefix}-${process.pid}-${Date.now()}`, '抄送测试原收件人')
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

/** 清空配置表 + 清进程内缓存（配置行直接影响 createNotification 裁决） */
async function resetConfigs() {
  await NotificationPointConfigs.query().delete()
  const svc = await import('../app/services/notification.js')
  svc.resetPointConfigCache()
  await Notifications.query().delete()
}

test.group('NotificationPointConfig', (group) => {
  let ownerToken: string
  let ownerId: number
  let staffToken: string
  let userB: number
  let userC: number

  group.setup(async () => {
    const owner = await createOwnerTeam('npc-owner')
    ownerToken = owner.token
    ownerId = owner.userId
    const staff = await login('npc-staff')
    staffToken = staff.token
    const b = await login('npc-cc-b')
    userB = b.userId
    const c = await login('npc-cc-c')
    userC = c.userId
    await resetConfigs()
  })

  group.teardown(async () => {
    await resetConfigs()
  })

  test('notify_point.list：返回全部通知点 + 默认配置（懒默认合成）', async () => {
    const r = await api(ownerToken, 'notify_point.list', {})
    assert.equal(r.code, 0, `list 应成功: ${JSON.stringify(r)}`)
    assert.ok(Array.isArray(r.data), 'data 应为数组')
    // 通知点全集＝canon `notification_type` 值域（单源直读，禁手抄副本——G-2 内联枚举闸执法）。
    const canonTypes = VALUES.notification_type ?? []
    assert.ok(canonTypes.length > 0, 'canon notification_type 值域为空——判据失去对照物')
    const keys = r.data.map((x: any) => x.notify_type)
    for (const k of canonTypes) {
      assert.ok(keys.includes(k), `应包含通知点 ${k}`)
    }
    assert.equal(keys.length, canonTypes.length, `通知点全集应恰为 canon 的 ${canonTypes.length} 枚，实际 ${keys.length}`)
    // 无配置行 → 合成默认（启用 + 外发 + 无抄送）
    for (const item of r.data) {
      assert.equal(item.enabled, true, `${item.notify_type} 默认启用`)
      assert.equal(item.external, true, `${item.notify_type} 默认外发`)
      assert.deepEqual(item.cc_user_ids, [], `${item.notify_type} 默认无抄送`)
      assert.ok(item.label && item.label.length > 0, `${item.notify_type} 应有中文标签`)
    }
  })

  test('权限：非 owner 调 notify_point.list / save → 403', async () => {
    const list = await api(staffToken, 'notify_point.list', {})
    assert.equal(list.code, 403, `staff list 应 403: ${JSON.stringify(list)}`)
    const save = await api(staffToken, 'notify_point.save', { notify_type: 'approval_pending', enabled: false, external: true, cc_user_ids: [], wechat_rate_limit_seconds: 180 })
    assert.equal(save.code, 403, `staff save 应 403: ${JSON.stringify(save)}`)
  })

  test('禁用点：enabled=false → createNotification 不落库（返回 null，零行）', async () => {
    await resetConfigs()
    const save = await api(ownerToken, 'notify_point.save', { notify_type: 'approval_remind', enabled: false, external: true, cc_user_ids: [], wechat_rate_limit_seconds: 180 })
    assert.equal(save.code, 0, `save 应成功: ${JSON.stringify(save)}`)
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({
      userId: ownerId,
      teamId: 1,
      notifyType: 'approval_remind',
      title: '禁用测试',
      content: '不应落库',
      page: 'pages/approval/index?team_id=1',
      channels: ['feishu'],
    })
    assert.equal(row, null, '禁用点 createNotification 应返回 null')
    const count = await Notifications.query().count('* as c')
    assert.equal(Number((count as any)[0]?.$extras?.c ?? 0), 0, '禁用点不应有任何通知行')
  })

  test('仅站内点：external=false → channels 收敛为空 → dispatch 终态 skipped（零外发）', async () => {
    await resetConfigs()
    const save = await api(ownerToken, 'notify_point.save', { notify_type: 'task_pending_verify', enabled: true, external: false, cc_user_ids: [], wechat_rate_limit_seconds: 180 })
    assert.equal(save.code, 0)
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({
      userId: ownerId,
      teamId: 1,
      notifyType: 'task_pending_verify',
      title: '仅站内',
      content: '不飞书',
      page: 'pages/task/index/index?team_id=1',
      channels: ['feishu'],
    })
    assert.ok(row, '启用点应落库')
    const db = await Notifications.find(row!.id)
    assert.equal(db!.channels, JSON.stringify([]), 'external=false → channels 应为空数组')
    // dispatch 消费：空通道 → skipped，fake sender 不应被调用（零外发）
    let senderCalls = 0
    const res = await svc.dispatchPendingNotifications(50, async () => { senderCalls += 1; return true })
    assert.equal(res.skipped, 1)
    assert.equal(senderCalls, 0, '仅站内点不应触发任何外发')
    const after = await Notifications.find(row!.id)
    assert.equal(after!.dispatch_status, 'skipped')
  })

  test('抄送人：cc 2 人 → 主行 + 2 副本（副本带原收件人标注，收件人正确）', async () => {
    await resetConfigs()
    const save = await api(ownerToken, 'notify_point.save', { notify_type: 'comment_added', enabled: true, external: true, cc_user_ids: [userB, userC], wechat_rate_limit_seconds: 180 })
    assert.equal(save.code, 0, `save 应成功: ${JSON.stringify(save)}`)
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({
      userId: ownerId,
      teamId: 1,
      notifyType: 'comment_added',
      title: MOCK_NOTIFY_TITLE,
      content: '抄送副本',
      page: 'pages/task/index/index?team_id=1',
      channels: ['feishu'],
    })
    assert.ok(row)
    const rows = await Notifications.query().where('notify_type', 'comment_added').orderBy('id', 'asc')
    assert.equal(rows.length, 3, `应落 1 主行 + 2 副本，实际 ${rows.length}`)
    // 收件人集合 = { 原始收件人, ccB, ccC }
    const userIds = rows.map((x) => x.user_id).sort((a, b) => a - b)
    const expected = [ownerId, userB, userC].sort((a, b) => a - b)
    assert.deepEqual(userIds, expected, '收件人应含原始收件人 + 两名抄送人')
    // 副本与主行同标题/页码/channels（外发口径一致）；但内容与卡片须标注「原收件人」
    //（老板需求：抄送不能原样，要让抄送人知道原通知发给谁）
    const first = rows[0]
    for (const x of rows) {
      assert.equal(x.title, MOCK_NOTIFY_TITLE)
      assert.equal(x.page, 'pages/task/index/index?team_id=1')
      assert.equal(x.channels, first!.channels, '副本与主行外发通道一致')
      if (x.user_id === ownerId) {
        // 主行：原样，不带标注
        assert.equal(x.content, '抄送副本', '主行 content 应原样（不带标注）')
        assert.ok(!x.data_json || !x.data_json.includes('orig_to'), '主行 data_json 不应含 orig_to')
      } else {
        // 抄送副本：content 后缀 + data_json.orig_to = 原收件人姓名
        assert.equal(x.content, '抄送副本（原收件人：抄送测试原收件人）', `副本 content 应带原收件人标注: ${x.content}`)
        const data = JSON.parse(x.data_json || '{}')
        assert.equal(data.orig_to?.value, '抄送测试原收件人', '副本 data_json.orig_to 应为原收件人姓名')
      }
    }
  })

  test('抄送人去重：cc 含原始收件人 → 不重复落库', async () => {
    await resetConfigs()
    const save = await api(ownerToken, 'notify_point.save', { notify_type: 'task_remind', enabled: true, external: true, cc_user_ids: [ownerId, userB], wechat_rate_limit_seconds: 180 })
    assert.equal(save.code, 0)
    const svc = await import('../app/services/notification.js')
    await svc.createNotification({
      userId: ownerId,
      teamId: 1,
      notifyType: 'task_remind',
      title: '去重',
      content: 'cc 含自己',
      page: 'pages/task-detail/index?instance_id=1&team_id=1',
      channels: ['feishu'],
    })
    const rows = await Notifications.query().where('notify_type', 'task_remind')
    assert.equal(rows.length, 2, `cc 含原始收件人时应只有 2 行（本人 + ccB），实际 ${rows.length}`)
    const userIds = rows.map((x) => x.user_id).sort((a, b) => a - b)
    assert.deepEqual(userIds, [ownerId, userB].sort((a, b) => a - b))
  })

  test('抄送副本「原收件人」取 display_name：微信昵称仍为占位「微信用户」时不失真', async () => {
    // 生产实锤：老板在后台把 user 31 的 display_name 改成「骆洲」，微信侧 nickname
    // 仍是默认占位「微信用户」，飞书卡片与站内通知中心照旧写「原收件人：微信用户」——
    // 拼名代码只读 nickname。姓名口径单源 = services/util.ts actorNameOf（display_name 优先）。
    await resetConfigs()
    const ph = await login('npc-placeholder-name', '微信用户')
    const pu = await Users.find(ph.userId)
    assert.ok(pu, '占位账号应建出')
    pu!.display_name = '骆洲'
    await pu!.save()

    const save = await api(ownerToken, 'notify_point.save', {
      notify_type: 'approval_remind', enabled: true, external: true, cc_user_ids: [ownerId], wechat_rate_limit_seconds: 180,
    })
    assert.equal(save.code, 0, `save 应成功: ${JSON.stringify(save)}`)
    const svc = await import('../app/services/notification.js')
    await svc.createNotification({
      userId: ph.userId,
      teamId: 1,
      notifyType: 'approval_remind',
      title: '到期提醒',
      content: '副本姓名',
      page: 'pages/expiring/index?team_id=1',
      channels: ['feishu'],
    })
    const copy = await Notifications.query().where('notify_type', 'approval_remind').where('user_id', ownerId).first()
    assert.ok(copy, '抄送副本应落库')
    assert.equal(copy!.content, '副本姓名（原收件人：骆洲）', `副本应取 display_name，实际：${copy!.content}`)
    const data = JSON.parse(copy!.data_json || '{}')
    assert.equal(data.orig_to?.value, '骆洲', '飞书卡片 orig_to 应取 display_name')
  })

  test('校验：非法 notify_type / cc_user_ids 非数组 → 400', async () => {
    await resetConfigs()
    const badType = await api(ownerToken, 'notify_point.save', { notify_type: 'ghost_type', enabled: true, external: true, cc_user_ids: [] })
    assert.equal(badType.code, 400, `非法 notify_type 应 400: ${JSON.stringify(badType)}`)
    const badCc = await api(ownerToken, 'notify_point.save', { notify_type: 'approval_pending', enabled: true, external: true, cc_user_ids: 'not-array' })
    assert.equal(badCc.code, 400, `cc_user_ids 非数组应 400: ${JSON.stringify(badCc)}`)
  })

  test('懒默认兼容：未配置点 createNotification 行为不变（channels 原样透传）', async () => {
    await resetConfigs()
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({
      userId: ownerId,
      teamId: 1,
      notifyType: 'task_escalate',
      title: '未配置',
      content: '原样',
      page: 'pages/task-detail/index?instance_id=1&team_id=1',
      channels: ['feishu'],
    })
    assert.ok(row)
    const db = await Notifications.find(row!.id)
    assert.equal(db!.channels, JSON.stringify(['feishu']), '未配置点 channels 应原样透传')
    assert.equal(db!.dispatch_status, 'pending')
  })

  test('微信限流窗口：save 落库回读 + list 透传 + 懒默认 180', async () => {
    await resetConfigs()
    const save = await api(ownerToken, 'notify_point.save', {
      notify_type: 'approval_pending', enabled: true, external: true, cc_user_ids: [], wechat_rate_limit_seconds: 300,
    })
    assert.equal(save.code, 0, `save 应成功: ${JSON.stringify(save)}`)
    const row = await NotificationPointConfigs.query().where('notify_type', 'approval_pending').first()
    assert.ok(row, '应落配置行')
    assert.equal(Number(row!.wechat_rate_limit_seconds), 300, 'save 的限流窗口应落库')

    const list = await api(ownerToken, 'notify_point.list', {})
    assert.equal(list.code, 0)
    const configured = list.data.find((x: any) => x.notify_type === 'approval_pending')
    assert.equal(configured.wechat_rate_limit_seconds, 300, 'list 应透传已配置值')
    const lazy = list.data.find((x: any) => x.notify_type === 'task_pending_verify')
    assert.equal(lazy.wechat_rate_limit_seconds, 180, '未配置点懒默认 180（3 分钟，老板裁定）')
  })
})
