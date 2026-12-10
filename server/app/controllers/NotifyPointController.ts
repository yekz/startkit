// NotifyPointController.ts — notify_point.* 通知点级配置（全局资产，老板专属）
// 权限：auth:['user'] 注册到 ACTION_META，handler 内 assertAnyTeamOwner（判据＝成员表 role=owner＋active，单源 owner-guard）
// 场景：老板在后台「通知中心」页配置每个通知点 启停 / 是否外发 / 外发抄送人
import type { HttpContext } from '@adonisjs/core/http'
import { NotificationPointConfigs, qNotificationPointConfigs } from '../services/lib/model-access.js'
import { VALUES, DESC } from '../canon-enums.generated.js'
import { getPointConfigs, resetPointConfigCache, DEFAULT_WECHAT_RATE_LIMIT_SECONDS } from '../services/notification.js'
import { actionBody } from '../api/action-body.js'
import { assertAnyTeamOwner } from '../services/lib/owner-guard.js'
import { NotifyPointConfigTransformer } from '../transformers/notify-point.js'
import { audit } from '../services/audit.js'
import { auditSnapshot } from '../services/lib/audit-snapshot.js'

type Actor = { id: number; openid: string }


/** 通知点全集（canon notification_type 枚举顺序，单一事实源） */
const POINT_TYPES: string[] = VALUES.notification_type ?? []

// list — 全部通知点 + 当前配置（无配置行合成默认：启用 + 外发 + 无抄送 + 微信限流 180s）
export async function list(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '通知中心配置仅老板可用')
  const cfgMap = await getPointConfigs(true)
  const data = POINT_TYPES.map((t) => {
    const cfg = cfgMap[t]
    return {
      notify_type: t,
      label: DESC.notification_type?.[t] ?? t,
      enabled: cfg ? cfg.enabled : true,
      external: cfg ? cfg.external : true,
      cc_user_ids: cfg ? cfg.cc_user_ids : [],
      wechat_rate_limit_seconds: cfg ? cfg.wechat_rate_limit_seconds : DEFAULT_WECHAT_RATE_LIMIT_SECONDS,
    }
  })
  return ctx.response.json({ code: 0, msg: 'ok', data })
}

// save — upsert 单点配置（notify_type 唯一）
export async function save(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '通知中心配置仅老板可用')
  const body = actionBody(ctx.request)
  const notifyType = String(body.notify_type || '')
  if (!POINT_TYPES.includes(notifyType)) {
    return ctx.response.json({ code: 400, msg: '未知通知点 notify_type', data: null })
  }
  const enabled = body.enabled !== false
  const external = body.external !== false
  let ccUserIds: number[] = []
  if (body.cc_user_ids != null) {
    if (!Array.isArray(body.cc_user_ids)) {
      return ctx.response.json({ code: 400, msg: 'cc_user_ids 必须是数组', data: null })
    }
    ccUserIds = (body.cc_user_ids as unknown[])
      .map((x) => Number(x))
      .filter((n) => Number.isFinite(n))
  }
  const ccJson = JSON.stringify([...new Set(ccUserIds)])
  // 微信限流窗口（秒）：0 = 不限流；未传 = 保留库中现值 / 新建落懒默认 180
  let rateLimit = DEFAULT_WECHAT_RATE_LIMIT_SECONDS
  if (body.wechat_rate_limit_seconds != null) {
    const n = Number(body.wechat_rate_limit_seconds)
    if (!Number.isFinite(n) || n < 0) {
      return ctx.response.json({ code: 400, msg: 'wechat_rate_limit_seconds 须为非负数字', data: null })
    }
    rateLimit = Math.floor(n)
  }
  let row = await qNotificationPointConfigs().where('notify_type', notifyType).first()
  let before: Record<string, unknown> | null = null
  if (row) {
    before = auditSnapshot(row)
    row.enabled = enabled
    row.external = external
    row.cc_user_ids = ccJson
    if (body.wechat_rate_limit_seconds != null) row.wechat_rate_limit_seconds = rateLimit
    await row.save()
  } else {
    row = await NotificationPointConfigs.create({
      notify_type: notifyType,
      enabled,
      external,
      cc_user_ids: ccJson,
      wechat_rate_limit_seconds: rateLimit,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    })
  }
  // 缓存失效：下次 createNotification 即读到新配置
  resetPointConfigCache()
  // notification_point_configs 无凭据列（notify_type／enabled／external／cc_user_ids／限流秒数／时间列），快照原样入审计。
  await audit({ user_id: ctx.auth_user.id }, 'notify_point.save', 'notification_point_configs', row.id, before, auditSnapshot(row))
  // 出网走 transformers/notify-point.ts 显式白名单（8 键＝serialize 全列，cc_user_ids 仍为 JSON 串原样），禁直吐模型实例。
  return ctx.response.json({ code: 0, msg: 'ok', data: NotifyPointConfigTransformer.item(row) })
}
