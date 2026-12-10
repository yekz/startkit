// app/services/notification.ts — 系统内通知中心（方案 docs/方案/-系统内通知中心模块方案.md）
//
// 双职责：
//   ① 站内通知中心（本地落库，毫秒级）——触发点只调 createNotification，绝不触碰外发；
//   ② 外发队列——cron notify_dispatch.task.ts 调 dispatchPendingNotifications 异步消费，
//      按 channels「能发全发」逐通道外发。
//
// 通知点级配置（方案 docs/方案/-通知中心配置方案.md）：
//   createNotification 为判定唯一入口——查 notification_point_configs（进程内缓存 30s）：
//     ① enabled=false → 直接跳过（不落库不外发，返回 null）；
//     ② external=false → channels 收敛为空（仅站内）；
//     ③ cc_user_ids 非空 → 给每名抄送人落一份完整副本（同标题/内容/页码/channels）。
//   懒默认：无配置行 = 启用 + 外发 + 无抄送（现行为完全不变）。
//
// 聚合状态机（全目标通道终态后置终态）：
//   pending →（认领 CAS）sending → 全部通道成功 → sent（sent_at）
//   sending → 任一通道 failed 且 retry_count < 3 → 滞留 pending（retry_count+1）
//   sending → 任一通道 failed 且 retry_count ≥ 3 → failed（last_error 优先记供应商回传原因
//             ——含 errcode，供应商未回传原因时才回落「<通道> 通道发送失败」裸串；一律脱敏）
//   sending → channels 空数组 → skipped（仅站内）
//   sending → 通道全 skipped 且无一真实发出 → skipped（记 sent 会让「发送记录」谎报成功而收件人零消息）
//             记 sent 会让「发送记录」谎报成功而收件人零消息）
//   sending →（超时未落终态）pending：认领该行的进程已经不在，复位让下一轮重发（OD-09-A）
//   通道 skipped（未登记模板/无 openid/未绑定·未订阅/未知通道）= 该通道不可发，不计失败、不重试、不阻塞其他通道
//
// 通道级终态 `sent_channels`：
//   行级 dispatch_status 不足以表达「哪些通道已送达」——channels=["feishu","wechat"] 时
//   feishu 成功、wechat 失败会让整行滞留 pending；每轮把已成功外发的通道累积写入 sent_channels，
//   重试时跳过集合内通道，只补发未发/失败通道，避免重复骚扰已送达的通道。
//   语义要点：sent_channels ⊆ channels，且是**单调累积**的（不因本轮 skipped 而移除）。
//
// 微信用工关系通道收敛（，方案 docs/方案/-微信用工关系消息通道接入方案.md）：
//   ① 通道闸（两闸并列，**任一命中即剔除 wechat**，飞书/站内不受影响）：
//      a. 窗口限流：同一「收件人 × 通知点」在 wechat_rate_limit_seconds 窗口内只发 1 条微信
//         （0 = 不限流；懒默认 180 秒）；
//      b. 日额度闸：同一「收件人 × 模板 × 东八区自然日」不超出 mp 侧申报额度
//         （额度单源 = canon.d/data.wx_employee_templates.yaml 的 declared_daily_quota）——
//         平台额度按**模板**发放，而一条模板可覆盖多个通知点（如 task_expiry 覆盖两点），
//         故计数面是该模板覆盖的**全部**通知点，与只按单点计数的 a 闸维度不同构；
//   ② 抄送副本不发微信（副本 channels 剔除 wechat，原收件人仍双发）；
//   ③ 微信与飞书并轨双发，飞书不受限流约束。
import logger from '@adonisjs/core/services/logger'
import Notifications from '../models/Notifications.js'
import { affectedRows } from './lib/concurrent-write-guard.js'
import { now, actorNameOf } from './util.js'
import { applyOffset } from './lib/pagination.js'

// ── 类型 ─────────────────────────────────────────────

export type NotifyChannel = 'feishu' | 'wechat'

export interface CreateNotificationParams {
  userId: number
  teamId: number
  notifyType: string
  title: string
  content: string
  page: string
  /** 通知来源人 users.id（审批人/催办人/发起人/积分操作人——对话头像来源，方案）；省略/0=系统触发 */
  actorUserId?: number | null
  /** 外发卡片结构化 payload（{key:{value}}，对齐 notify.ts KEY_LABELS）；可为 null */
  data?: Record<string, { value: string }> | null
  /** 目标外发通道（能发全发）；空/省略 = 仅站内 */
  channels?: NotifyChannel[]
}

export interface NotifyListItem {
  id: number
  notify_type: string
  title: string
  content: string
  page: string
  read_at: string | null
  created_at: string
  /** 来源人 users.id（null=系统触发）；展示层据此渲染头像（系统/真人头像/姓名首字） */
  actor_user_id: number | null
  /** 来源人展示名（display_name → nickname 兜底，对齐 FollowNotifyListener 口径）；系统通知为 null */
  actor_name: string | null
  /** 来源人头像 url（users.avatar_url 原样）；无头像/系统通知为 null */
  actor_avatar_url: string | null
}

export interface NotifyListResult {
  items: NotifyListItem[]
  total: number
  unread: number
  page: number
  page_size: number
}

/** listNotifications 查询行：select 出的列（= NotifyListItem 去两枚派生字段）＋模型 serialize() 面 */
type NotifyListRow = Omit<NotifyListItem, 'actor_name' | 'actor_avatar_url'> & {
  serialize: () => Omit<NotifyListItem, 'actor_name' | 'actor_avatar_url'>
}

/** 分类会话聚合项（notification.conversations； 通知中心分类化改造） */
export interface NotifyConversation {
  notify_type: string
  total: number
  unread: number
  last_id: number
  last_title: string
  last_content: string
  /** 最后一条 created_at（东八库原样） */
  last_time: string
  last_page: string
}

/** listNotifications 选项：notifyType 过滤（分类内列表）；order=time 纯时间序（对话式，禁未读优先重排） */
export interface NotifyListOpts {
  notifyType?: string | null
  order?: 'unread_first' | 'time'
}

/** 单通道投递结果：true=成功；false=可重试失败（旧契约）；三态字面量见 ChannelOutcome */
export type ChannelOutcome = boolean | 'sent' | 'skipped' | 'failed'

/** 外发供应商签名（默认接真实网关；测试注入 fake）。'skipped' = 该通道不可发，不计失败不重试。 */
export type ChannelSender = (row: Notifications, channel: string) => Promise<ChannelOutcome>

/**
 * 外发跳转目标 → 通知转发层链接（，方案 docs/方案/-通知跳转转发层方案.md）：
 * 飞书卡片「前往处理」按钮先进 `pages/notification/relay/index` 中转——该页先调
 * `notification.read {id}` 标记已读（后台「发送记录」的 read_at 即审计「点击了」），
 * 再由中转页跳转真正的目标页（redirect 携带，URL 编码）。
 * 注意：`notifications.page` 落库值不变（站内列表点击仍读它直跳）；仅外发到飞书时做包装。
 */
function relayUrl(id: number, page: string): string {
  return `pages/notification/relay/index?notif_id=${id}&redirect=${encodeURIComponent(page)}`
}

// ── 默认外发供应商：channels 逐通道直调既有网关 ────────

// 导出供测试直接断言通道级结果（未知通道必须 skipped，不得谎报已发送）
export const defaultSender: ChannelSender = async (row, channel) => {
  if (channel === 'feishu') {
    const notify = await import('./notify.js')
    //  P1-6：用户根本没配飞书通道时，这不是「发送失败」而是「无可发通道」——
    // 必须映射为 skipped（不计失败、不重试）。否则通知行滞留 pending 重试 3 轮，
    // 而每轮重试都重新外发**全部通道** → 已成功的微信被重复推送 3 条，末了行还被标 failed。
    if (!(await notify.hasFeishuChannel(Number(row.user_id)))) {
      return 'skipped'
    }
    let data: Record<string, { value: string }> = {}
    try { data = row.data_json ? JSON.parse(row.data_json) : {} } catch (e) { logger.debug({ err: e, notificationId: row.id }, '[notification] data_json 格式坏，按空处理') }
    const target = row.page ? relayUrl(Number(row.id), row.page) : row.page
    const ok = await notify.sendToOne(Number(row.user_id), row.notify_type, target, data)
    // 走到这里说明用户确有飞书通道，故 false 是真实发送失败（可重试）
    return ok
  }
  if (channel === 'wechat') {
    // 微信用工关系消息（wechat.ts）：收件人须用 openid（非 users.id）；
    // page 同样走通知转发层（点击先进中转页标已读，再跳目标页）。
    const wechat = await import('./wechat.js')
    const Users = (await import('../models/Users.js')).default
    const Members = (await import('../models/Members.js')).default
    // `notifications.user_id` 是人员列（canon belongsTo members）⇒ 取值域是 **members.id**。
    // 收件人资料（openid / 展示名）也长在成员行上；`users` 腿只作载荷兜底——
    // 只查 users 会在 seats 与 users 主键错位时解析出 null openid，把「未订阅」误判成
    // 「无 openid」并丢掉供应商 errcode（坏一天零告警）。
    const seat = await Members.find(Number(row.user_id))
    const user = seat ? null : await Users.find(Number(row.user_id))
    let data: Record<string, { value: string }> = {}
    try { data = row.data_json ? JSON.parse(row.data_json) : {} } catch (e) { logger.debug({ err: e, notificationId: row.id }, '[notification] data_json 格式坏，按空处理') }
    const r = await wechat.sendEmployeeRelationMsg({
      notifyType: row.notify_type,
      userId: Number(row.user_id),
      openid: seat?.openid ?? user?.openid ?? null,
      page: row.page ? relayUrl(Number(row.id), row.page) : row.page,
      data,
      recipientName: actorNameOf(seat ?? user) || undefined,
      createdAt: row.created_at,
    })
    // 不可发的终态原因必须留痕：丢弃 r.reason 会让「用户未订阅」与「从没配通道」
    // 在库里同形 → 一条模板坏一整天零告警。写回 row 由 dispatch 末尾的 row.save() 落库；
    // 已有失败原因时不覆盖（可重试失败比不可发更值得看）。
    if (r.outcome === 'skipped' && r.reason && !row.last_error) row.last_error = maskSensitive(r.reason)
    // 可重试失败同样留痕：sendEmployeeRelationMsg 的 failed 分支回传 reason（含 errcode），
    // 缺它无法区分「app 无权限」与「access_token 失效」。供应商本轮回传的原因
    // 比裸串/上一轮的旧因更值得看，故直接覆盖（openid 等可定位自然人标识禁落明文：
    // reason 由 wechat.ts 侧拼 errcode+errmsg，日志走 maskId，此处再过 maskSensitive 兜底）。
    if (r.outcome === 'failed' && r.reason) row.last_error = maskSensitive(r.reason)
    return r.outcome
  }
  // 未知通道到此返回 'skipped'：这是通知配置错误，不是送达成功，也**不是可重试的发送失败**
  // （重试同样撞上未知通道，只会白耗重试轮数并顶掉 last_error），与 feishu「用户未配通道」同口径。
  // → 记 warn（含 notificationId + channel 便于运维定位配错的 channels 值）后返回 'skipped'。
  logger.warn({ notificationId: row.id, channel }, '[notification] 未知通知通道，判 skipped（不得谎报已发送）')
  return 'skipped'
}

// ── 通知点级配置（方案 docs/方案/-通知中心配置方案.md）─────

export interface PointConfig {
  notify_type: string
  enabled: boolean
  external: boolean
  cc_user_ids: number[]
  /** 微信用工关系通道限流窗口（秒）；0 = 不限流。未配置点懒默认 180（3 分钟） */
  wechat_rate_limit_seconds: number
}

/** 微信通道限流懒默认窗口（秒） */
export const DEFAULT_WECHAT_RATE_LIMIT_SECONDS = 180

// 进程内缓存 30s TTL：createNotification 高频调用（cron 批量逐条）免逐条查库；
// save / 测试经 resetPointConfigCache 主动失效。
let _cfgCache: { at: number; map: Record<string, PointConfig> } | null = null
const CFG_CACHE_TTL_MS = 30_000

/** 全量通知点配置（notify_type → config）。force=true 强制刷新缓存。 */
export async function getPointConfigs(force = false): Promise<Record<string, PointConfig>> {
  const nowTs = Date.now()
  if (!force && _cfgCache && nowTs - _cfgCache.at < CFG_CACHE_TTL_MS) {
    return _cfgCache.map
  }
  const NotificationPointConfigs = (await import('../models/NotificationPointConfigs.js')).default
  const rows = await NotificationPointConfigs.query().exec()
  const map: Record<string, PointConfig> = {}
  for (const r of rows) {
    let cc: number[]
    try { cc = r.cc_user_ids ? JSON.parse(r.cc_user_ids) : [] } catch { cc = [] }
    map[r.notify_type] = {
      notify_type: r.notify_type,
      enabled: r.enabled,
      external: r.external,
      cc_user_ids: cc,
      wechat_rate_limit_seconds: Number(r.wechat_rate_limit_seconds ?? DEFAULT_WECHAT_RATE_LIMIT_SECONDS),
    }
  }
  _cfgCache = { at: nowTs, map }
  return map
}

/** 失效通知点配置缓存（save / 测试后调用） */
export function resetPointConfigCache(): void {
  _cfgCache = null
}

/** 东八区墙钟字符串（偏移 seconds 秒）——与落库 created_at 同形态，供 SQL 字符串比较。 */
export function east8Shift(seconds: number, nowMs: number = Date.now()): string {
  return new Date(nowMs + seconds * 1000 + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')
}

const DAY_MS = 86_400_000
const EAST8_OFFSET_MS = 8 * 3600 * 1000

/**
 * 东八区自然日零点距今的秒数（= 当日日界的回拨量）。
 * 日界一律取东八区墙钟零点：`created_at` 落库即东八区墙钟形态，按同一形态做字符串比较即可，
 * 不自造 UTC 换算（跨零点判定与库里读写口径必须同源）。
 */
export function east8DayStartSeconds(nowMs: number = Date.now()): number {
  const dayStartEast8Ms = Math.floor((nowMs + EAST8_OFFSET_MS) / DAY_MS) * DAY_MS - EAST8_OFFSET_MS
  return Math.floor((nowMs - dayStartEast8Ms) / 1000)
}

/** 当日（东八区自然日）零点的墙钟字符串，形态与 `notifications.created_at` 一致。 */
export function east8DayStartWallClock(nowMs: number = Date.now()): string {
  return east8Shift(-east8DayStartSeconds(nowMs), nowMs)
}

/**
 * 微信通道窗口限流判定（通道闸 a）：同一「收件人 × 通知点」在窗口内是否已发过微信。
  * 只认「含 wechat 的行」——被限流剔除过的行（channels 不含 wechat）不参与判定，
 * 否则窗口内首次剔除后该点会永久静默（自我强化）。
 */
async function wechatRateLimited(userId: number, notifyType: string, seconds: number): Promise<boolean> {
  if (!(seconds > 0)) return false
  const rows = await Notifications.query()
    .where('user_id', userId)
    .where('notify_type', notifyType)
    .where('channels', 'like', '%wechat%')
    .where('created_at', '>=', east8Shift(-seconds))
    .select('id')
  return rows.length > 0
}

/** 日额度判定（纯函数）：`quota <= 0` = 未申报额度（不限）；已用量触顶即 `used >= quota`。 */
export function wechatDailyQuotaExhausted(used: number, quota: number): boolean {
  return quota > 0 && used >= quota
}

/**
 * 收件人在**当日**（东八区自然日）已占用的微信通道条数，计数面＝该模板覆盖的全部通知点。
 *
 * 口径要点：
 *   · 计数单位是「通道意图行」（`channels` 含 wechat 的当日落库行），不是「真送达行」——
 *     送达结果由 cron 异步改写，落库时刻 `sent_channels` 还是空数组，按送达计数会让同日批量
 *     整批冲过去；取意图行只会比平台实际用量**更保守**（少发），不会超发。
 *   · 与窗口限流同一条不变量：被剔除的行（channels 不含 wechat）一律不计数，否则一次剔除
 *     永久占额度（自我强化）。
 *   · 批量并发：cron 触发点是 `await createNotification` 串行循环（如 task_remind 逐收件人），
 *     每条行 insert 即时 autocommit，故下一条的计数天然包含本轮内刚落库的同模板行——
 *     计数走库、不建进程内累加器，跨进程/同事务未提交的行仍可能低估（与窗口限流同局限，
 *     属「尽力拦」）。
 *   · 额度值来自 canon 生成物（进程内常量），与本文件 `getPointConfigs` 的 30s TTL 缓存无关。
 */
export async function wechatDailyQuotaUsed(
  userId: number,
  notifyTypes: string[],
  nowMs: number = Date.now(),
): Promise<number> {
  if (!notifyTypes.length) return 0
  const rows = await Notifications.query()
    .where('user_id', userId)
    .whereIn('notify_type', notifyTypes)
    .where('channels', 'like', '%wechat%')
    .where('created_at', '>=', east8DayStartWallClock(nowMs))
    .select('id')
  return rows.length
}

/**
 * 微信通道日额度闸（通道闸 b）：当日该模板的占用量是否已达 mp 侧申报额度。
 * 现盘事实（生产库 `app` 只读盘点）：wechat 通道终态样本里**零条超额**——
 * 40256（未绑定用工关系）/ 50001（未订阅）属 `wechat.ts` 的 `WX_SKIP_ERRCODES`（skipped 类），
 * 与日额度无关；超额码值至今未知。故本闸只做「出口前本地拦」，不依赖、也不声称微信侧超额返回码。
 * 未登记模板的通知点 → 无作用域 → 不拦（该点在通道出口本就判 skipped）。
 */
async function wechatDailyQuotaLimited(userId: number, notifyType: string, nowMs: number = Date.now()): Promise<boolean> {
  const wechat = await import('./wechat.js')
  const scope = wechat.templateQuotaScope(notifyType)
  if (!scope) return false
  const used = await wechatDailyQuotaUsed(userId, scope.notifyTypes, nowMs)
  return wechatDailyQuotaExhausted(used, scope.quota)
}

// ── 落库（同步，毫秒级；触发点唯一入口） ──────────────

export async function createNotification(p: CreateNotificationParams): Promise<Notifications | null> {
// 通知点级判定（懒默认：无配置行 = 启用 + 外发 + 无抄送，现行为不变）
  const cfgMap = await getPointConfigs()
  const cfg = cfgMap[p.notifyType]
  if (cfg && cfg.enabled === false) return null
  let channels = cfg && cfg.external === false ? [] : (p.channels ?? [])

  // 微信通道双闸（任一命中即剔除 wechat，站内与飞书照发；不改 dispatch_status 语义、不新增终态）：
  //   a. 窗口限流：收件人 × 通知点 × wechat_rate_limit_seconds；
  //   b. 日额度闸：收件人 × 模板 × 东八区自然日（额度单源 canon declared_daily_quota）。
  if (channels.includes('wechat')) {
    const limit = cfg?.wechat_rate_limit_seconds ?? DEFAULT_WECHAT_RATE_LIMIT_SECONDS
    const limited =
      (await wechatRateLimited(Number(p.userId), p.notifyType, limit)) ||
      (await wechatDailyQuotaLimited(Number(p.userId), p.notifyType))
    if (limited) {
      channels = channels.filter((c) => c !== 'wechat')
    }
  }

  const row = await insertNotificationRow(p, channels)

  // 外发抄送人：每人一份完整副本（站内 + 按 external 外发）；含原始收件人时去重。
  // 抄送不能原样——副本须标注「原收件人」是谁。
  //   data_json 加 orig_to 键（飞书卡片经 notify.ts KEY_LABELS 渲染「原收件人：XX」行）
  //   + content 后缀（站内通知中心可见）。
  // 新规②：抄送副本不发微信（用工关系消息属强触达，只发给直接责任人）。
  if (cfg && Array.isArray(cfg.cc_user_ids) && cfg.cc_user_ids.length) {
    const ccChannels = channels.filter((c) => c !== 'wechat')
    const Users = (await import('../models/Users.js')).default
    const origUser = await Users.find(Number(p.userId))
    const origName = actorNameOf(origUser) || `用户#${p.userId}`
    const markedData = { ...(p.data ?? {}), orig_to: { value: origName } }
    for (const ccId of cfg.cc_user_ids) {
      const n = Number(ccId)
      if (!Number.isFinite(n) || n === Number(p.userId)) continue
      await insertNotificationRow(
        { ...p, userId: n, data: markedData, content: `${p.content}（原收件人：${origName}）` },
        ccChannels,
      )
    }
  }
  return row
}

async function insertNotificationRow(p: CreateNotificationParams, channels: string[]): Promise<Notifications> {
  const now = new Date().toISOString()
  const row = await Notifications.create({
    user_id: p.userId,
    // 来源人（对话头像来源）：归一化——0/负数/非有限值一律按系统（null）落库
    actor_user_id: p.actorUserId != null && Number.isFinite(Number(p.actorUserId)) && Number(p.actorUserId) > 0
      ? Number(p.actorUserId)
      : null,
    team_id: p.teamId,
    notify_type: p.notifyType,
    title: p.title.slice(0, 100),
    content: p.content.slice(0, 500),
    page: p.page,
    data_json: p.data != null ? JSON.stringify(p.data) : null,
    channels: JSON.stringify(channels),
    // 必须显式赋值：canon 的 `default: []` **不产生 DB 级默认值**（knex 对 TEXT 列的 defaultTo
    // 在 MySQL 下不生成 DEFAULT 子句，实测 COLUMN_DEFAULT=null）→ 省略本列时 STRICT 模式报
    // ER_NO_DEFAULT_FOR_FIELD 1364。channels 同理（既有实现一直显式传值）。
    sent_channels: JSON.stringify([]),
    dispatch_status: 'pending',
    retry_count: 0,
    last_error: null,
    sent_at: null,
    read_at: null,
    created_at: now,
    updated_at: now,
  })
  return row
}

// ── 读接口 ───────────────────────────────────────────

/**
 * 本人通知分页列表 + 未读数。
 * 默认「未读优先 + id 倒序」（旧首页混排视图）；opts.order='time' 时纯 id 倒序
 * （分类内对话视图用——未读优先会把时间轴打乱，分类化改造）。
 * opts.notifyType 限定分类（notification.list 的 notify_type 入参）。
 */
export async function listNotifications(
  userId: number,
  page = 1,
  pageSize = 20,
  opts?: NotifyListOpts,
): Promise<NotifyListResult> {
  const p = Math.max(1, Number(page) || 1)
  const ps = Math.min(50, Math.max(1, Number(pageSize) || 20))
  const base = Notifications.query().where('user_id', userId)
  if (opts?.notifyType) base.where('notify_type', opts.notifyType)
  // 未读优先 + id 倒序：MySQL 排序键用 CASE（read_at IS NULL → 0 排前）；time 模式纯 id 倒序
  const orderQ = opts?.order === 'time'
    ? base.clone().orderBy('id', 'desc')
    : base.clone().orderByRaw('(read_at IS NULL) DESC').orderBy('id', 'desc')
  const [rows, totalRows, unreadRows] = await Promise.all([
    applyOffset(orderQ
      .select('id', 'notify_type', 'title', 'content', 'page', 'read_at', 'created_at', 'actor_user_id')
      .limit(ps), (p - 1) * ps),
    base.clone().count('* as total'),
    base.clone().whereNull('read_at').count('* as total'),
  ])
  const total = Number(totalRows[0]?.$extras?.total ?? 0)
  const unread = Number(unreadRows[0]?.$extras?.total ?? 0)
  // 来源人资料批量补齐（对话头像，方案）：一次 whereIn 独立 query + Map 合并
  //（notifications 无物理 FK、team_scoped=false 全局维度，「跨 team 全局数据独立 query」例外）
  const actorIds = [...new Set(rows.map((r) => Number(r.actor_user_id)).filter((n: number) => Number.isFinite(n) && n > 0))]
  const actors = actorIds.length
    ? await (await import('../models/Users.js')).default.query().whereIn('id', actorIds).select('id', 'nickname', 'display_name', 'avatar_url')
    : []
  const actorMap = new Map<number, { name: string | null; avatar: string | null }>(
    actors.map((u) => [Number(u.id), { name: u.display_name || u.nickname || null, avatar: u.avatar_url || null }]),
  )
  // 查询行实为 Lucid 模型（带 serialize()）；cast 只声明「select 列 = NotifyListItem 减两枚派生字段」
  const items = (rows as unknown as NotifyListRow[]).map((r) => {
    // ⚠️ 禁 spread Lucid model 实例（会复制 modelOptions/$attributes 内部结构，字段全丢）——
    // 先 serialize() 出 plain object 再补 actor 资料
    const plain = typeof r.serialize === 'function' ? r.serialize() : r
    const actor = plain.actor_user_id != null ? actorMap.get(Number(plain.actor_user_id)) : undefined
    return { ...plain, actor_name: actor?.name ?? null, actor_avatar_url: actor?.avatar ?? null }
  })
  return {
    items,
    total,
    unread,
    page: p,
    page_size: ps,
  }
}

/**
 * 分类会话聚合（通知中心分类化改造）：按 notify_type 分组，
 * 每组给 total / unread / 最后一条（id 最大者）摘要；按最后一条时间倒序排列。
 * 三查组合（GROUP BY 聚合 + last 详情），不用 raw CASE，量级=个人通知数，无性能问题。
 */
export async function getNotificationConversations(userId: number): Promise<NotifyConversation[]> {
  const base = Notifications.query().where('user_id', userId)
  const [groups, unreadGroups] = await Promise.all([
    base.clone().select('notify_type').count('* as total').max('id as last_id').groupBy('notify_type'),
    base.clone().whereNull('read_at').select('notify_type').count('* as unread').groupBy('notify_type'),
  ])
  const lastIds = groups.map((g) => Number(g.$extras?.last_id)).filter((n: number) => Number.isFinite(n) && n > 0)
  const lastRows = lastIds.length
    ? await Notifications.query().whereIn('id', lastIds).select('id', 'title', 'content', 'page', 'created_at')
    : []
  const lastMap = new Map<number, Notifications>(lastRows.map((r) => [Number(r.id), r]))
  const unreadMap = new Map<string, number>(
    unreadGroups.map((g) => [String(g.notify_type), Number(g.$extras?.unread ?? 0)]),
  )
  const convs: NotifyConversation[] = groups
    .map((g) => {
      const lastId = Number(g.$extras?.last_id)
      const last = lastMap.get(lastId)
      return {
        notify_type: String(g.notify_type),
        total: Number(g.$extras?.total ?? 0),
        unread: unreadMap.get(String(g.notify_type)) ?? 0,
        last_id: lastId,
        last_title: String(last?.title ?? ''),
        last_content: String(last?.content ?? ''),
        last_time: String(last?.created_at ?? ''),
        last_page: String(last?.page ?? ''),
      }
    })
    .sort((a, b) => b.last_id - a.last_id)
  return convs
}

/** 未读数 */
export async function unreadNotificationCount(userId: number): Promise<number> {
  const rows = await Notifications.query().where('user_id', userId).whereNull('read_at').count('* as total')
  return Number(rows[0]?.$extras?.total ?? 0)
}

/**
 * 标记已读：有 id 单条（须本人）；无 id 时全部已读，notifyType 限定范围则只清该分类
 * （分类内「全部已读」，分类化改造）；返回受影响行数
 */
export async function markNotificationsRead(
  userId: number,
  id?: number | null,
  notifyType?: string | null,
): Promise<number> {
  // read_at 经 query builder 直写 datetime 列（不经 Lucid prepare 归一化），
  // 必须 util.now() 东八区形态——'Z' 后缀在 STRICT_TRANS_TABLES 下报 1292（PITFALLS  同类）
  const nowStr = now()
  let q = Notifications.query().where('user_id', userId).whereNull('read_at')
  if (id != null) q = q.where('id', id)
  if (notifyType) q = q.where('notify_type', notifyType)
  const res = await q.update({ read_at: nowStr }) as unknown as number
  return Number(res ?? 0)
}

// ── 外发队列消费（cron 调用；聚合状态机） ─────────────

export interface DispatchResult {
  processed: number
  sent: number
  failed: number
  skipped: number
}

/**
 * 单行消费（PD-01-C）：`dispatchPendingNotifications` 循环体的整块逻辑抽成函数，
 * 判据与状态机一字未动——抽函数只为让「行与行」能并发。
 */
async function dispatchOneRow(row: Notifications, sender: ChannelSender, out: DispatchResult): Promise<void> {
  let channels: string[]
  try { channels = row.channels ? JSON.parse(row.channels) : [] } catch { channels = [] }

  if (!channels.length) {
    // 仅站内：立即终态，不重试不失败
    row.dispatch_status = 'skipped'
    row.updated_at = new Date().toISOString()
    await row.save()
    out.skipped += 1
    return
  }

  // 已成功外发的通道：本行若是上一轮失败后滞留 pending 的重试，
  //   这些通道**不得**重发——否则「A 通道已送达、B 通道失败」时下轮会把 A 再发一遍，
//   收件人收到重复骚扰（只有行级 dispatch_status 时，通道级成败不落库）。
  let sentChannels: string[]
  try { sentChannels = row.sent_channels ? JSON.parse(row.sent_channels) : [] } catch { sentChannels = [] }
  const sentSet = new Set(sentChannels)

  let allOk = true
  //  区分「确有一条发出去」与「全都不可发」。
//   只看 allOk（初值 true、skipped 不改它）会让全通道 skipped 时行终态记 sent，
  //   「发送记录」显示已发送而收件人零消息（飞书未配置 / 微信未订阅 / 未知通道均命中）。
  //  扩展 anySent 语义 = 「本行至少有一条通道处于已送达终态」，**含上一轮已送达的**——
  //   否则「A 上轮已发、B 本轮补发成功」会被误判为全 skipped（allOk=true 但 anySent=false）。
  let anySent = false
  let failMsg: string | null = null
  for (const ch of channels) {
    // 上一轮已成功送达 → 跳过，不重发（本缺陷的修复点）
    if (sentSet.has(ch)) { anySent = true; continue }

    // sender 侧（defaultSender）会把供应商真回传的原因直接写进 row.last_error；
    // 记下调用前的值，用于识别「本轮新写入的原因」——它比下面的裸串兜底信息量大得多（含 errcode）。
    const lastErrorBefore = row.last_error
    let res: ChannelOutcome
    try {
      res = await sender(row, ch)
    } catch (e) {
      res = 'failed'
      failMsg = e instanceof Error ? e.message : String(e)
    }
    // 三态：sent/true = 成功；skipped = 通道不可发（不计失败、不重试）；failed/false = 可重试失败
    if (res === true || res === 'sent') { anySent = true; sentSet.add(ch); continue }
    if (res === 'skipped') continue
    allOk = false
    if (!failMsg) {
      const supplierReason = row.last_error && row.last_error !== lastErrorBefore ? row.last_error : null
      failMsg = supplierReason ?? `${ch} 通道发送失败`
    }
  }

  // 写回通道级终态——下轮重试据此只补发未发/失败通道
  row.sent_channels = JSON.stringify([...sentSet])

  const now = new Date().toISOString()
  if (allOk && anySent) {
    row.dispatch_status = 'sent'
    row.sent_at = now
    out.sent += 1
  } else if (allOk) {
    // 无失败但一条都没发出（channels 非空、全部 skipped）→ 记 skipped，不写 sent_at
    row.dispatch_status = 'skipped'
    out.skipped += 1
  } else {
    row.retry_count = Number(row.retry_count ?? 0) + 1
    row.last_error = maskSensitive(failMsg)
    if (row.retry_count >= 3) {
      row.dispatch_status = 'failed'
      out.failed += 1
    } else {
      // 未达重试上限 → 退回 pending 让下一轮重试。这里必须走 query builder 而不是靠下面的
      // `row.save()`：实例是**认领前**加载的，`$original` 里存的就是 pending，把属性再赋回
      // pending 不算脏列 → save() 生成的 UPDATE 不带 dispatch_status → 库里的 sending
      // 只能等租约超时才复位，重试平白慢 10 分钟，且发送记录这期间显示「外发中」（假的）。
      row.dispatch_status = 'pending'
      await releaseSending({ id: row.id })
    }
  }
  row.updated_at = now
  await row.save()
}

/**
 * 行并发上限（PD-01-C）。取 4 的理由：单轮 50 行、外发是纯 IO（飞书 webhook 一次约百毫秒级），
 * 4 路并发把一轮墙钟压到约 1/4，同时不把第三方网关打出突发限流；且**只在行级**并发——
 * `defaultSender` 会就地改 `row.last_error`（上面的 lastErrorBefore 比较依赖它），
 * 同一行内并发通道会把那条判据踩坏，故通道循环保持串行。
 */
const DISPATCH_ROW_CONCURRENCY = 4

/**
 * 认领租约窗口（OD-09-A）：一行从认领到落终态的最坏墙钟＝通道数 × 单通道 10s 超时（个位分钟），
 * 取 10 分钟留 20 倍余量。仍停在 sending 且超过该窗口的行，只可能是认领它的进程已经不在
 * ⇒ 复位回 pending 让下一轮重发。窗口若小于真实最坏墙钟，就会把**还在发**的行抢回来重发，
 * 所以这个数是「宁可慢一步复位、不可早一步抢」。
 */
const DISPATCH_CLAIM_TIMEOUT_MINUTES = 10

/**
 * 行级认领（CAS）：把 pending 改成 sending，只有命中 1 行的那一轮拿到这行。
 * 零新列——认领标记用既有 `dispatch_status` 的 sending 态，租约时钟用既有 `updated_at`，
 * 故这一步不命中 `database/schema` 冻结层（该列在 DB 层是 varchar，取值面由 canon 枚举在应用层执法）。
 * `lock: true` 只防同一实例内重叠执行，防不住蓝绿切换期并存的两台进程 ⇒ 认领是第二道闸。
 */
async function claimRowForDispatch(rowId: number): Promise<boolean> {
  const result = await Notifications.query()
    .where('id', rowId)
    .where('dispatch_status', 'pending')
    .update({ dispatch_status: 'sending' })
  return affectedRows(result) === 1
}

/**
 * 把 sending 退回 pending —— 两个触发面合一（同一条 UPDATE，既少一处写、也少一份会漂移的副本）：
 *   ① `{ id }`＝本轮认领的行**可重试失败**，立刻退回让下一轮就取到。带 `sending` 前态条件是守卫：
 *      若这行已被 ② 复位并被别人重新认领，本轮不得再把它改回 pending（那会把对方正在发的行发成双份）；
 *   ② `{ olderThanMinutes }`＝每轮开局复位**崩溃遗留**的悬挂认领。时钟用 DB 侧 `NOW()` 比较，
 *      与认领时 MySQL `ON UPDATE CURRENT_TIMESTAMP` 写下的 `updated_at` 同源，避开应用侧时区与序列化差异。
 */
async function releaseSending(target: { id: number } | { olderThanMinutes: number }): Promise<number> {
  let q = Notifications.query().where('dispatch_status', 'sending')
  if ('id' in target) q = q.where('id', target.id)
  else q = q.whereRaw('`updated_at` < NOW() - INTERVAL ? MINUTE', [target.olderThanMinutes])
  return affectedRows(await q.update({ dispatch_status: 'pending' }))
}

/** 逐条消费 pending：先复位超窗的悬挂认领，再逐行 CAS 认领后按 channels 能发全发；聚合状态机见文件头注释 */
export async function dispatchPendingNotifications(
  limit = 50,
  sender: ChannelSender = defaultSender,
): Promise<DispatchResult> {
  const reclaimed = await releaseSending({ olderThanMinutes: DISPATCH_CLAIM_TIMEOUT_MINUTES })
  if (reclaimed > 0) {
    logger.warn(`[notify_dispatch] 复位 ${reclaimed} 条超窗悬挂认领（sending → pending）`)
  }

  const rows = await Notifications.query()
    .where('dispatch_status', 'pending')
    .orderBy('id', 'asc')
    .limit(Math.min(limit, 200))

  const out: DispatchResult = { processed: 0, sent: 0, failed: 0, skipped: 0 }
  // 行级并发：各行是独立实例、各自 `save()`，计数在 JS 单线程内 await 后自增 ⇒ 无竞态。
  // 取行顺序仍按 id asc（队列 shift），但**送达顺序不再等于 id 顺序**——通知之间无先后依赖，
  // 端上按 created_at 渲染，不依赖外发次序。
  const queue = [...rows]
  const workerCount = Math.min(DISPATCH_ROW_CONCURRENCY, queue.length)
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      for (;;) {
        const row = queue.shift()
        if (!row) return
        // 认领失败＝另一轮/另一进程已拿走这行，跳过且不计入 processed（本轮没碰它）
        if (!(await claimRowForDispatch(row.id))) continue
        out.processed += 1
        await dispatchOneRow(row, sender, out)
      }
    }),
  )

  if (out.processed > 0) {
    logger.info(`[notify_dispatch] 消费 ${out.processed} 条：sent=${out.sent} failed=${out.failed} skipped=${out.skipped}`)
  }
  return out
}

/** 脱敏：剔除 URL/密钥类敏感串（webhook_url / token / password / secret） */
function maskSensitive(msg: string | null): string | null {
  if (!msg) return null
  const masked = msg
    .replace(/https?:\/\/[^\s]+/g, '***redacted***')
    .replace(/(token|secret|password|key)\s*[=:]\s*\S+/gi, '$1=***')
  return masked.slice(0, 500)
}