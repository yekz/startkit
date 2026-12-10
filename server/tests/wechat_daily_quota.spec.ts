// tests/wechat_daily_quota.spec.ts — 微信用工关系「收件人 × 模板 × 东八区自然日」日额度闸
// + 可重试失败的 errcode 留痕（待办  P2「模板申报频次与现有限流粒度不等价三处」的代码侧对齐）
//
// 口径缺口（本文件的立测根据）：
//   mp 平台侧为**每条模板**申报的是「收件人 × 模板 × 天」的日额度（额度值单源 =
//   canon.d/data.wx_employee_templates.yaml 的 declared_daily_quota）；而既有通道闸是
//   「收件人 × 通知点 × 180 秒」。一条模板覆盖多个通知点（canon 现存三条模板各覆盖 2 点：
//   计数面按点各自独立 →
//   同一份平台额度被同一条模板的多个点各自消耗，两个维度不同构（点数越多越易超发）。
//   日额度闸按**模板**聚合全部覆盖通知点计数，与窗口闸并列（任一命中即剔 wechat，
//   站内与飞书照发，不改 dispatch_status 语义）。
//
// 现盘事实（21:10 CST 生产库 `app` 只读盘点）——本文件据此定口径：
//   三点已随积分域下线（前的库行仍在，仅作额度口径的取证依据，不代表现行 canon）。
//     schedule_remind 40256×2 / 50001×1；task_expiry 40256×1；subscribe_report 来源 last_errcode=NULL；
//   ⇒ **零条「超额」样本**：40256（未绑定用工关系）与 50001（未订阅）都属 `wechat.ts` 的
//     `WX_SKIP_ERRCODES`（skipped 类），与日额度无关，超额码值至今仍未知。
//     故本批只钉「额度对齐申报口径后，超出部分在**出口前**即被本地拦掉（微信发送接口零调用）」，
//     禁把未证实的超额叙述成已发生（下方用例名一律用「触顶/超额」指本地判定，不指微信侧回码）。
//
// 覆盖：
//   ① 同模板跨通知点合并计数：额度触顶后下一条剔 wechat，站内行照常落库、飞书照常外发
//   ② 跨日重置（日界 = 东八区墙钟零点；边界本身含在内）
//   ③ 回归红线：未触顶时行为与加闸前完全一致（含窗口限流原语义、收件人/模板两个维度隔离）
//   ④ 被剔除的行不计入下一次判定（防「一次剔除 → 永久静默」的自我强化）
//   ⑤ 批量串行：本轮内刚落库的同模板行计入下一次判定（cron task_remind `*/30 * * * *` 场景）
//   ⑥ 可重试失败的 `last_error` 含供应商回传的 errcode（现盘 failed 行只剩裸串的审计洞）
// 方法：纯函数直调 + 直调 service（createNotification / dispatch 注入 fake sender）
//       + mock globalThis.fetch 走真实 defaultSender 取证留痕链路
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import { east8Today } from '@app/common'
// 纯类型 import（编译期擦除，不额外加载模块）：给注入的 fake sender 签名用
import type NotificationsModel from '../app/models/Notifications.js'
import type { ChannelOutcome } from '../app/services/notification.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'
// 可控时钟统一入口（设施本体＝tests/time-freeze.js，判据＝tests/test_time_family.py §OD-12A）
import { freezeTime, restoreFrozenTime } from './helpers.js'
import { COPY_TEXT } from './fixtures/error-copy.js'

const Notifications = (await import('../app/models/Notifications.js')).default
const NotificationPointConfigs = (await import('../app/models/NotificationPointConfigs.js')).default
const Users = (await import('../app/models/Users.js')).default

const notification = await import('../app/services/notification.js')
const wechat = await import('../app/services/wechat.js')

/** 「任务待办提醒」模板覆盖的两个通知点（expiry_remind 随库存域下线） */
const TASK_EXPIRY_POINTS = ['task_remind', 'task_escalate']
/** 「审批进度通知」模板覆盖的两个通知点 */
const APPROVAL_POINTS = ['approval_pending', 'approval_remind']
/** 「单据关注动态提醒」模板覆盖的两个通知点（「甲·一条盖两点」） */
const DOC_FOLLOW_POINTS = ['comment_added', 'entity_progress']
/**
 * 该模板在 mp 侧的申报日额度（现盘唯一一条非 5 的申报值，登记面＝canon
 * `data.wx_employee_templates.yaml` 的 declared_daily_quota）。本常量只做「生成物是否把
 * canon 值带到运行期」的对账锚，不充当第二登记面——改申报值只改 canon，本值随红提示去对齐。
 */
const DOC_FOLLOW_DAILY_QUOTA = 20

/**
 * 本文件用例的期望水位：把 mp 侧现盘申报值**钉死在测试里**（登记面仍是
 * canon.d/data.wx_employee_templates.yaml 的 declared_daily_quota，此处不是第二登记面，
 * 而是「申报口径改了却没同步限流」的哨兵——canon 值变动时本文件必须显式改断言）。
 */
const DECLARED_DAILY_QUOTA = 5

const wallNow = () => notification.east8Shift(0)

/** 当日东八区零点前一秒的墙钟串（= 昨日最后时刻，用于造跨日数据） */
const yesterdayWallClock = () =>
  notification.east8Shift(-(notification.east8DayStartSeconds() + 1))

// ── 造数 ────────────────────────────────────────────

/**
 * 直接落一条已成终态（skipped）的通知行，绕过 createNotification 的双闸。
 * 用途：把「额度已用量」摆到指定水位，再让被测的 createNotification 只做判定——
 * 与窗口限流（收件人 × 通知点 × 180s）互不牵连，红/绿唯一归因落在日额度闸上。
 */
async function seedRow(
  userId: number,
  notifyType: string,
  channels: string[],
  createdAt?: string,
): Promise<number> {
  const wall = createdAt ?? wallNow()
  const row = await Notifications.create({
    user_id: userId,
    actor_user_id: null,
    team_id: 1,
    notify_type: notifyType,
    title: '日额度种子',
    content: '种子行（已成终态，不入外发队列）',
    page: 'pages/task-detail/index?instance_id=1&team_id=1',
    data_json: null,
    channels: JSON.stringify(channels),
    sent_channels: JSON.stringify([]),
    dispatch_status: 'skipped',
    retry_count: 0,
    last_error: null,
    sent_at: null,
    read_at: null,
    created_at: wall,
    updated_at: wall,
  })
  return Number(row.id)
}

/**
 * 通知点配置：把窗口限流调到指定秒数（0 = 不限流，用于隔离出日额度闸的单变量因果）。
 * 只动本文件用到的通知点，收尾删回（删回后走懒默认 180）。
 */
async function setWindowLimit(notifyType: string, seconds: number): Promise<void> {
  await NotificationPointConfigs.query().where('notify_type', notifyType).delete()
  await NotificationPointConfigs.create({
    notify_type: notifyType,
    enabled: true,
    external: true,
    cc_user_ids: '[]',
    wechat_rate_limit_seconds: seconds,
    created_at: wallNow(),
    updated_at: wallNow(),
  })
  notification.resetPointConfigCache()
}

async function clearWindowLimits(): Promise<void> {
  for (const t of [...TASK_EXPIRY_POINTS, ...APPROVAL_POINTS]) {
    await NotificationPointConfigs.query().where('notify_type', t).delete()
  }
  notification.resetPointConfigCache()
}

/** 合成收件人 id（notifications 无物理 FK，跨用例用独立 id 免互相污染） */
let _uidSeq = 900_000
const nextUserId = () => ++_uidSeq

async function dropRows(userIds: number[]): Promise<void> {
  if (!userIds.length) return
  await Notifications.query().whereIn('user_id', userIds).delete()
}

/**
 * 外发队列窗口排空（体例同 `tests/notify_dispatch_claim.spec.ts` ① 的「先把别的 spec 遗留的
 * pending 行排空」，此处按同样的理由循环到取不满窗口为止）。
 *
 * 为什么本文件必须排空：`dispatchPendingNotifications` 的取行条件是
 *   `WHERE dispatch_status='pending' ORDER BY id ASC LIMIT min(limit, 200)`，
 * 而本文件的断言形态是「fake sender 只被本行调用过」（`tried` 里只有本行的通道）。
 * 本文件的收件人是 900_000+ 的合成 id、落库必在全量套件末尾 ⇒ 前序 spec 遗留的 pending 行
 * 只要 ≥200 条，那一轮 200 个名额就全被陌生行吃掉，本行根本进不了 sender 视野。
 * 实测（全量两轮同形红／单跑 13 passed 秒绿）：
 *   `[notify_dispatch] 消费 200 条：sent=0 failed=0 skipped=200` ⇒ `tried=[]`，
 *   红只落在**本文件第一处** dispatch（后续几处因前一轮已把积压推向终态而恰好落进窗口）
 *   ⇒ 争用面稳定、可复现，是用例对全局队列位置的依赖，不是产品缺陷。
 *
 * 排空用的 sender 对**所有**行回 'skipped'（不碰真实飞书/微信出口），且排空发生在建组水位
 * 之前——本文件自己的行还没落库，日额度计数面（按收件人 × 模板）不受影响。
 */
async function drainPendingQueue(): Promise<void> {
  for (;;) {
    const out = await notification.dispatchPendingNotifications(200, async () => 'skipped')
    if (out.processed < 200) return
  }
}

async function createTaskRemind(userId: number, notifyType: string, title: string) {
  return notification.createNotification({
    userId,
    teamId: 1,
    notifyType,
    title,
    content: '日额度闸造数',
    page: 'pages/task-detail/index?instance_id=1&team_id=1',
    channels: ['feishu', 'wechat'],
  })
}

const channelsOf = async (id: number): Promise<string[]> => {
  const row = await Notifications.find(id)
  return JSON.parse(String(row?.channels ?? '[]')) as string[]
}

// ══════════════════════════════════════════════════════
// ① 纯函数口径：额度作用域 / 触顶判定 / 东八区日界
// ══════════════════════════════════════════════════════

/**
 * 钉钟锚在「真实今天」的 10:30（同 task_remind.spec.ts 的 FROZEN_AT 范式），不钉任意历史日：
 * 本文件既读 JS 侧日界（east8DayStartWallClock）又比库侧 `created_at`，锚在当天让两侧同日；
 * 钉到别的日子＝把 JS 日与库日人为错开（helpers §C4 的「稳定地错」）。
 * 10:30 让全部相对偏移（±1 日内）都不跨日界，跨日重置用例走的是显式 `yesterdayWallClock()`。
 */
const FROZEN_AT = `${east8Today()}T10:30:00+08:00`

test.group('WxDailyQuota · 纯函数口径', (group) => {
  group.each.setup(() => { freezeTime(FROZEN_AT) })
  group.each.teardown(() => { restoreFrozenTime() })

  test('日额度作用域＝「模板覆盖的全部通知点」，额度取 canon 申报值（一条模板多点时计数面是整模板）', () => {
    const task = wechat.templateQuotaScope('task_remind')
    assert.ok(task, 'task_remind 应有日额度作用域')
    assert.deepEqual([...task!.notifyTypes].sort(), [...TASK_EXPIRY_POINTS].sort(), '作用域=同模板两点（不是单点）')
    assert.equal(task!.quota, DECLARED_DAILY_QUOTA, '额度=mp 侧申报的日额度')

    const approval = wechat.templateQuotaScope('approval_pending')
    assert.deepEqual([...approval!.notifyTypes].sort(), [...APPROVAL_POINTS].sort(), '审批族两点同一作用域')
    assert.equal(approval!.quota, DECLARED_DAILY_QUOTA)

    //   一点模板的判据改由未登记点覆盖（下一例）。
    // 单据关注两点（接入）＝同一作用域，且申报额度与非 5 那条形同判别（防生成物把额度洗成默认值）
    const docFollow = wechat.templateQuotaScope('entity_progress')
    assert.ok(docFollow, 'entity_progress 应有日额度作用域')
    assert.deepEqual([...docFollow!.notifyTypes].sort(), [...DOC_FOLLOW_POINTS].sort(), '作用域=两点（不是单点）')
    assert.equal(docFollow!.quota, DOC_FOLLOW_DAILY_QUOTA, '该模板申报值不等于其余几条，取自 canon 登记值')
    assert.equal(wechat.templateQuotaScope('comment_added')!.quota, DOC_FOLLOW_DAILY_QUOTA, '两点共用一条模板 → 同一额度')

    // 三条模板互不重叠（额度按模板发放，跨模板不得互扣）
    assert.equal(approval!.notifyTypes.includes('task_remind'), false)
    assert.equal(docFollow!.notifyTypes.includes('task_remind'), false)
    assert.equal(wechat.templateQuotaScope('leave_result'), null, '已退役通知点（2026-11-04 删团队组＋排班组）→ 无日额度作用域')
  })

  test('未登记微信模板的通知点无日额度作用域（该点在通道出口本就判 skipped，闸不拦）', () => {
    // 靶点演进纪律：comment_added / entity_progress 已于  登记 doc_follow，禁再作本例样本
    // （否则套件叙述旧语义）。现用 乙类未申请点 task_pending_verify 作靶（分类判据单源＝canon 头部）。
    assert.equal(wechat.templateQuotaScope('task_pending_verify'), null, '未登记模板的点不该凭空造额度')
  })

  test('触顶判定：used 达申报额度即触顶；额度未申报（<=0）= 不限', () => {
    assert.equal(notification.wechatDailyQuotaExhausted(0, 5), false)
    assert.equal(notification.wechatDailyQuotaExhausted(4, 5), false, '未触顶不得拦（回归红线）')
    assert.equal(notification.wechatDailyQuotaExhausted(5, 5), true, '第 6 条（已用 5）触顶')
    assert.equal(notification.wechatDailyQuotaExhausted(6, 5), true)
    assert.equal(notification.wechatDailyQuotaExhausted(999, 0), false, '0 = 未申报额度 → 不限流')
    assert.equal(notification.wechatDailyQuotaExhausted(999, -1), false)
  })

  test('日界＝东八区墙钟零点（与落库 created_at 同形态做字符串比较，不自造 UTC）', () => {
    //  00:00:00（东八）＝ 2026-09-29T16:00:00Z：正好跨日 → 秒数归零、日界即此刻
    const midnight = Date.parse('2026-09-29T16:00:00Z')
    assert.equal(notification.east8DayStartSeconds(midnight), 0)
    assert.equal(notification.east8DayStartWallClock(midnight), '2026-09-30 00:00:00')
    // 东八 23:59:59（＝15:59:59Z）：仍在当日，日界是当天零点
    const lastSecond = Date.parse('2026-09-29T15:59:59Z')
    assert.equal(notification.east8DayStartSeconds(lastSecond), 86_399)
    assert.equal(notification.east8DayStartWallClock(lastSecond), '2026-09-29 00:00:00')
    // 东八 13:30
    assert.equal(notification.east8DayStartSeconds(Date.parse('2026-09-30T05:30:00Z')), 48_600)
    // 与用例时钟同源（本组执行期时钟钉在 FROZEN_AT）：现时刻的日界必早于现时刻、且相差 < 24h
    const nowMs = Date.now()
    const dayStart = notification.east8DayStartWallClock(nowMs)
    assert.match(dayStart, /^\d{4}-\d{2}-\d{2} 00:00:00$/, `日界串形态须与 created_at 一致: ${dayStart}`)
    assert.ok(notification.east8DayStartSeconds(nowMs) < 86_400, '当日已过秒数必小于一整天')
  })
})

// ══════════════════════════════════════════════════════
// ② 日额度闸（DB 判定）
// ══════════════════════════════════════════════════════

test.group('WxDailyQuota · 计数与拦截', (group) => {
  const users: number[] = []

  // 本组的种子日与判定日同源：seedRow 的 created_at 走 `wallNow()`＝east8Shift(0)（服务内默认
  // nowMs=Date.now()），而闸侧日界走 east8DayStartWallClock(Date.now())——两侧同被钉住才不会出现
  // 「23:59 种、00:01 判」的日窗失配。注意这条风险名册看不见：墙钟是包在服务函数默认参数里的，
  // 没有裸 `Date.now()` 行（分拣表判据 ① 只认裸取用），已在 §9.19 侧记为判据的限度。
  group.each.setup(() => { freezeTime(FROZEN_AT) })
  group.each.teardown(() => { restoreFrozenTime() })

  group.setup(async () => {
    // 先排空遗留 pending 队列，再摆本组水位：见 `drainPendingQueue()` 注释里的窗口取行判据
    await drainPendingQueue()
    for (const t of TASK_EXPIRY_POINTS) await setWindowLimit(t, 0)
  })
  group.teardown(async () => {
    await dropRows(users)
    await clearWindowLimits()
  })

  test('① 同模板跨通知点合并计数：额度触顶后第 6 条剔 wechat，站内照落、飞书照发', async () => {
    const uid = nextUserId()
    users.push(uid)
    // 水位摆到申报额度：两点各若干条（跨点合计 = 5），全部真带 wechat
    await seedRow(uid, 'task_remind', ['feishu', 'wechat'])
    await seedRow(uid, 'task_remind', ['feishu', 'wechat'])
    await seedRow(uid, 'task_escalate', ['feishu', 'wechat'])
    await seedRow(uid, 'task_escalate', ['feishu', 'wechat'])
    await seedRow(uid, 'task_escalate', ['feishu', 'wechat'])
    assert.equal(await notification.wechatDailyQuotaUsed(uid, TASK_EXPIRY_POINTS), DECLARED_DAILY_QUOTA,
      '计数面=该模板覆盖的全部通知点（按点各数=2/3，按模板数=5）')

    // 从另一个通知点（task_remind）发第 6 条：窗口闸已设为不限流 → 剔除只能由日额度闸造成
    const row = await createTaskRemind(uid, 'task_remind', '触顶后的一条')
    assert.ok(row)
    const stored = await Notifications.find(row!.id)
    assert.deepEqual(await channelsOf(row!.id), ['feishu'], '第 6 条应剔 wechat（飞书仍发）')
    assert.equal(stored?.dispatch_status, 'pending', '日额度只作用通道层，站内落库与外发队列语义不变')

    // 站内 + 飞书仍出：外发队列只被要求发 feishu
    const tried: string[] = []
    const sender = async (r: NotificationsModel, ch: string): Promise<ChannelOutcome> => {
      if (Number(r.id) !== Number(row!.id)) return 'skipped'
      tried.push(ch)
      return 'sent'
    }
    await notification.dispatchPendingNotifications(200, sender)
    assert.deepEqual(tried, ['feishu'], `被拦条不得请求微信（实际尝试通道 ${JSON.stringify(tried)}）`)
    assert.equal((await Notifications.find(row!.id))?.dispatch_status, 'sent')
  })

  test('⑤ 串行批量：本轮内刚落库的同模板行计入下一次判定（cron task_remind 逐收件人场景）', async () => {
    const uid = nextUserId()
    users.push(uid)
    const order = ['task_remind', 'task_escalate', 'task_remind', 'task_escalate', 'task_remind', 'task_escalate']
    for (let i = 0; i < order.length; i++) {
      const row = await createTaskRemind(uid, order[i]!, `批量第 ${i + 1} 条`)
      assert.ok(row)
      const used = await notification.wechatDailyQuotaUsed(uid, TASK_EXPIRY_POINTS)
      if (i < DECLARED_DAILY_QUOTA) {
        assert.deepEqual(await channelsOf(row!.id), ['feishu', 'wechat'], `额度内第 ${i + 1} 条应双发`)
        assert.equal(used, i + 1, '本条落库后必须立刻可见（否则同日批量整批冲过额度）')
      } else {
        assert.deepEqual(await channelsOf(row!.id), ['feishu'], `触顶后第 ${i + 1} 条应剔 wechat`)
        assert.equal(used, DECLARED_DAILY_QUOTA, '被剔除的行不占额度')
      }
    }
    // 同一收件人、同一天：日额度闸最终只放行申报额度条数（窗口闸本组设为不限流）
    const sent = await notification.wechatDailyQuotaUsed(uid, TASK_EXPIRY_POINTS)
    assert.equal(sent, DECLARED_DAILY_QUOTA, '一天内该模板的微信条数不得超出申报额度')
  })

  test('② 跨日重置：昨日占满额度不影响今日；今日零点是含入边界', async () => {
    const uid = nextUserId()
    users.push(uid)
    const before = yesterdayWallClock()
    for (let i = 0; i < DECLARED_DAILY_QUOTA; i++) {
      await seedRow(uid, 'task_remind', ['feishu', 'wechat'], before)
    }
    assert.equal(await notification.wechatDailyQuotaUsed(uid, TASK_EXPIRY_POINTS), 0,
      `昨日（${before}）的行不得计入今日额度`)

    // 含入边界：落在今日零点串上的行属今日
    await seedRow(uid, 'task_escalate', ['feishu', 'wechat'], notification.east8DayStartWallClock())
    assert.equal(await notification.wechatDailyQuotaUsed(uid, TASK_EXPIRY_POINTS), 1, '日界本身属当日（>= 比较）')

    const row = await createTaskRemind(uid, 'task_remind', '新的一天第一条')
    assert.ok(row)
    assert.deepEqual(await channelsOf(row!.id), ['feishu', 'wechat'], '跨日重置后应恢复双发')
  })

  test('④ 被剔除的行不参与计数（一次剔除不得自我强化成永久静默）', async () => {
    const uid = nextUserId()
    users.push(uid)
    // 4 条真带 wechat（未触顶）+ 6 条「曾被剔除」形态（channels 不含 wechat）
    for (let i = 0; i < DECLARED_DAILY_QUOTA - 1; i++) {
      await seedRow(uid, 'task_remind', ['feishu', 'wechat'])
    }
    for (let i = 0; i < 6; i++) {
      await seedRow(uid, 'task_escalate', ['feishu'])
    }
    assert.equal(await notification.wechatDailyQuotaUsed(uid, TASK_EXPIRY_POINTS), DECLARED_DAILY_QUOTA - 1,
      '不含 wechat 的行一律不计数')
    const row = await createTaskRemind(uid, 'task_remind', '被剔除行之后的一条')
    assert.ok(row)
    assert.deepEqual(await channelsOf(row!.id), ['feishu', 'wechat'],
      '额度只用了 4/5 → 仍应放行（若剔除行也计数则此处永久静默）')
  })

  test('③ 维度隔离：另一收件人 / 另一模板的当日行都不占用本收件人本模板的额度', async () => {
    const uid = nextUserId()
    const other = nextUserId()
    users.push(uid, other)
    for (let i = 0; i < DECLARED_DAILY_QUOTA; i++) {
      await seedRow(other, 'task_remind', ['feishu', 'wechat'])
      await seedRow(uid, 'approval_pending', ['feishu', 'wechat']) // 审批族模板，与 task_expiry 不同额度池
    }
    assert.equal(await notification.wechatDailyQuotaUsed(uid, TASK_EXPIRY_POINTS), 0,
      '收件人维度：他人当日行不计入本人')
    const row = await createTaskRemind(uid, 'task_remind', '跨模板不互扣')
    assert.ok(row)
    assert.deepEqual(await channelsOf(row!.id), ['feishu', 'wechat'],
      '模板维度：本人审批族模板的 5 条不得吃掉待办模板的额度')
  })

  test('③ 回归红线：未触顶时窗口限流原语义不变，且被窗口剔除的行不占日额度', async () => {
    const uid = nextUserId()
    users.push(uid)
    await setWindowLimit('approval_remind', 180)
    const first = await notification.createNotification({
      userId: uid, teamId: 1, notifyType: 'approval_remind',
      title: '窗口首条', content: '回归红线', page: 'pages/approval/index?team_id=1',
      channels: ['feishu', 'wechat'],
    })
    assert.ok(first)
    assert.deepEqual(await channelsOf(first!.id), ['feishu', 'wechat'], '首条双发（与加日额度闸前一致）')

    const second = await notification.createNotification({
      userId: uid, teamId: 1, notifyType: 'approval_remind',
      title: '窗口第二条', content: '回归红线', page: 'pages/approval/index?team_id=1',
      channels: ['feishu', 'wechat'],
    })
    assert.ok(second)
    assert.deepEqual(await channelsOf(second!.id), ['feishu'], '180s 窗口内第二条仍由窗口限流剔除（行为不变）')
    assert.equal(await notification.wechatDailyQuotaUsed(uid, ['approval_remind']), 1,
      '被窗口剔除的那条不得占日额度（否则第二条会让额度平白少 1）')
  })
})

// ══════════════════════════════════════════════════════
// ⑥ 可重试失败的通道原因留痕（errcode 落 last_error）
// ══════════════════════════════════════════════════════

interface SendCall { url: string; body: Record<string, unknown> }

let sendCalls: SendCall[] = []
let sendResponses: Array<Record<string, unknown> | Error> = []

/** 只桩微信两个接口（token + 用工关系消息发送），其余 URL 原样回错，防止误吞其它外发请求 */
function installWxFetchMock(): () => void {
  const orig = globalThis.fetch
  sendCalls = []
  globalThis.fetch = async (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const url = typeof input === 'string' ? input : String(input)
    let body: Record<string, unknown> = {}
    if (typeof init?.body === 'string') {
      try { body = JSON.parse(init.body) as Record<string, unknown> } catch { body = {} }
    }
    sendCalls.push({ url, body })
    if (url.includes('/cgi-bin/token')) {
      return new Response(JSON.stringify({ access_token: 'TEST_TOKEN', expires_in: 7200 }), { status: 200 })
    }
    if (url.includes('/employeerelationmsg/send')) {
      const next = sendResponses.shift() ?? { errcode: 0, errmsg: 'ok' }
      if (next instanceof Error) throw next
      return new Response(JSON.stringify(next), { status: 200 })
    }
    return new Response(JSON.stringify({ code: 1, msg: 'unexpected url' }), { status: 200 })
  }
  return () => { globalThis.fetch = orig }
}

async function setWxCredentials(): Promise<void> {
  process.env.WECHAT_APPID = 'wx_test_appid'
  process.env.WECHAT_SECRET = 'wx_test_secret'
  const cfg = await import('../app/services/ConfigService.js')
  cfg.clearConfigCache()
  const notify = await import('../app/services/notify.js')
  notify.resetNotifyCaches()
}

async function clearWxCredentials(): Promise<void> {
  delete process.env.WECHAT_APPID
  delete process.env.WECHAT_SECRET
  const cfg = await import('../app/services/ConfigService.js')
  cfg.clearConfigCache()
  const notify = await import('../app/services/notify.js')
  notify.resetNotifyCaches()
}

async function loginUserId(code: string): Promise<number> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname: '留痕测试收件人' }),
  })
  const body = (await res.json()) as { code: number; data: { user_id: number; token: string } }
  assert.equal(body.code, 0, `login 应成功: ${JSON.stringify(body)}`)
  return Number(body.data.user_id)
}

test.group('WxChannelReason · failed 留痕 errcode', (group) => {
  let uid = 0
  let restore: () => void
  const extraUsers: number[] = []

  group.setup(async () => {
    uid = await loginUserId(`wdq-le-${process.pid}-${Date.now()}`)
    await setWxCredentials()
    await Users.query().where('id', uid).update({ openid: `o_daily_quota_${uid}` })
    await setWindowLimit('approval_pending', 0)
    // 同「计数与拦截」组：本组三处 dispatch 断言都要求本行落进 200 的取行窗口内
    await drainPendingQueue()
    // 桩必须装在 setup 内所有可失败步骤之后：setup 抛错时 Japa 不跑 teardown，先装桩会泄漏
    restore = installWxFetchMock()
  })

  group.teardown(async () => {
    restore?.()
    await clearWxCredentials()
    await clearWindowLimits()
    await dropRows([uid, ...extraUsers])
  })

  test('微信真发失败（43104）→ 行滞留 pending 且 last_error 含 errcode（现盘 failed 行只剩裸串的洞）', async () => {
    sendResponses = [{ errcode: 43104, errmsg: 'this app does not have permission to send such message' }]
    sendCalls = []
    const row = await notification.createNotification({
      userId: uid, teamId: 1, notifyType: 'approval_pending',
      title: '无权限失败', content: '供应商回传 errcode', page: 'pages/approval/index?team_id=1',
      channels: ['wechat'],
    })
    assert.ok(row)
    // 只对本人这一行走真实 defaultSender，其余 pending 行（别的 spec 遗留）一律 skipped
    const sender = async (r: NotificationsModel, ch: string): Promise<ChannelOutcome> =>
      Number(r.id) === Number(row!.id) ? notification.defaultSender(r, ch) : 'skipped'
    const res = await notification.dispatchPendingNotifications(200, sender)
    assert.equal(res.failed, 0, '单轮失败未达重试上限 → 不计数为终态 failed')
    const after = await Notifications.find(row!.id)
    assert.equal(after?.dispatch_status, 'pending', '可重试失败滞留 pending')
    assert.equal(Number(after?.retry_count ?? 0), 1)
    assert.match(String(after?.last_error ?? ''), /errcode=43104/,
      '供应商回传的原因（含 errcode）必须落 last_error——缺它无法区分「app 无权限」与「access_token 失效」')
    assert.equal(String(after?.last_error ?? '').includes(`o_daily_quota_${uid}`), false,
      'openid 是可定位自然人标识，禁落明文')
    assert.equal(sendCalls.filter((c) => c.url.includes('/employeerelationmsg/send')).length, 1, '本行确实发过一次')
  })

  test('sender 未回传原因时仍回落「<通道> 通道发送失败」裸串（兜底不变）', async () => {
    const row = await notification.createNotification({
      userId: uid, teamId: 1, notifyType: 'approval_pending',
      title: '裸串兜底', content: 'fake sender 不带原因', page: 'pages/approval/index?team_id=1',
      channels: ['wechat'],
    })
    assert.ok(row)
    const sender = async (r: NotificationsModel, _ch: string): Promise<ChannelOutcome> =>
      Number(r.id) === Number(row!.id) ? 'failed' : 'skipped'
    await notification.dispatchPendingNotifications(200, sender)
    const after = await Notifications.find(row!.id)
    assert.equal(String(after?.last_error ?? ''), COPY_TEXT.wechat_send_failed, '缺 reason 才回落裸串')
    assert.equal(String(after?.last_error ?? '').includes('errcode='), false, '本条无供应商回码可言')
  })

  test('日额度触顶的收件人：微信在出口前即被拦（发送接口零调用），不需要、也没有微信侧超额回码', async () => {
    // 现盘零超额样本、超额码值未知 ⇒ 本用例钉的是「本地拦在出口前」这一可证事实：
    // 触顶后 createNotification 就不再把 wechat 放进 channels，defaultSender 的微信分支根本不被调用。
    for (const t of TASK_EXPIRY_POINTS) await setWindowLimit(t, 0)
    const capped = nextUserId()
    extraUsers.push(capped)
    for (let i = 0; i < DECLARED_DAILY_QUOTA; i++) {
      await seedRow(capped, 'task_remind', ['feishu', 'wechat'])
    }
    sendResponses = []
    sendCalls = []
    const row = await createTaskRemind(capped, 'task_escalate', '触顶后不得碰微信接口')
    assert.ok(row)
    const tried: string[] = []
    const sender = async (r: NotificationsModel, ch: string): Promise<ChannelOutcome> => {
      if (Number(r.id) !== Number(row!.id)) return 'skipped'
      tried.push(ch)
      return notification.defaultSender(r, ch)
    }
    await notification.dispatchPendingNotifications(200, sender)
    assert.deepEqual(await channelsOf(row!.id), ['feishu'])
    assert.deepEqual(tried, ['feishu'], `外发队列只该被要求发飞书（实际 ${JSON.stringify(tried)}）`)
    assert.equal(sendCalls.filter((c) => c.url.includes('/employeerelationmsg/send')).length, 0,
      '超出申报额度的条数不得发出微信（本地额度闸拦在出口前）')
    // 该收件人是合成 id、测试环境无飞书通道，真实 defaultSender 判 skipped → 整行按全 skipped 收敛；
    // 本用例钉的是「微信从未被请求」，不是飞书送达（送达链路由①组注入 fake sender 取证）。
    assert.equal((await Notifications.find(row!.id))?.dispatch_status, 'skipped')
    await clearWindowLimits()
  })
})
