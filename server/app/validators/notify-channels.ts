// validators/notify-channels.ts — 通知通道域入参 schema（P2 类型契约）
// 对齐 NotifyChannelsController 实际消费键：
//   save: user_id + webhook_url 必填；channel_type/is_primary/scope/status/id(更新) 可选
//   del/toggle: id 必填
//   list/testSend 无入参（testSend 已绑定）
// ⚠️ schema 主体仅作**类型契约**（action-contract.d.ts 的 in 精确化）；notifyIdSchema 已由
//    NotifyChannelsController.ts:81/95 接线校验 del/toggle 两腿。
import vine from '@vinejs/vine'

export const notifySaveSchema = vine.object({
  user_id: vine.number().optional(),
  id: vine.any().optional(),
  channel_type: vine.string().trim().optional(),
  webhook_url: vine.string().trim().optional(),
  is_primary: vine.boolean().optional(),
  scope: vine.string().trim().optional(),
  status: vine.string().trim().optional(),
})
export const notifySaveMessages = {} as const

export const notifyIdSchema = vine.object({
  id: vine.any().optional(),
})
export const notifyIdMessages = {} as const

// notify_channel.list：无入参（返回当前用户全部通道）
export const notifyListSchema = vine.object({})

export const NOTIFY_CHANNELS_ACTIONS = {
  'notify_channel.list': notifyListSchema,
  'notify_channel.save': notifySaveSchema,
  'notify_channel.del': notifyIdSchema,
  'notify_channel.toggle': notifyIdSchema,
} as const