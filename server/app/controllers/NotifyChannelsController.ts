// NotifyChannelsController.ts — notify_channel.* 通知通道配置（全局资产，老板专属）
// 权限：auth:['user'] 注册到 ACTION_META，handler 内 assertAnyTeamOwner（判据＝成员表 role=owner＋active，单源 owner-guard）
// 场景：老板配全局飞书 webhook 通道，notify 网关 fallback 用
import type { HttpContext } from '@adonisjs/core/http'
import { NotifyChannels, qNotifyChannels } from '../services/lib/model-access.js'
import { actionBody } from '../api/action-body.js'
import { NotifyChannelTransformer } from '../transformers/notify-channel.js'
import { assertAnyTeamOwner } from '../services/lib/owner-guard.js'
import { audit } from '../services/audit.js'
import { auditSnapshot } from '../services/lib/audit-snapshot.js'
import { validateSchema } from '../validators/validate.js'
import { notifyIdMessages, notifyIdSchema } from '../validators/notify-channels.js'

type Actor = { id: number; openid: string }

// 审计快照的凭据列清单：notify_channels 唯一含凭据的列 = `webhook_url`
//（飞书群机器人 hook token 内嵌在 URL 末段）。脱敏算法与「只改副本不回写实例」的口径
// 在单源件 `services/lib/audit-snapshot.ts`（末段折成 `***redacted***`，前缀结构保留供人核对
// 通道归属）；其余列（channel_type／scope／status／is_primary／user_id／时间列）非凭据，原样入快照。
const CREDENTIAL_COLUMNS = ['webhook_url'] as const
/** save 落库载荷：键集合固定，按键声明定型（body 值在边界处 as 收窄，零运行时改动） */
type ChannelPayload = {
  user_id: number
  channel_type: string
  webhook_url: string
  is_primary: boolean
  scope: string | null
  status: string
}


// list — 全部通道（带 user 关联名）
export async function list(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '通知通道配置仅老板可用')
  const rows = await qNotifyChannels().preload('user', (q) => q.select('id', 'display_name', 'nickname', 'phone')).orderBy('id', 'desc').exec()
  // 白名单投影出网：user 关系对象拍平成单键 user_display_name（display_name→nickname→phone
  // 取首个非空，皆空为 null；「未知用户」文案归渲染端）；webhook_url 保留出网——编辑弹窗
  // （NotifyChannelsView.vue）要靠它回填原值才能保存，前端只做掩码展示。
  return ctx.response.json({ code: 0, msg: 'ok', data: NotifyChannelTransformer.collection(rows) })
}

// save — 新增 / 更新（有 id 即更新；做简单字段校验）
export async function save(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '通知通道配置仅老板可用')
  const body = actionBody(ctx.request)
  const payload: ChannelPayload = {
    user_id: Number(body.user_id),
    channel_type: body.channel_type as string || 'feishu',
    webhook_url: String(body.webhook_url || '').trim(),
    is_primary: !!body.is_primary,
    scope: body.scope as string | null || null,
    status: body.status as string || 'active',
  }
  if (!payload.user_id || !payload.webhook_url) {
    return ctx.response.json({ code: 400, msg: 'user_id 和 webhook_url 必填', data: null })
  }
  // 校验 webhook_url 格式（feishu 必须是 https://open.feishu.cn/open-apis/bot/v2/hook/ 前缀）
  if (payload.channel_type === 'feishu' && !payload.webhook_url.startsWith('https://open.feishu.cn/')) {
    return ctx.response.json({ code: 400, msg: '飞书 webhook_url 必须以 https://open.feishu.cn/ 开头', data: null })
  }
  let row: NotifyChannels | null
  let before: Record<string, unknown> | null = null
  if (body.id) {
    row = await NotifyChannels.find(Number(body.id))
    if (!row) return ctx.response.json({ code: 404, msg: '通道不存在', data: null })
    before = auditSnapshot(row, CREDENTIAL_COLUMNS)
    Object.assign(row, payload)
    await row.save()
  } else {
    row = await NotifyChannels.create(payload)
  }
  await audit({ user_id: ctx.auth_user.id }, 'notify_channel.save', 'notify_channels', row.id, before, auditSnapshot(row, CREDENTIAL_COLUMNS))
  return ctx.response.json({ code: 0, msg: 'ok', data: NotifyChannelTransformer.item(row) })
}

// del — 软删（实际硬删，notify_channels 是轻量配置表）
export async function del(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '通知通道配置仅老板可用')
  const body = actionBody(ctx.request)
  // 契约接线：本 action 的 schema 在此有运行期消费方（对象载荷下全放行，非对象载荷 400）
  await validateSchema(notifyIdSchema, body, notifyIdMessages)
  const row = await NotifyChannels.find(Number(body.id))
  if (!row) return ctx.response.json({ code: 404, msg: '通道不存在', data: null })
  const before = auditSnapshot(row, CREDENTIAL_COLUMNS)
  await row.delete()
  await audit({ user_id: ctx.auth_user.id }, 'notify_channel.del', 'notify_channels', row.id, before, null)
  return ctx.response.json({ code: 0, msg: 'ok', data: null })
}

// toggle — 切换 active/disabled
export async function toggle(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '通知通道配置仅老板可用')
  const body = actionBody(ctx.request)
  // 契约接线：本 action 的 schema 在此有运行期消费方（对象载荷下全放行，非对象载荷 400）
  await validateSchema(notifyIdSchema, body, notifyIdMessages)
  const row = await NotifyChannels.find(Number(body.id))
  if (!row) return ctx.response.json({ code: 404, msg: '通道不存在', data: null })
  const before = auditSnapshot(row, CREDENTIAL_COLUMNS)
  row.status = row.status === 'active' ? 'disabled' : 'active'
  await row.save()
  await audit({ user_id: ctx.auth_user.id }, 'notify_channel.toggle', 'notify_channels', row.id, before, auditSnapshot(row, CREDENTIAL_COLUMNS))
  return ctx.response.json({ code: 0, msg: 'ok', data: NotifyChannelTransformer.item(row) })
}

// testSend — 发送测试消息验证通道存活
export async function testSend(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '通知通道配置仅老板可用')
  const body = actionBody(ctx.request)
  const row = await NotifyChannels.find(Number(body.id))
  if (!row) return ctx.response.json({ code: 404, msg: '通道不存在', data: null })
  // 复用 notify.ts 的 webhook 发送能力
  const notify = await import('../services/notify.js')
  const ok = await notify.sendToOne(row.user_id, 'approval_remind', '', {
    thing1: { value: '飞书通道测试消息' },
    thing2: { value: '如果收到说明通道正常工作' },
  })
  return ctx.response.json({ code: 0, msg: ok ? '发送成功，请到飞书查看' : '发送失败，请检查 webhook URL', data: { sent: ok } })
}
