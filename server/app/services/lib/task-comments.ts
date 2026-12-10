// app/services/lib/task-comments.ts — 任务域评论读写腿（module_type='task'）
//
// 从 TaskService 拆出（巨型文件行数棘轮 `test_architecture.py::test_file_size_ratchets` 口径＝
// DP-01 God class 只减不增、新内容落新文件，承 lib/task-lists.ts 先例）。
// 依赖方向单向：本模块 import TaskService 取主单查找与可见性门禁，TaskService 不 import 本档（无环）；
// 消费方只有 TasksController 的 commentAdd／commentList 两枚 handler。
import { err, type Actor } from '../util.js'
import { canViewInstance, getInstance } from '../TaskService.js'

/**
 * 新增评论（旧端 lib/tasks/comment.js:17）
 * —— 先 getInstance（缺 ID 400 / 不存在 404）再 canViewInstance（403），最后才校验内容。
 * module_type='task', module_id=task_instances.id
* 读写收归统一 CommentsService（门禁与主单查找保留原业务逻辑）。
 */
export async function addComment(teamId: number, taskId: unknown, content: string, replyTo: number | null, actor: Actor, images: string[] = []) {
  const inst = await getInstance(teamId, taskId)
  if (!(await canViewInstance(actor, teamId, inst))) throw err.forbidden('无权查看该任务')
  const { addComment: addCtxComment } = await import('../CommentsService.js')
  return addCtxComment({
    moduleType: 'task',
    moduleId: inst.id,
    teamId,
    actor,
    content,
    images,
    replyTo,
    assertAllowed: async () => {
      //  图片方案：必填约束由「content 非空」放宽为「文字与图片至少一项」
      if (!content?.trim() && !images.length) throw err.badRequest('评论内容与图片至少填写一项')
    },
    audit: { action: 'task.comment.add', actor },
  })
}

/**
 * 评论列表（旧端 comment.js:51 —— 同样走 canViewInstance 门禁，返回 { comments }）
* 读写收归统一 CommentsService。
 */
export async function listComments(teamId: number, taskId: unknown, actor?: Actor) {
  const inst = await getInstance(teamId, taskId)
  if (actor && !(await canViewInstance(actor, teamId, inst))) throw err.forbidden('无权查看该任务')
  const { listComments: listCtxComments } = await import('../CommentsService.js')
  return listCtxComments({
    moduleType: 'task',
    moduleId: inst.id,
    teamId,
  })
}
