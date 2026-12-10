// app/services/lib/FollowEvents.ts — 评论 / 进度事实的发射闸门
// 两个坑收在一处，发射方只调一行：
//   ① **必须在事务提交后调用**：v7 emitter 基于 @poppinss/events，`await emit` 会 await 全部
//      listener，放事务内等于把通知 IO 塞进事务；更糟的是回滚后通知已经飞出去了。
//   ② **非 HTTP 进程要惰性保底注册**：cron / 进程内直调不走 start/events.ts preload 链，
//      listener 不在场时 emit 是静默空转（先例：原 task_escalate.task 调 registerPointsListener，
// 动态 import 而非静态：FollowNotifyListener → NotifyRecipients → TaskService/LeaveService/…
//   FollowService 的反向依赖链随该文件删除消散，此处保留动态 import 形态不动）。
import emitter from '@adonisjs/core/services/emitter'
import type { CommentAddedPayload, EntityProgressPayload } from '../../../start/events.js'

export async function ensureFollowListener(): Promise<void> {
  const mod = await import('../../listeners/FollowNotifyListener.js')
  mod.registerFollowNotifyListener()
}

/** 新评论事实（CommentsService.addComment 落库 + audit 之后调用） */
export async function emitCommentAdded(payload: CommentAddedPayload): Promise<void> {
  await ensureFollowListener()
  await emitter.emit('comment:added', payload)
}

/** 进度事实（跟进 / 关单重开 / 任务核验，均在事务外调用） */
export async function emitEntityProgress(payload: EntityProgressPayload): Promise<void> {
  await ensureFollowListener()
  await emitter.emit('entity:progress', payload)
}
