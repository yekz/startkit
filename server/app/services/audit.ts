// server/app/services/audit.ts
// 审计模块 facade：内部经 @poppinss/events 事件总线发 'audit:log' 事件
// 写库实现内联在同一模块，emit 方自持消费方实现解耦
// - 保持 await 语义：emitter.emit() 会 await 所有 async listener → 「业务返回前审计已落库」时序不变
// - 快照即时固定：before/after 在 emit 前 JSON.stringify，避免 emit 后调用点再改对象导致快照漂移
// - 惰性注册保底：listener 注册不依赖 start/events.ts preloads（HTTP server 走 preloads 先行注册；
//   但进程内直调 / cron worker 等不走 preload 链的进程，首调 audit() 时自动确保 listener 挂载，
//   模块级 registered 标志保证单进程只注册一次，幂等防重）
import emitter from '@adonisjs/core/services/emitter'
import logger from '@adonisjs/core/services/logger'
import { now } from './util.js'
import AuditLogs from '../models/AuditLogs.js'
import type { AuditPayload } from '../../start/events.js'
import { getMessage, getCode, getStack } from './lib/safe-error.js'
import type { RawRow } from './lib/query-rows.js'
import { currentOnBehalfOf } from './audit-context.js'

// Re-export 供外部 type-only import
export type { AuditPayload }

let _listenerRegistered = false

/** ctx 标量化安全转换：非有限数字 / 非数字字符串 → null */
function toScalarNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim()) return Number(v) || null
  return null
}

interface AuditContext {
  user_id?: number | string | null
  id?: number
  openid?: string
  role?: string
  team_id?: number | string | null
  on_behalf_of?: number | string | null
}

/**
 * ctx 归一化：调用方传入的 ctx 可能是 Lucid 模型实例（如 controller 的 `auth_user`）。
 * Lucid hydrate 后列值只存在 `$attributes` 里、经原型 getter 读取；对象展开只拷贝
 * own enumerable 属性，会切断 getter 链，导致 `ctx.id`/`ctx.user_id` 全 undefined。
 * 因此逐字段显式读取（模型实例直读 getter 不受影响）。
 */
function normalizeAuditContext(ctx: unknown): AuditContext {
  if (!ctx || typeof ctx !== 'object') return {}
  const c = ctx as Record<string, unknown>
  const userId = toScalarNum(c.user_id) ?? toScalarNum(c.id)
  const out: AuditContext = {
    user_id: userId,
    id: userId ?? undefined,
    team_id: (c.team_id ?? null) as number | string | null,
  }
  if (typeof c.openid === 'string' && c.openid) out.openid = c.openid
  if (typeof c.role === 'string' && c.role) out.role = c.role
  const ob = toScalarNum(c.on_behalf_of)
  if (ob !== null) out.on_behalf_of = ob
  return out
}

/** 从 before/after 快照（JSON 字符串）里探测 team_id */
function detectTeamId(
  ctxTeamId: number | string | null | undefined,
  beforeStr: string | null,
  afterStr: string | null,
): number | null {
  if (toScalarNum(ctxTeamId) !== null) return toScalarNum(ctxTeamId)
  for (const srcStr of [afterStr, beforeStr]) {
    if (srcStr) {
      try {
        const src = JSON.parse(srcStr) as RawRow | null
        if (src && typeof src === 'object') {
          const sid = toScalarNum(src.team_id)
          if (sid !== null) return sid
        }
      } catch (e) { logger.debug({ err: e }, '[audit] 快照 JSON 解析失败，按无 team_id 处理') }
    }
  }
  return null
}

/** 构造 audit_logs 行（facade 与 listener 共用，杜绝两处漂移） */
function buildAuditRow(payload: AuditPayload) {
  return {
    team_id: detectTeamId(payload.ctx.team_id, payload.before, payload.after),
    user_id: toScalarNum(payload.ctx.user_id ?? payload.ctx.id),
    on_behalf_of: toScalarNum(payload.ctx.on_behalf_of),
    action: payload.action,
    target_type: payload.targetType,
    target_id: toScalarNum(payload.targetId),
    before: payload.before,
    after: payload.after,
    created_at: now(),
  }
}

async function persistAuditLog(payload: AuditPayload): Promise<number | null> {
  try {
    const row = buildAuditRow(payload)
    const created = payload.trx
      ? await AuditLogs.create(row, { client: payload.trx })
      : await AuditLogs.create(row)
    return created.id ?? null
  } catch (e: unknown) {
    logger.error({
      err: e,
      err_message: getMessage(e),
      err_code: getCode(e),
      err_stack: getStack(e),
      payload: {
        team_id: payload.ctx.team_id, action: payload.action,
        target_type: payload.targetType, target_id: payload.targetId,
      },
    }, '[audit] 写入失败')
    return null
  }
}

/** 注册审计 listener（幂等：同进程只注册一次）。HTTP 场景由 start/events.ts 调用；其余由 audit() 惰性保底。
 *
  *  时序契约：@poppinss/emitter 的 emit 对 listener 是**并发派发**（Promise.all），不是串行 await。
  *  故 `audit()` facade 在 emit **之前**落库并把 id 放进 payload（下游可读）；
  *  本 listener 仅在 id 缺失时兜底写库（如直接 emitter.emit('audit:log') 的调用方）。 */
export function registerAuditListener(): void {
  if (_listenerRegistered) return
  emitter.on('audit:log', async (payload: AuditPayload) => {
    if (payload.audit_log_id) return // facade 已落库，勿双写
    const id = await persistAuditLog(payload)
    if (id) payload.audit_log_id = id
  })
  _listenerRegistered = true
}

/**
 * 记录审计日志（只增不改，事件化写入）。
   * @param ctx 含 user_id / team_id 的上下文（由 middleware 注入）；
   *            可能是 Lucid 模型实例（如 auth_user）——内部经 normalizeAuditContext 归一化，勿在此展开
 * @param action 动作名，如 auth.login / item.create
 * @param targetId 目标 ID
 * @param before 变更前快照（null 表示新建）
 * @param after 变更后快照（null 表示删除）
 */
export async function audit(
  ctx: AuditContext,
  action: string,
  targetType: string,
  targetId: string | number,
  before: Record<string, unknown> | null,
  after: Record<string, unknown> | null,
  trx?: unknown,
): Promise<void> {
  const toJson = (v: Record<string, unknown> | null): string | null =>
    v === null || v === undefined ? null : JSON.stringify(v)

  registerAuditListener() // 惰性保底：非 HTTP 进程（进程内直调/cron）首调时确保 listener 已挂

  // 模拟态下补真实发起人（audit-context 请求级作用域；显式传入优先，绝不复写）
  const effectiveCtx: AuditContext = normalizeAuditContext(ctx)
  if (effectiveCtx.on_behalf_of === undefined) {
    const ob = currentOnBehalfOf()
    if (ob !== null) effectiveCtx.on_behalf_of = ob
  }

  const payload: AuditPayload = {
    ctx: effectiveCtx,
    action,
    targetType,
    targetId,
    before: toJson(before),
    after: toJson(after),
    trx,
  }
  // 先落库再派发：listener 并发派发（见 registerAuditListener 时序契约注释），
  const auditLogId = await persistAuditLog(payload)
  if (auditLogId) payload.audit_log_id = auditLogId
  await emitter.emit('audit:log', payload)
}
