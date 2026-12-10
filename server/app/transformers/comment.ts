// transformers/comment.ts — Comments 模型 → API 视图
// 约束：纯函数，字段白名单显式声明（ExpenseController.commentList 响应结构对齐）
//       user_name 从 preload('member') 关联取，未 preload 时保持 undefined
// 批次 L-4剔三枚内部列：`team_id`（租户范围列，请求侧本就按店过滤）／
//   `module_type`＋`module_id`（多态锚键，写入与查询都在服务端 SQL 侧完成）。
//   依据＝两端零读点（add 载荷的 team/module id 全来自页面参数，不回带评论行）；
//   串流防护改在落库行上断言（`server/tests/comments_service.spec.ts`、
//   `tests/miniprogram/coverage-expense.test.js`）。任一改回须同批核过消费面，禁为凑键数加回。
import { BaseTransformer } from './base.js'
import { actorNameOf } from '../services/util.js'
import type Comments from '../models/Comments.js'

export interface CommentDTO {
  id: number
  user_id: number
  user_name?: string
  content: string
  /** 评论图片（/uploads/... 相对路径数组；无图为 []，不返回 null） */
  images: string[]
  reply_to: string | null
  created_at: string
}

/** comments.images 为 TEXT 列（JSON 串）；transformer 直读模型原始属性（不经 serialize），故在此本地解析 */
function parseImages(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === 'string')
  if (typeof raw !== 'string' || !raw) return []
  try {
    const parsed = JSON.parse(raw)
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : []
  } catch {
    return []
  }
}

class _CommentTransformer extends BaseTransformer<Comments, CommentDTO> {
  item(src: Comments): CommentDTO {
    const dto: CommentDTO = {
      id: src.id,
      user_id: src.user_id,
      content: src.content,
      images: parseImages(src.images),
      reply_to: src.reply_to ?? null,
      created_at: src.created_at,
    }
    if (src.member) {
      dto.user_name = actorNameOf(src.member)
    }
    return dto
  }
}

export const CommentTransformer = new _CommentTransformer()
