// tests/wx_subscription_truth.spec.ts — 微信用工关系「订阅真值收归服务端」验收
// 方案 docs/方案/-微信用工关系订阅真值收归服务端方案.md
// 缺陷 docs/system/待办.md P1「订阅完成后授权条不自动隐藏 / 再点报订阅失败」
// ============ 本例钉死的口径 ============
// ① 真值来源只有两个，且各只写自己擅长的方向：
//      · 服务端真发的 errcode（线上差分实验坐实「发送侧逐条校验订阅」：未订 50001、已订 0）
//        → 可写已订，也可写未订（**唯一能证伪**的来源）
//      · 客户端订阅成功回调上报本次发起集合 → 只写已订，永不写未订
// ② 不写伪证：发送 failed（43104/-1/网络异常）与「连模板 ID 都没定」的早退分支，订阅态未知 → 零落库
// ③ 读侧单源 = wechatAuthInfo(userId).pending_tpl_ids；小程序授权条显隐与发起集合都问它，不再问本机 storage
// ④ 不可发的终态原因必须留痕（notifications.last_error）——旧实现丢弃 reason，「用户未订阅」与「从没配通道」同形
// 方法：直调 service + mock globalThis.fetch（服务层在同一进程内，monkey-patch 有效；
//       与红线 spec「kb 走 spawn 进程故必须真 HTTP 桩」是两回事，勿混）
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'
import { TeamFactory } from '../database/factories/team_factory.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const Users = (await import('../app/models/Users.js')).default
const NotificationPointConfigs = (await import('../app/models/NotificationPointConfigs.js')).default
const Notifications = (await import('../app/models/Notifications.js')).default
const WxSubs = (await import('../app/models/WxEmployeeSubscriptions.js')).default

/** 老板逐条提供的三条模板 ID（canon.d/config.yaml 默认值；反查 template_key 的输入）。
 *  现登记面只剩审批进度／待办提醒／单据关注三条。 */
const APPROVAL_TPL_ID = '6V60XXUFcQbrDwp30P3KZh8VW_fhIKqEJy-MM4OU0SuqOvdIngZvWAfUm9U5mWKb'
const TASK_EXPIRY_TPL_ID = 'j6OXnWAFzWp8XNP-tF81udswaJ4WwA-H6QfJS3FlVHY'
const DOC_FOLLOW_TPL_ID = '0PBIva_zoYJRIbF-BMyEr-wkDyPRxeaNgc_SB90o3FyqOvdIngZvWAfUm9U5mWKb'
const ALL_TPL_IDS = [APPROVAL_TPL_ID, TASK_EXPIRY_TPL_ID, DOC_FOLLOW_TPL_ID]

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

async function api(token: string | null, action: string, data: Record<string, any> = {}): Promise<any> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST', headers, body: JSON.stringify({ action, data }),
  })
  return res.json()
}

async function createOwnerTeam(codePrefix: string) {
  const who = await login(`${codePrefix}-${process.pid}-${Date.now()}`, `${codePrefix}店主`)
  const team = await TeamFactory.merge({
    name: `${codePrefix}测试店`, address: '测试路1号', status: 'active', sort_order: 0, created_by: who.userId, version: 1,
    created_at: nowISO(), updated_at: nowISO(),
  }).create()
  const seat = await seedMember({
    teamId: team.id, userId: who.userId, role: 'owner', status: 'active', joinedAt: nowISO(),
  })
  // `wx_employee_subscriptions.user_id` 是人员列（canon belongsTo members）⇒ 取值域＝members.id。
  // 上报端点写的是 `ctx.auth_user.id`（经身份域归一后即席位主键），故断言与造数一律用 seatId；
  // `userId`（users.id）只在建店与 seedMember 换算时用。
  return { token: who.token, teamId: team.id, userId: who.userId, seatId: Number(seat.id) }
}

/** 清掉所有会影响裁决的历史态：真值行 + 通知点配置 + 通知行 + 进程内配置缓存 */
async function resetAll() {
  await WxSubs.query().delete()
  await NotificationPointConfigs.query().delete()
  await Notifications.query().delete()
  const svc = await import('../app/services/notification.js')
  svc.resetPointConfigCache()
  const cfg = await import('../app/services/ConfigService.js')
  cfg.clearConfigCache()
}

/** Japa 的 group.setup 每组只跑一次；本例多条用例都以「表从空开始」为判据，故逐例自建前置。 */
const clearTruth = async () => { await WxSubs.query().delete() }

// ─ fetch mock（token + 用工关系发送） ──────────
interface FetchCall { url: string; body: any }
let calls: FetchCall[] = []
let sendQueue: Array<Record<string, any> | Error> = []

function installFetchMock(): () => void {
  const orig = globalThis.fetch
  calls = []
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input)
    let body: any
    if (init?.body) { try { body = JSON.parse(init.body) } catch { body = init.body } }
    calls.push({ url, body })
    if (url.includes('/cgi-bin/token')) {
      return new Response(JSON.stringify({ access_token: 'TEST_TOKEN', expires_in: 7200 }), { status: 200 })
    }
    if (url.includes('/employeerelationmsg/send')) {
      const next = sendQueue.shift() ?? { errcode: 0, errmsg: 'ok' }
      if (next instanceof Error) throw next
      return new Response(JSON.stringify(next), { status: 200 })
    }
    return new Response(JSON.stringify({ code: 1, msg: 'unexpected url' }), { status: 200 })
  }) as any
  return () => { globalThis.fetch = orig }
}

/** 微信凭证（进程内；HTTP 侧走独立进程读不到，故只用于直调用例） */
async function setWxCredentials() {
  process.env.WECHAT_APPID = 'wx_test_appid'
  process.env.WECHAT_SECRET = 'wx_test_secret'
  const cfg = await import('../app/services/ConfigService.js')
  cfg.clearConfigCache()
  const notify = await import('../app/services/notify.js')
  notify.resetNotifyCaches()
}

async function clearWxCredentials() {
  delete process.env.WECHAT_APPID
  delete process.env.WECHAT_SECRET
  const cfg = await import('../app/services/ConfigService.js')
  cfg.clearConfigCache()
  const notify = await import('../app/services/notify.js')
  notify.resetNotifyCaches()
}

const wechat = await import('../app/services/wechat.js')
const truth = await import('../app/services/wxSubscription.js')

/** 读某用户某模板的真值行 */
async function rowOf(userId: number, templateKey: string) {
  return WxSubs.query().where('user_id', userId).where('template_key', templateKey).first()
}

// ═══════════════════════════════════════════════════════
// ① 真值表读写单源
// ═══════════════════════════════════════════════════════

test.group('WxSubscriptionTruth · 表读写', (group) => {
  let userId: number

  group.setup(async () => {
    const owner = await createOwnerTeam('wxst')
    userId = owner.seatId
    await resetAll()
  })
  group.teardown(async () => { await resetAll() })

  test('空表 = 全员未订：pending 为全量已登记模板 ID（新模板接入即自动落回待订阅）', async () => {
    await clearTruth()
    const pending = await truth.pendingTemplateIds(userId)
    assert.deepEqual(pending, ALL_TPL_IDS, '无真值行 → 全部已登记模板都在未订集合（顺序按 canon 登记）')
  })

  test('上报只写肯定：template_id 反查 canon 键落库，未知 ID 忽略且不抛', async () => {
    await clearTruth()
    const keys = await truth.markSubscribedByTplIds(userId, [TASK_EXPIRY_TPL_ID, 'TPL_NOT_REGISTERED'], 'subscribe_report')
    assert.deepEqual(keys, ['task_expiry'], '未知模板 ID 不得凭空造行')
    const row = await rowOf(userId, 'task_expiry')
    assert.ok(row, 'task_expiry 真值行应落库')
    assert.equal(row!.subscribed, true, '上报语义＝本次发起集合转已订')
    assert.equal(row!.source, 'subscribe_report')
    assert.equal(await WxSubs.query().where('user_id', userId).where('template_key', 'approval_progress').count('* as c').then((r: any) => Number(r[0]?.$extras?.c ?? 0)), 0, '未上报的模板不该被顺手记为已订')
  })

  test('真发的否定优先：先上报已订，下次真发 50001 → 翻回未订（自愈闭环的发动机）', async () => {
    await clearTruth()
    await truth.markSubscribedByTplIds(userId, [APPROVAL_TPL_ID], 'subscribe_report')
    await truth.recordSendTruth({ userId, templateKey: 'approval_progress', errcode: 50001, reason: 'errcode=50001 user unauthorized' })
    const row = await rowOf(userId, 'approval_progress')
    assert.equal(row!.subscribed, false, '真发判未订必须覆盖上报判已订')
    assert.equal(Number(row!.last_errcode), 50001)
    assert.equal(row!.source, 'send')
    assert.match(String(row!.last_reason), /50001/, '原因须留痕（旧实现丢弃 reason = 坏一天零告警）')

    // 反向：用户在微信里补订阅后再次上报 → 重新记已订
    await truth.markSubscribedByTplIds(userId, [APPROVAL_TPL_ID], 'subscribe_report')
    assert.equal((await rowOf(userId, 'approval_progress'))!.subscribed, true)
  })

  test('不写伪证：真发 failed / 早退分支的订阅态未知 → 零落库', async () => {
    await clearTruth()
    await truth.recordSendTruth({ userId, templateKey: 'doc_follow', errcode: 43104, reason: 'app 无权限' })
    await truth.recordSendTruth({ userId, templateKey: 'doc_follow', errcode: -1, reason: 'system busy' })
    assert.equal(await rowOf(userId, 'doc_follow'), null, '可重试失败的 errcode 与订阅态无关，不得落真值')
  })

  test('errcode=0 与 40256 都是确定终态：前者记已订、后者记未订（未绑定＝订阅整体作废）', async () => {
    await clearTruth()
    await truth.recordSendTruth({ userId, templateKey: 'task_expiry', errcode: 0, reason: '' })
    assert.equal((await rowOf(userId, 'task_expiry'))!.subscribed, true)
    await truth.recordSendTruth({ userId, templateKey: 'task_expiry', errcode: 40256, reason: 'errcode=40256' })
    assert.equal((await rowOf(userId, 'task_expiry'))!.subscribed, false, '未绑定后该模板必然收不到，须记未订')
  })

  test('无 userId（进程内直调、无收件人上下文）→ 不写真值、不抛', async () => {
    await clearTruth()
    await truth.recordSendTruth({ userId: null, templateKey: 'task_expiry', errcode: 0, reason: '' })
    await truth.recordSendTruth({ userId: undefined, templateKey: 'task_expiry', errcode: 50001, reason: 'x' })
    assert.equal(await WxSubs.query().where('user_id', userId).count('* as c').then((r: any) => Number(r[0]?.$extras?.c ?? 0)), 0, '写不了归属人的真值 = 伪证，必须不落库')
  })

  test('pending 随真值行收敛：全订 → 空集（授权条据此隐藏）', async () => {
    await clearTruth()
    await truth.markSubscribedByTplIds(userId, ALL_TPL_IDS, 'subscribe_report')
    assert.deepEqual(await truth.pendingTemplateIds(userId), [], '全订 → 未订集合空')
    // 逐条真发证伪其中一条 → 该条重新出现在未订集合（换机/清缓存不影响，真值在账号上）
    await truth.recordSendTruth({ userId, templateKey: 'doc_follow', errcode: 50001, reason: 'errcode=50001' })
    assert.deepEqual(await truth.pendingTemplateIds(userId), [DOC_FOLLOW_TPL_ID])
  })
})

// ═══════════════════════════════════════════════════════
// ② 发送侧接线：真发结果自动落真值 + 读侧契约
// ═══════════════════════════════════════════════════════

test.group('WxSubscriptionTruth · 发送侧与读侧契约', (group) => {
  /** members.id：真值表 user_id 的取值域 */
  let userId: number
  /** users.id：只用于改用户行的微信凭据 */
  let userRowId: number
  let restore: () => void

  group.setup(async () => {
    const owner = await createOwnerTeam('wxsr')
    userId = owner.seatId
    userRowId = owner.userId
    await setWxCredentials()
    await Users.query().where('id', userRowId).update({ openid: `o_truth_${userId}` })
    await resetAll()
    // 桩必须在 setup 内所有可失败步骤之后安装：setup 抛错时 Japa 不跑 teardown，
    // 先装桩会把 globalThis.fetch 泄漏给后续所有组（一次真红放大成片假红，报错只见 login 失败）。
    restore = installFetchMock()
  })
  group.teardown(async () => {
    restore?.()
    await clearWxCredentials()
    await resetAll()
  })

  test('sendEmployeeRelationMsg(errcode=0) → 真值记已订，且 wechatAuthInfo 的 pending 少一条', async () => {
    await clearTruth()
    sendQueue = [{ errcode: 0, errmsg: 'ok' }]
    const r = await wechat.sendEmployeeRelationMsg({
      //   本例只验「真发成功落真值 + pending 收敛」，与具体通知点无关。
      notifyType: 'task_remind', userId, openid: `o_truth_${userId}`,
      page: 'pages/task-detail/index?instance_id=1&team_id=1', data: { thing1: { value: '冷柜温度检查' }, thing2: { value: '待完成' } },
    })
    assert.equal(r.outcome, 'sent')
    const row = await rowOf(userId, 'task_expiry')
    assert.ok(row, '真发成功必须落真值')
    assert.equal(row!.subscribed, true)
    assert.equal(row!.source, 'send')

    const info = await wechat.wechatAuthInfo(userId)
    assert.deepEqual(info.tpl_ids, ALL_TPL_IDS, 'tpl_ids 仍为已登记全量（未绑定态的发起入参）')
    assert.deepEqual(info.pending_tpl_ids, [APPROVAL_TPL_ID, DOC_FOLLOW_TPL_ID], 'pending 只来自服务端真值（已订的 task_expiry 不在其中）')
  })

  test('sendEmployeeRelationMsg(50001) → 真值记未订且 skipped 带原因', async () => {
    await clearTruth()
    sendQueue = [{ errcode: 50001, errmsg: 'user unauthorized' }]
    const r = await wechat.sendEmployeeRelationMsg({
      notifyType: 'entity_progress', userId, openid: `o_truth_${userId}`,
      page: 'pages/task/index/index?team_id=1', data: { thing1: { value: '单据样本' } },
    })
    assert.equal(r.outcome, 'skipped')
    assert.match(String(r.reason), /50001/, '终态原因须回传（供 last_error 落库）')
    const row = await rowOf(userId, 'doc_follow')
    assert.equal(row!.subscribed, false)
    // 其余几条补订阅上报后仍只剩被证伪的这条：上报只写肯定，不得把 50001 那条顺手洗成已订
    await truth.markSubscribedByTplIds(userId, [APPROVAL_TPL_ID, TASK_EXPIRY_TPL_ID], 'subscribe_report')
    assert.deepEqual(await truth.pendingTemplateIds(userId), [DOC_FOLLOW_TPL_ID], '证伪后该条须回到未订集合 → 授权条重现')
  })

  test('不传 userId 的历史调用面：零落库、行为不变（本批不做全量改签名）', async () => {
    await clearTruth()
    sendQueue = [{ errcode: 0, errmsg: 'ok' }]
    const r = await wechat.sendEmployeeRelationMsg({
      notifyType: 'task_remind', openid: 'o_no_user_ctx',
      page: 'pages/task-detail/index?instance_id=7&team_id=1', data: { thing1: { value: '冷柜温度检查' } },
    })
    assert.equal(r.outcome, 'sent', '订阅真值是旁路记录，不得改变发送语义')
    assert.equal(await WxSubs.query().count('* as c').then((x: any) => Number(x[0]?.$extras?.c ?? 0)), 0, '无归属人可记 → 不落伪证')
  })

  test('wechatAuthInfo 无 userId（未登录兜底）→ pending 退化为全量，宁多提示不静默漏订', async () => {
    await clearTruth()
    const info = await wechat.wechatAuthInfo()
    assert.deepEqual(info.pending_tpl_ids, ALL_TPL_IDS)
  })
})

// ═══════════════════════════════════════════════════════
// ③ 不可发原因落 notifications.last_error（终结「坏一天零告警」）
// ═══════════════════════════════════════════════════════

test.group('WxSubscriptionTruth · 不可发原因留痕', (group) => {
  /** members.id：`notifications.user_id` / `wx_employee_subscriptions.user_id` 的取值域 */
  let userId: number
  /** users.id：只用于改用户行的微信凭据 */
  let userRowId: number
  let restore: () => void

  group.setup(async () => {
    const owner = await createOwnerTeam('wxle')
    userId = owner.seatId
    userRowId = owner.userId
    await setWxCredentials()
    await Users.query().where('id', userRowId).update({ openid: `o_lasterr_${userId}` })
    await resetAll()
    // 同 ②：桩最后装，避免 setup 抛错时泄漏 fetch 桩给后续组
    restore = installFetchMock()
  })
  group.teardown(async () => {
    restore?.()
    await clearWxCredentials()
    await resetAll()
  })

  test('未订阅导致不可发 → dispatch_status=skipped 且 last_error 记原因（旧实现丢弃 reason）', async () => {
    await clearTruth()
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({
      userId, teamId: 1, notifyType: 'task_escalate',
      title: '任务升级', content: '微信未订阅', page: 'pages/task-detail/index?instance_id=1&team_id=1',
      channels: ['wechat'],
    })
    assert.ok(row)
    sendQueue = [{ errcode: 50001, errmsg: 'user unauthorized' }]
    calls = []
    const res = await svc.dispatchPendingNotifications(50)
    assert.equal(res.skipped, 1, '未订阅属不可发，不计失败不重试')
    const after = await Notifications.find(row!.id)
    assert.equal(after!.dispatch_status, 'skipped')
    assert.match(String(after!.last_error), /50001/, 'last_error 必须留痕，否则「坏一天」零告警')
    assert.equal((await rowOf(userId, 'task_expiry'))!.subscribed, false, '同一次真发的真值与留痕必须同时落地')
  })

  test('无 openid → 原因同样落库（早退分支不写伪证，但必须留痕）', async () => {
    await clearTruth()
    // 收件人的微信身份长在**成员行**上（canon：notifications.user_id belongsTo members），
    // 发送腿读的就是它；users 行只是历史载荷兜底。要把「无 openid」造出来，得清成员行。
    await Members.query().where('id', userId).update({ openid: null })
    await Users.query().where('id', userRowId).update({ openid: null })
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({
      userId, teamId: 1, notifyType: 'task_remind',
      title: '任务提醒', content: '脏数据', page: 'pages/task-detail/index?instance_id=1&team_id=1',
      channels: ['wechat'],
    })
    sendQueue = []
    calls = []
    await svc.dispatchPendingNotifications(50)
    const after = await Notifications.find(row!.id)
    assert.match(String(after!.last_error), /openid/, '无 openid 属脏数据，原因须可见')
    assert.equal(calls.filter((c) => c.url.includes('/employeerelationmsg/send')).length, 0, '零外发')
    assert.equal(await WxSubs.query().where('user_id', userId).count('* as c').then((x: any) => Number(x[0]?.$extras?.c ?? 0)), 0, '连模板 ID 都没定 → 不落真值')
  })
})

// ═══════════════════════════════════════════════════════
// ④ 上报端点（HTTP 独立进程 → 与真值表同库，跨进程可见）
// ═══════════════════════════════════════════════════════

test.group('WxSubscriptionTruth · 订阅上报端点', (group) => {
  let token: string
  let userId: number

  group.setup(async () => {
    const owner = await createOwnerTeam('wxrp')
    token = owner.token
    userId = owner.seatId
    await resetAll()
  })
  group.teardown(async () => { await resetAll() })

  test('未登录 → 拒绝（个人态写入面不得匿名）', async () => {
    await clearTruth()
    const r = await api(null, 'notification.wechat_subscription.report', { template_ids: [TASK_EXPIRY_TPL_ID] })
    assert.notEqual(r.code, 0, `匿名上报必须被拒: ${JSON.stringify(r)}`)
    assert.equal(await WxSubs.query().where('template_key', 'task_expiry').count('* as c').then((x: any) => Number(x[0]?.$extras?.c ?? 0)), 0)
  })

  test('已登录：上报本次发起集合 → 落真值，随后 wechat_auth 的 pending 收敛', async () => {
    await clearTruth()
    const r = await api(token, 'notification.wechat_subscription.report', {
      template_ids: [APPROVAL_TPL_ID, TASK_EXPIRY_TPL_ID, 'TPL_UNKNOWN_X'],
    })
    assert.equal(r.code, 0, `上报应成功: ${JSON.stringify(r)}`)
    assert.ok(Array.isArray(r.data?.recorded), '应回写命中的模板键（前端据此判定上报生效）')
    assert.deepEqual(r.data.recorded.sort(), ['approval_progress', 'task_expiry'].sort())

    const auth = await api(token, 'notification.wechat_auth', {})
    assert.equal(auth.code, 0)
    assert.ok(Array.isArray(auth.data.pending_tpl_ids), 'wechat_auth 必须回未订集合（前端判据唯一来源）')
    assert.deepEqual(auth.data.pending_tpl_ids, [DOC_FOLLOW_TPL_ID], '已上报的两条不再提示')
  })

  test('空集合 / 非数组入参 → 400 族拒绝且不脏写', async () => {
    await clearTruth()
    const bad1 = await api(token, 'notification.wechat_subscription.report', { template_ids: 'not-an-array' })
    assert.notEqual(bad1.code, 0)
    const bad2 = await api(token, 'notification.wechat_subscription.report', {})
    assert.notEqual(bad2.code, 0)
    assert.equal(await WxSubs.query().where('user_id', userId).count('* as c').then((x: any) => Number(x[0]?.$extras?.c ?? 0)), 0)
  })

  test('只能写自己的真值：上报不影响他人行（个人态端点不得越权）', async () => {
    await clearTruth()
    const other = await login(`wxrp-other-${Date.now()}`, '他人')
    await truth.markSubscribedByTplIds(other.userId, [TASK_EXPIRY_TPL_ID], 'subscribe_report')
    const r = await api(token, 'notification.wechat_subscription.report', { template_ids: [TASK_EXPIRY_TPL_ID] })
    assert.equal(r.code, 0)
    const mine = await rowOf(userId, 'task_expiry')
    const theirs = await rowOf(other.userId, 'task_expiry')
    assert.equal(mine!.subscribed, true, '本人上报应记本人')
    assert.equal(theirs!.subscribed, true, '他人行不受他人上报影响（也无从撤销）')
  })

  // ── fail 证据上报（方案 §10，Q3 兑现后的自愈补丁）──
  test('fail 证据命中「已订阅」签名 → 整集合转已订，last_reason 带 fail: 前缀留痕', async () => {
    await clearTruth()
    const r = await api(token, 'notification.wechat_subscription.report', {
      template_ids: [APPROVAL_TPL_ID, TASK_EXPIRY_TPL_ID],
      fail_errmsg: 'requestSubscribeEmployeeMessage:fail 消息模板已订阅，请勿重复订阅',
    })
    assert.equal(r.code, 0, `签名命中应正常返回: ${JSON.stringify(r)}`)
    assert.deepEqual(r.data.recorded.sort(), ['approval_progress', 'task_expiry'].sort(),
      '命中签名的 fail 上报应与 success 同样转正整集合（Q3 死循环的自愈点）')
    const row = await rowOf(userId, 'approval_progress')
    assert.equal(row!.subscribed, true)
    assert.equal(row!.source, 'subscribe_report', 'fail 证据仍是客户端肯定方向，source 枚举不加新值')
    assert.ok(String(row!.last_reason).startsWith('fail:'), '必须与普通 success 上报可区分（last_reason 前缀）')
    const auth = await api(token, 'notification.wechat_auth', {})
    assert.deepEqual(auth.data.pending_tpl_ids, [DOC_FOLLOW_TPL_ID], '命中的两条离开未订集合')
  })

  test('fail 证据未命中签名 → 零落库 recorded 空（文案不能确认订阅就什么都不记）', async () => {
    await clearTruth()
    const r = await api(token, 'notification.wechat_subscription.report', {
      template_ids: [APPROVAL_TPL_ID],
      fail_errmsg: 'requestSubscribeEmployeeMessage:fail 网络异常 -1',
    })
    assert.equal(r.code, 0)
    assert.deepEqual(r.data.recorded, [], '未命中签名不得写任何真值')
    assert.equal(await WxSubs.query().where('user_id', userId).count('* as c').then((x: any) => Number(x[0]?.$extras?.c ?? 0)), 0)
  })

  test('线上实采文案「no template message can be shown」→ 命中转已订（2026-09-24 PM2 日志一级证据）', async () => {
    await clearTruth()
    const r = await api(token, 'notification.wechat_subscription.report', {
      template_ids: [APPROVAL_TPL_ID],
      fail_errmsg: 'requestSubscribeEmployeeMessage:fail no template message can be shown',
    })
    assert.equal(r.code, 0)
    assert.deepEqual(r.data.recorded, ['approval_progress'],
      '该文案语义＝传入集合无可展示订阅项＝全已订，必须命中（老板真机复现的原始场景）')
    const row = await rowOf(userId, 'approval_progress')
    assert.equal(row!.subscribed, true)
    assert.ok(String(row!.last_reason).startsWith('fail:'), '留痕仍带 fail: 前缀')
  })

  test('fail 证据可翻转 send 判的未订条（肯定方向可写；下次真发照样能再证伪）', async () => {
    await clearTruth()
    await truth.recordSendTruth({ userId, templateKey: 'task_expiry', errcode: 50001, reason: 'unauthorized' })
    const before = await rowOf(userId, 'task_expiry')
    assert.equal(before!.subscribed, false, '前置：真发 50001 记未订')
    const r = await api(token, 'notification.wechat_subscription.report', {
      template_ids: [TASK_EXPIRY_TPL_ID],
      fail_errmsg: 'requestSubscribeEmployeeMessage:fail already subscribed',
    })
    assert.equal(r.code, 0)
    assert.deepEqual(r.data.recorded, ['task_expiry'], '英文签名变体也要命中（already subscribed）')
    const after = await rowOf(userId, 'task_expiry')
    assert.equal(after!.subscribed, true, 'fail 签名命中在肯定方向覆盖 send 的否定（与 §3.4 不冲突：真发仍是唯一能证伪的源）')
  })

  test('fail_errmsg 非字符串 → 400 族拒绝且不脏写', async () => {
    await clearTruth()
    const r = await api(token, 'notification.wechat_subscription.report', {
      template_ids: [APPROVAL_TPL_ID], fail_errmsg: { nested: 1 },
    })
    assert.notEqual(r.code, 0)
    assert.equal(await WxSubs.query().where('user_id', userId).count('* as c').then((x: any) => Number(x[0]?.$extras?.c ?? 0)), 0)
  })
})
