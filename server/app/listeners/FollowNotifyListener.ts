// app/listeners/FollowNotifyListener.ts — 评论 / 进度事实 → 角色人通知
// 方案：docs/方案/-单据关注列表与进度通知方案.md §五
//
// 定位（依赖倒置，对齐 StockNotifyListener）：
//   - 发射方（CommentsService / TaskService）在**事务提交后**emit 纯事实，
//     对「谁收通知、走哪条通道」零感知；
//   - 本 listener 是唯一消费方：把事实翻成站内通知，收件人 = 角色人 − 操作人本人。
//
// 与 NotifyListener 的分工（审批结果事件）：NotifyListener 发的是**被动义务人**
//   （申请人 / 链上审批人）；本 listener 只处理评论 / 进度两类事实（审批结果不在本处）。
//
//   收件人口径由「角色人 ∪ 关注人 − 操作人」收窄为「角色人 − 操作人」。
//
// ⚠️ **本件不属于 follow 域**（只是名字里带 Follow）＝后续删域批**不得按名删**：它现在只消费
//   `comment:added`／`entity:progress` 两类事实（emit 方＝CommentsService／TaskService，均保留域），
//   与 `entity_follows` 表、`follow.*` action、task 域关注人名单**零依赖**（全仓 grep `entity_follows`
//   本件 0 命中）。判归属读实现不读名字＝想删它请先读本头注与 `NotifyRecipients` 的收件人口径。
//
// 尽力而为：主链路已 commit，通知失败只记日志，绝不上抛（同 StockNotifyListener 口径）。
import logger from '@adonisjs/core/services/logger'
import emitter from '@adonisjs/core/services/emitter'
import Users from '../models/Users.js'
import Members from '../models/Members.js'
import { createNotification } from '../services/notification.js'
import {
  resolveNotifyRecipients,
  type FollowEntityType,
} from '../services/lib/NotifyRecipients.js'
import { STATUS_ENUM } from '../services/lib/follow-status-phrase.js'
import { DESC } from '../canon-enums.generated.js'
import type {
  CommentAddedPayload,
  EntityProgressPayload,
} from '../../start/events.js'

let _registered = false

/** 幂等注册：start/events.ts 主进程启动调用；各 emit 方（含 cron / 进程内直调）emit 前保底调用 */
export function registerFollowNotifyListener(): void {
  if (_registered) return
  emitter.on('comment:added', (payload: CommentAddedPayload) => new FollowNotifyListener().handleComment(payload))
  emitter.on('entity:progress', (payload: EntityProgressPayload) => new FollowNotifyListener().handleProgress(payload))
  //   审批结果的义务人通知由 NotifyListener 覆盖，不受影响。
  _registered = true
}

/**
 * 操作人展示名（查不到 → 「同事」，禁落「用户#id」这类系统口吻到真人通知正文）。
 *
 * 取序：先 `members` 再 `users`。
 *   · 人员列（`comments.user_id` / `notifications.actor_user_id` 等）的取值域是 **members.id**，
 *     且展示名本身就长在成员行上（每租户一份，生产建席位时从锚身份行复制）——查 members 才是正解。
 *   · `users` 腿只作兜底：历史载荷、或平台侧无席位者仍可能带 `users.id` 过来，
 *     缺了这层兜底会把名字整段降级成「同事」。
 */
async function resolveName(userId: number): Promise<string> {
  if (!userId || userId <= 0) return '系统'
  try {
    const m = await Members.find(userId)
    if (m) return m.display_name || m.nickname || '同事'
    const u = await Users.find(userId)
    return u ? u.display_name || u.nickname || '同事' : '同事'
  } catch (e) {
    logger.warn({ err: e, userId }, '[FollowNotifyListener] 操作人姓名解析失败（文案降级）')
    return '同事'
  }
}

/**
 * 站内 / 外发跳转目标页。
 * 字面量须落在 miniprogram/app.json 已注册路由内——守卫 tests/test_notify_page_route_guard.py 同口径。
 */
function pageOf(entityType: FollowEntityType, entityId: number, teamId: number): string {
  switch (entityType) {
    case 'task':
      return `pages/task-detail/index?instance_id=${entityId}&team_id=${teamId}`
    default:
      return `pages/approval/detail?kind=${entityType}&id=${entityId}&team_id=${teamId}`
  }
}

export class FollowNotifyListener {
  /** 新评论：发「角色人 − 评论人」（原「评论人自动进关注列表」腿随 follow 域删除移除） */
  async handleComment(payload: CommentAddedPayload): Promise<void> {
    try {
      const { moduleType: entityType, moduleId: entityId, actorId } = payload
      const r = await resolveNotifyRecipients(entityType, entityId, actorId)
      if (!r || !r.userIds.length) return
      const actorName = await resolveName(actorId)
      const excerpt = (payload.excerpt || '').slice(0, 60)
      const page = pageOf(entityType, entityId, r.teamId)
      for (const userId of r.userIds) {
        await createNotification({
          userId,
          teamId: r.teamId,
          notifyType: 'comment_added',
          actorUserId: actorId,
          title: `新评论 · ${r.subject}`,
          content: `${actorName} 在「${r.subject}」评论：${excerpt || '（图片）'}`,
          page,
          data: {
            biz: { value: r.subject },
            actor: { value: actorName },
            note: { value: excerpt || '（图片）' },
            // 单据状态（微信「单据关注动态提醒」phrase1 槽）：评论不改变状态，发的是**主单当前态**。
            status_phrase: { value: r.statusPhrase },
          },
          channels: ['feishu', 'wechat'],
        })
      }
    } catch (e) {
      logger.error({ err: e, moduleType: payload?.moduleType, moduleId: payload?.moduleId }, '[FollowNotifyListener] 评论通知扇出失败')
    }
  }

  /** 进度更新（跟进 / 关单重开 / 任务核验）：发「角色人 − 操作人」（原自动关注腿已移除） */
  async handleProgress(payload: EntityProgressPayload): Promise<void> {
    try {
      const { entityType, entityId, actorId } = payload
      const r = await resolveNotifyRecipients(entityType, entityId, actorId)
      if (!r || !r.userIds.length) return
      const actorName = await resolveName(actorId)
      const detail = progressText(payload)
      const page = pageOf(entityType, entityId, r.teamId)
      for (const userId of r.userIds) {
        await createNotification({
          userId,
          teamId: r.teamId,
          notifyType: 'entity_progress',
          actorUserId: actorId,
          title: `进度更新 · ${r.subject}`,
          content: `${actorName} ${detail}（${r.subject}）`,
          page,
          data: {
            biz: { value: r.subject },
            actor: { value: actorName },
            thing2: { value: detail.slice(0, 30) },
            // 主单当前态中文（事件在事务提交后发，此处即变更后的状态；微信 phrase1 槽）
            status_phrase: { value: r.statusPhrase },
          },
          channels: ['feishu', 'wechat'],
        })
      }
    } catch (e) {
      logger.error({ err: e, entityType: payload?.entityType, entityId: payload?.entityId }, '[FollowNotifyListener] 进度通知扇出失败')
    }
  }

}

/** 进度事实 → 一句人话（跟进带正文摘要，状态流转带前后态中文，核验点明结果）。状态枚举名单源见 services/lib/follow-status-phrase.ts */
function progressText(payload: EntityProgressPayload): string {
  const { kind, from_status: from, to_status: to, excerpt } = payload
  if (kind === 'followup') return `新增跟进：${(excerpt || '').slice(0, 60) || '（图片）'}`
  const table = DESC[STATUS_ENUM[payload.entityType]] ?? {}
  const toCn = table[to ?? ''] ?? to ?? ''
  if (kind === 'verify') return `核验结果：${toCn}`
  const fromCn = table[from ?? ''] ?? from ?? ''
  return `状态变更：${fromCn} → ${toCn}`
}
