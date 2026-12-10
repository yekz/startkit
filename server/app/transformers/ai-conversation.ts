// transformers/ai-conversation.ts — ai 域两条会话读腿的出网白名单（list 行 4 键／detail 档 3 键＋消息行 5 键）
//
// 职责边界：controllers/AiController.ts 的 `conversationList`／`conversationDetail` 出网一律经本层白名单，
//   出网键集由 item() 单源决定，调用方多塞的取材键一律不出网。
//   约束背景：模型加列或消息投影多带一列若只由注释背书不会被拦，故键集必须由代码白名单定型。
//
// 【值语义（禁在契约层改名／改类型）】
//   · `conversation_id` 是 `ai_conversations.id` 的**出网名别名**
//     （端上 `qa.ts` 与 MP 契约层 `coverage-ai.test.js` 都按 `conversation_id` 读）；本层只做改名，不做强转。
//   · `title` 的空值兜底 `'新对话'` 是**产品文案**且两腿同值，由本层单源定一处。
//     兜底条件是 `||` 而非 `??`＝空串标题同样落兜底，照旧。
//   · `created_at`／`updated_at` 由模型 `normalizeDateTime` 钩子落成东八区字符串，本层不再加工（强转＝把 null 涂成空串冒充有值）。
//   · 消息行的 `entities` 是 `ai_messages.entities`（TEXT 存 JSON）的**解析产物**、`blocks` 是 `content` 的
//     **纯函数派生列**（`answerToBlocks`，仅 assistant 消息非空）。解析与派生都留在调用方——
//     本层逐引用透出且不裁行内键（base.ts 约束①：禁在本层 JSON.parse、禁发查询、禁读 HttpContext）。
//   · `content`／`entities` 的可空位照模型出 `string | null`／`unknown`（`null` 是合法值，不是缺键）。
//
// 【键序】声明顺序即出网键序，禁重排（键名册测试钉顺序，漏键／多键要在 diff 里一眼可见）。
//
// 约束（base.ts 三条硬约束）：纯函数、零 DB 查询、零 HttpContext；字段逐个显式声明，禁 `...rest`。
// 配套测试＝`server/tests/ai_conversation_transformer.spec.ts`（单测＋生成器／控制器红线）
//   ＋线级键名册断言在 MP 权威契约层 `tests/miniprogram/coverage-ai.test.js` 的既有 stest 内
//   （本域两枚 action 的 action 面已由该轨钉住，禁在 Japa 轨再插一腿顶破跨轨双钉棘轮）。
import { BaseTransformer } from './base.js'

/** 标题空位兜底文案（两腿共用，单源本层） */
const FALLBACK_TITLE = '新对话'

/** `ai.conversationList` 行（会话列表：仅本人，按 `updated_at` 倒序，上限 50） */
export interface AiConversationRowDTO {
  conversation_id: number
  title: string
  created_at: string
  updated_at: string
}

/** `ai.conversationDetail` 的 `messages` 行（`entities`／`blocks` 为调用方注入的派生列） */
export interface AiMessageRowDTO {
  role: string
  content: string | null
  entities: unknown
  blocks: unknown[]
  created_at: string
}

/** `ai.conversationDetail` 档面（会话头两键 ＋ 已投影的消息行） */
export interface AiConversationDetailDTO {
  conversation_id: number
  title: string
  messages: AiMessageRowDTO[]
}

/**
 * list 腿的取材形态＝`ai_conversations` 行参与出网的那四列。
 * 模型实有六列（另有 `team_id`／`user_id` 两枚归属列），本面**刻意不含**＝归属列不出网由类型强制。
 */
export type AiConversationRowSrc = {
  id: number
  title: string
  created_at: string
  updated_at: string
}

/** detail 腿消息行的取材形态＝调用方解析（`entities`）与派生（`blocks`）后的行对象，已是出网五键 */
export type AiMessageRowSrc = AiMessageRowDTO

/** detail 腿档面取材形态＝`messages` 须是已过 `AiMessageRowTransformer` 的行（禁把模型实例塞进来） */
export type AiConversationDetailSrc = {
  conversation_id: number
  title: string
  messages: AiMessageRowDTO[]
}

class _AiConversationRowTransformer extends BaseTransformer<AiConversationRowSrc, AiConversationRowDTO> {
  item(src: AiConversationRowSrc): AiConversationRowDTO {
    return {
      conversation_id: src.id,
      title: src.title || FALLBACK_TITLE,
      created_at: src.created_at,
      updated_at: src.updated_at,
    }
  }
}

class _AiMessageRowTransformer extends BaseTransformer<AiMessageRowSrc, AiMessageRowDTO> {
  item(src: AiMessageRowSrc): AiMessageRowDTO {
    return {
      role: src.role,
      content: src.content,
      entities: src.entities,
      blocks: src.blocks,
      created_at: src.created_at,
    }
  }
}

class _AiConversationDetailTransformer extends BaseTransformer<AiConversationDetailSrc, AiConversationDetailDTO> {
  item(src: AiConversationDetailSrc): AiConversationDetailDTO {
    return {
      conversation_id: src.conversation_id,
      title: src.title || FALLBACK_TITLE,
      messages: src.messages,
    }
  }
}

export const AiConversationRowTransformer = new _AiConversationRowTransformer()
export const AiMessageRowTransformer = new _AiMessageRowTransformer()
export const AiConversationDetailTransformer = new _AiConversationDetailTransformer()
