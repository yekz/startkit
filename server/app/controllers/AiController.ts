// AiController.ts — AI 模块：智能问答（ask）＋ 会话管理（conversation*）
// 出网投影单源＝transformers/ai-conversation.ts（`conversationList` 行四键／`conversationDetail` 档三键＋消息行五键，
//   含标题空位兜底文案）；键名册与红线判据见 server/tests/ai_conversation_transformer.spec.ts。
// 密钥铁律：QWEN_API_KEY 一律走环境变量，禁止硬编码入库
// 降级策略：任何 AI 调用失败 → 返回 fallback 标记，前端转人工路径
import type { HttpContext } from '@adonisjs/core/http'
import { err, now } from '../services/util.js'
import { audit } from '../services/audit.js'
import { getQwenApiKey, qwenTurbo, classifyIntent, collectEntities, type DomainKey } from '../services/ai-shared.js'
import { buildDomainContext, buildAskPrompt } from '../services/ask-context.js'
import { resolveAiPerms } from '../auth/ai-perms.js'
import { answerToBlocks } from '../services/ai-answer-blocks.js'
import { AiConversations, AiMessages, qAiConversations, qAiMessages, qAiMessagesTrx, qAiConversationsTrx } from '../services/lib/model-access.js'
import { auditSnapshot } from '../services/lib/audit-snapshot.js'
import { CAP } from '../services/lib/limits.js'
import { actionBody } from '../api/action-body.js'
import { asAuthCtx } from '../api/ctx-auth.js'
import {
  AiConversationDetailTransformer,
  AiConversationRowTransformer,
  AiMessageRowTransformer,
} from '../transformers/ai-conversation.js'

type Actor = { id: number; openid: string }

// ────────────────────────────────────────────────────────────
// ask — 智能问答（意图路由 + 按领域构建上下文 + AI 回答）
// ────────────────────────────────────────────────────────────

/**
 * action: ai.ask   auth: ['user']
 * 智能问答（意图路由）：先判领域，只拉该领域店铺数据，再回答。
 * 输入: { team_id, question, conversation_id? }
 * 输出: { answer, fallback, domain?, context?, entities?, conversation_id? }
 * 老板空店（team_id='' / 0 / null）即「问全局」——聚合全部可见店上下文
 */
export async function ask(ctx: HttpContext & { auth_user: Actor }) {
  const body = actionBody(ctx.request)

  // team_id: null → 全局模式（空串不承载全局口径，只认 null）
  const teamIdRaw = body.team_id
  const teamId: number | null =
    teamIdRaw === '' || teamIdRaw === undefined || teamIdRaw === null
      ? null
      : Number(teamIdRaw) || null

  const question = String(body.question || '').trim()
  if (!question) throw err.badRequest('问题不能为空')
  if (question.length > 300) throw err.badRequest('问题过长')

  // 权限（方案 -问AI-越权与知识库问题修复方案 §3.1，方案 B 静默收窄）：
  //   显式店 → resolveVisibleTeamIds 校验收敛（该店在「可见店白名单 ∪ owner 的 active 店」才放行，
  //             不可见 → [] → 下方统一返回「暂无可见店铺」，不抛店存在信息，防店存在性探测）。
  //   全局模式 → resolveAiScope（可见店白名单里 status=active 的店集；无可见行即空集，不做全平台回退）。
  //   可见性校验统一前置到 QWEN_API_KEY 检查之前：安全边界优先于功能降级，无 key 环境（CI）亦可验证收窄。
  let visibleTeamIds: number[]
  if (teamId != null) {
    const { resolveVisibleTeamIds } = await import('../auth/visible-teams.js')
    visibleTeamIds = await resolveVisibleTeamIds(asAuthCtx(ctx), { team_id: teamId })
  } else {
    const { resolveAiScope } = await import('../auth/ai-scope.js')
    visibleTeamIds = await resolveAiScope(asAuthCtx(ctx))
  }
  if (!visibleTeamIds.length) {
    ctx.response.status(200).json({
      code: 0,
      msg: 'ok',
      data: { answer: '暂无可见店铺，无法回答', fallback: true },
    })
    return
  }

  // API Key 检查
  if (!(await getQwenApiKey())) {
    ctx.response.status(200).json({
      code: 0,
      msg: 'ok',
      data: { answer: 'AI 服务未配置，请稍后再试', fallback: true },
    })
    return
  }

  // ── 意图路由：先判领域，再只拉该领域数据 ──
  const domain: DomainKey = await classifyIntent(question)
  const context = await buildDomainContext(teamId, visibleTeamIds, domain, {
    actor: ctx.auth_user,
    // U-P1-13：不再从 auth_user 取（该模型无 perms 字段 → 恒空集），改走 resolveAiPerms 实际解析
    // （实现见 app/auth/ai-perms.ts；全局模式取所有可见店权限交集）
    perms: await resolveAiPerms(asAuthCtx(ctx), teamId, visibleTeamIds),
    question,
  })

  // ── 构建 prompt（buildAskPrompt 纯函数，见 ask-context.ts；闲聊/业务双分支）──
  const prompt = buildAskPrompt({ context, question })

  try {
    const answer = String((await qwenTurbo(prompt)) || '抱歉，暂时无法回答。')
    const entities = collectEntities(domain, context || null)
    // 回答块树（服务端解析 markdown + 实体行内 ref）：声明为 unknown[]，
    // 块树是无 schema 的两层 JSON 投影，契约层不展开——
    // 展开会让 action-contract 的 out 推导整项退化，见 gen_action_types 的 R5。
    const blocks: unknown[] = answerToBlocks(answer, entities)

    // ── 持久化到会话 ──
    const conversationIdInput = body.conversation_id ? Number(body.conversation_id) : null
    const nowStr = now()
    let convId: number

    if (conversationIdInput) {
      const conv = await qAiConversations()
        .where('id', conversationIdInput)
        // 身份列口径：canon 登记的是 ai_conversations.user_id（integer），存 users.id
        // （测试播种的正是 `user_id: w.owner` 整数）。
        .where('user_id', ctx.auth_user.id)
        .first()

      if (conv && conv.team_id === teamId) {
        convId = conv.id
        await qAiConversations().where('id', convId).update({ updated_at: nowStr })
      } else {
        const conv = await AiConversations.create({
          team_id: teamId,
          user_id: ctx.auth_user.id,
          title: question.slice(0, 24),
          created_at: nowStr,
          updated_at: nowStr,
        })
        convId = conv.id
      }
    } else {
      const conv = await AiConversations.create({
        team_id: teamId,
        user_id: ctx.auth_user.id,
        title: question.slice(0, 24),
        created_at: nowStr,
        updated_at: nowStr,
      })
      convId = conv.id
    }

    // entities 存 JSON 字符串
    const entitiesJson = entities.length ? JSON.stringify(entities) : null

    await AiMessages.create({
      conversation_id: convId,
      team_id: teamId,
      user_id: ctx.auth_user.id,
      role: 'user',
      content: question,
      entities: null,
      created_at: nowStr,
    })
    await AiMessages.create({
      conversation_id: convId,
      team_id: teamId,
      user_id: ctx.auth_user.id,
      role: 'assistant',
      content: answer,
      entities: entitiesJson,
      created_at: nowStr,
    })

    ctx.response.status(200).json({
      code: 0,
      msg: 'ok',
      data: {
        answer,
        // 回答的受限块树（服务端解析 markdown + 实体行内 ref；前端 s-md-view 两层渲染）。
        // 与 answer 并存：answer 供纯文本客户端读取，blocks 供富文本客户端读取；两字段同时返回。
        blocks,
        fallback: false,
        domain,
        context: context || null,
        entities,
        conversation_id: convId,
      },
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    ctx.response.status(200).json({
      code: 0,
      msg: 'ok',
      data: { answer: 'AI 服务暂不可用，请稍后再试', fallback: true, error: msg.slice(0, 200) },
    })
  }
}

// ────────────────────────────────────────────────────────────
// 会话管理（保持已有实现不变）
// ────────────────────────────────────────────────────────────

/**
 * action: ai.conversationList   auth: ['user']
 * 会话列表：当前用户 + 当前店（或全部可见店）的会话，按最近更新倒序
 * 输入: { team_id }（空店/0/null=全局归并所有本人会话）
 * 输出: { conversations: [{ conversation_id, title, created_at, updated_at }] }
 */
export async function conversationList(ctx: HttpContext & { auth_user: Actor }) {
  const body = actionBody(ctx.request)
  const teamIdRaw = body.team_id
  const teamId: number | null =
    teamIdRaw === '' || teamIdRaw === undefined || teamIdRaw === null
      ? null
      : Number(teamIdRaw) || null

  let q = qAiConversations().where('user_id', ctx.auth_user.id)
  if (teamId !== null) {
    q = q.where('team_id', teamId)
  }
  q = q.orderBy('updated_at', 'desc').limit(50)

  const list = await q.exec()

  ctx.response.status(200).json({
    code: 0,
    msg: 'ok',
    // 出网键集单源＝transformers/ai-conversation.ts（行四键；归属列 team_id／user_id 不出网）
    data: { conversations: AiConversationRowTransformer.collection(list) },
  })
}

/**
 * action: ai.conversationDetail   auth: ['user']
 * 会话详情：某会话的消息（校验归属，支持分页）
 * 输入: { team_id, conversation_id, limit?, offset? }
 * 输出: { conversation_id, title, messages: [{ role, content, entities, created_at }] }
 * 分页规则：limit 默认 5，最大 50；offset 默认 0。消息按时间正序返回
 */
export async function conversationDetail(ctx: HttpContext & { auth_user: Actor }) {
  const body = actionBody(ctx.request)

  const teamIdRaw = body.team_id
  const teamId: number | null =
    teamIdRaw === '' || teamIdRaw === undefined || teamIdRaw === null
      ? null
      : Number(teamIdRaw) || null

  const rawCid = body.conversation_id
  if (rawCid === undefined || rawCid === null || rawCid === '') throw err.badRequest('缺少会话 ID')
  // 先判缺失再 Number，避免 Number('nope')=NaN → !NaN=true 被错判为 badRequest。
  // 非空但非法（如 'nope'/'abc'）→ Number 后是 NaN/0：NaN 传入 SQL 会驱动层报错（非 null 行），
  const conversationId = Number(rawCid)
  if (!Number.isFinite(conversationId) || conversationId < 1) throw err.notFound('会话不存在')

  const conv = await qAiConversations().where('id', conversationId).first()
  if (!conv) throw err.notFound('会话不存在')
  if (conv.user_id !== ctx.auth_user.id) throw err.notFound('会话不存在')
  if (teamId !== null && conv.team_id !== teamId) throw err.notFound('会话不存在')

  const limit = Math.min(Math.max(Number(body.limit) || 5, 1), 50)
  const offset = Math.max(Number(body.offset) || 0, 0)

  const all = await qAiMessages()
    .where('conversation_id', conversationId)
    .orderBy('created_at', 'asc')
    .limit(CAP.AI_HISTORY)
    .exec()

  const total = all.length
  const sliceStart = Math.max(total - offset - limit, 0)
  const sliceEnd = total - offset
  const sliced = sliceEnd > 0 ? all.slice(sliceStart, sliceEnd) : []

  ctx.response.status(200).json({
    code: 0,
    msg: 'ok',
    // 出网键集单源＝transformers/ai-conversation.ts（档面三键＋消息行五键），标题兜底也在该层
    data: AiConversationDetailTransformer.item({
      conversation_id: conversationId,
      title: conv.title,
      messages: AiMessageRowTransformer.collection(sliced.map((m) => {
        const entities = m.entities ? JSON.parse(m.entities) : null
        // 历史回答同样下发块树（服务端按需派生，不回写库：blocks 是 content 的纯函数，
        // 存量消息无需回填迁移；json 列只存原始 content + entities）。unknown[] 口径同 ai.ask。
        const blocks: unknown[] =
          m.role === 'assistant' ? (answerToBlocks(m.content || '', entities) as unknown[]) : []
        return { role: m.role, content: m.content, entities, blocks, created_at: m.created_at }
      })),
    }),
  })
}

/**
 * action: ai.conversationDelete   auth: ['user']
 * 删除会话（仅本人）：删 ai_conversations + 级联删其下 ai_messages
 * 输入: { team_id, conversation_id }
 * 输出: { conversation_id }
 */
export async function conversationDelete(ctx: HttpContext & { auth_user: Actor }) {
  const body = actionBody(ctx.request)

  const teamIdRaw = body.team_id
  const teamId: number | null =
    teamIdRaw === '' || teamIdRaw === undefined || teamIdRaw === null
      ? null
      : Number(teamIdRaw) || null

  const rawCid = body.conversation_id
  if (rawCid === undefined || rawCid === null || rawCid === '') throw err.badRequest('缺少会话 ID')
  const conversationId = Number(rawCid)

  const conv = await qAiConversations().where('id', conversationId).first()
  if (!conv) throw err.notFound('会话不存在')
  if (conv.user_id !== ctx.auth_user.id) throw err.notFound('会话不存在')
  if (teamId !== null && conv.team_id !== teamId) throw err.notFound('会话不存在')

  await AiConversations.transaction(async (trx) => {
    await qAiMessagesTrx(trx).where('conversation_id', conversationId).delete()
    await qAiConversationsTrx(trx).where('id', conversationId).delete()
  })

  await audit(
    { user_id: ctx.auth_user.id, team_id: teamId ?? undefined },
    'ai.conversationDelete',
    'ai_conversations',
    conversationId,
    auditSnapshot(conv),
    null,
  )

  ctx.response.status(200).json({
    code: 0,
    msg: 'ok',
    data: { conversation_id: conversationId },
  })
}
