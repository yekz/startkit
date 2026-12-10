// app/services/lib/follow-status-phrase.ts — 单据状态的中文短语（微信 phrase 槽的取值腿，新增）
//
// 职责：把「关注域 + 状态原值」翻成 canon 状态枚举的中文标签，作为关注扇出两点
//   （comment_added / entity_progress）载荷里的 `status_phrase` 语义键，供「单据关注动态提醒」
//   模板的 phrase1 槽与飞书卡片同键渲染。
// 边界（本函数只管取值，不管长度）：微信 phrase 槽只收「纯汉字 ≤5 字」，超长与含非汉字的
//   拒发由通道出口 server/app/services/wechat.ts::buildTemplateData 兜住（不合法即整槽不传）。
//   站内正文与飞书卡片要的是完整中文，禁在这里预截断。
// 枚举名映射单源＝本文件的 STATUS_ENUM：进度文案（FollowNotifyListener::progressText）与状态短语
//   （resolveEntityAnchor）共用同一张表，禁在两处各抄一份「域 → 枚举名」清单。
// ⚠️ **本件不属于 follow 域**（只是文件名里带 follow）＝后续删域批**不得按名删**：它把「域 → canon
//   状态枚举中文」翻给微信 `phrase1` 槽与飞书卡片用（保留面＝通知域），与 `entity_follows` 表零依赖。
import { DESC } from '../../canon-enums.generated.js'
import type { FollowEntityType } from './NotifyRecipients.js'

/** 关注域 → canon 状态枚举名（canon.d/data.enums.yaml 的枚举键） */
export const STATUS_ENUM: Record<FollowEntityType, string> = {
  task: 'task_instance_status',
}

/**
 * 状态原值 → 枚举中文标签。查不到（枚举无该值 / 该值无中文 desc）落**空串**，
 * 由调用方按「该槽不传」处理——禁把英文枚举值（pending / approved）当人话塞进真人通知。
 */
export function statusPhrase(entityType: FollowEntityType, rawStatus: unknown): string {
  const table = DESC[STATUS_ENUM[entityType]] ?? {}
  return table[String(rawStatus ?? '')] ?? ''
}
