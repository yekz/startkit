// CommentsService.ts — 多态评论统一服务（新增，收编四域散乱 Comments 直操作）
// 背景：task/expense/leave/swap 原各自直接操作 Comments 模型（截断/返回/audit 口径不一），
// 设计原则：
//   1. 门禁不上移 —— 各域语义不同（canViewInstance / 参与者∪审批人 / 可见店），
//      由调用方传入 assertAllowed 谓词，服务内不重复查主单；
//   2. 行为等价收编 —— add 返回 { comment_id, comment: CommentDTO }、list 返回 { comments: CommentDTO[] }，
//      各 controller/service 在原函数签名处包装，HTTP 契约与 service 签名零破坏；
//   3. 统一口径 —— content→trim→slice(0,500) + images→净化→≤6，**二者至少一项非空**（图片方案）；
//      list 一律 preload('user') + orderBy created_at asc + 200 行硬上限 + user_name 输出；
//   4. audit 可选 —— 各域沿用原动作名（task.comment.add / schedule.swap.comment.add ...），
//      不新增不删除。
import Comments from '../models/Comments.js'
import { err, now } from './util.js'
import { audit } from './audit.js'
import type { Actor } from './util.js'
import { CommentTransformer, type CommentDTO } from '../transformers/comment.js'
import { emitCommentAdded } from './lib/FollowEvents.js'
import { assertUploadRefs } from './lib/upload-refs.js'
import { CAP } from './lib/limits.js'

// 评论模块口径（canon `module_type`）只剩 `task`。
export type CommentModuleType = 'task'

export interface AddCommentOpts {
  /** 多态目标类型（comments.module_type 口径，与 canon module_type 枚举一致） */
  moduleType: CommentModuleType
  moduleId: number
  teamId: number
  /** 提交人；name 仅作 audit 上下文的友好兜底（user_name 展示一律走 preload('user')） */
  actor: Actor
  content: string
  /** 评论图片（/uploads/... 相对路径数组，≤6）；与 content 至少一项非空 */
  images?: string[] | null
  replyTo?: string | number | null
  /** 域门禁谓词（各域自带：canViewInstance / 参与者∪审批人 / 可见店），不传则放行 */
  assertAllowed?: () => Promise<void>
  /** 可选留痕：action 沿用各域原动作名，actor 沿用各域原 audit ctx */
  audit?: { action: string; actor: unknown }
}

export interface ListCommentsOpts {
  moduleType: CommentModuleType
  moduleId: number
  teamId: number
  assertAllowed?: () => Promise<void>
}

const CONTENT_MAX = 500
const IMAGES_MAX = 6

/** 评论图片净化：≤IMAGES_MAX 张，且每张都必须是「指向服务器上真实文件」的引用（入库闸单源 lib/upload-refs） */
function normalizeImages(raw: unknown): string[] {
  return assertUploadRefs('评论图片', raw, IMAGES_MAX)
}

/**
 * 新增评论（统一入口）。返回 { comment_id, comment: CommentDTO }。
 * 门禁：调用方负责 find 主单 + assertAllowed（本服务不重复查询主表）。
 * 必填约束（图片方案）：文字与图片至少一项；纯图片评论 content 落空串（列保持 NOT NULL）。
 */
export async function addComment(opts: AddCommentOpts): Promise<{ comment_id: number; comment: CommentDTO }> {
  const { moduleType, moduleId, teamId, actor } = opts
  if (opts.assertAllowed) await opts.assertAllowed()

  const content = (opts.content || '').trim().slice(0, CONTENT_MAX)
  const images = normalizeImages(opts.images)
  if (!content && !images.length) throw err.badRequest('评论内容与图片至少填写一项')

  const c = await Comments.create({
    team_id: teamId,
    module_type: moduleType,
    module_id: moduleId,
    user_id: actor.id,
    content,
    images: images.length ? JSON.stringify(images) : null,
    reply_to: opts.replyTo ? String(opts.replyTo) : null,
    created_at: now(),
  })

  if (opts.audit) {
    await audit(opts.audit.actor ?? actor, opts.audit.action, 'comments', c.id, null, c.toJSON() as unknown as Record<string, unknown>)
  }

  // 评论事实 → 关注扇出。本服务自身不开事务（走池连接），
  // 故此处 emit 已在落库之后；纯图片评论正文为空，摘要位留给 listener 降级文案。
  await emitCommentAdded({
    moduleType,
    moduleId,
    teamId,
    actorId: Number(actor.id),
    commentId: Number(c.id),
    excerpt: content,
  })

  // add 也走 preload('member') 后再 transformer → user_name 一致输出：
  // create 后裸 model 无 member 关联，transformer 拿不到 user_name → 前端展示缺提交人
  await c.load('member')
  return { comment_id: c.id, comment: CommentTransformer.item(c) }
}

/**
 * 评论列表（统一入口，时间正序 ≤200 条）。返回 { comments: CommentDTO[] }。
 * 门禁与 list 同款（assertAllowed 由调用方判断是否需要；task/swap 无 actor 时跳过）。
 */
export async function listComments(opts: ListCommentsOpts): Promise<{ comments: CommentDTO[] }> {
  const { moduleType, moduleId, teamId } = opts
  if (opts.assertAllowed) await opts.assertAllowed()

  const rows = await Comments.query()
    .where('team_id', teamId)
    .where('module_type', moduleType)
    .where('module_id', moduleId)
    .whereNotNull('content')
    .preload('member')
    .orderBy('created_at', 'asc')
    .orderBy('id', 'asc')
    .limit(CAP.COMMENT_LIST)

  return { comments: CommentTransformer.collection(rows) }
}