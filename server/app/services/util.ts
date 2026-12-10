// server/app/services/util.ts
// Phase 1 辅助模块：时间 / ID 生成 / 错误工厂 / 统一类型
import crypto from 'node:crypto'
import {
  DEFAULT_MESSAGES,
  ERROR_CODES as CANON_ERROR_CODES,
} from './lib/canon-error-codes.generated.js'
import { east8Today, daysUntil, pad, formatDate } from '@app/common'

/** 统一用户身份类型（Controller auth_user 和 Service actor 通用）。
 *  role='system' 标识系统 actor（SYSTEM_ACTOR），用于 TaskService 等的专用接口白名单绕过。
 *  name = 仅 controller 已解析态（各 Controller 的 actorOf → {id, openid, name}；原 Defect／AfterSale 两 Controller 已随域删除，；FollowController 已随关注域删除），
 *  已按 display_name → nickname 解析）；service 侧接收后一律经 actorNameOf() 归一，
 *  **勿直接读 .display_name/.name 之外的原始模型列**（Lucid hydrate 实例取值走原型 getter）。 */
export type Actor = { id: number; openid: string; role?: string; name?: string }

/** 系统 actor 常量（Phase 1 契约层：cron/事件消费方调用 TaskService 专用接口时用此身份）。
 *  id=0 约定（audit 写 user_id=0 标识系统操作），openid='system' 用于兼容现有类型。 */
export const SYSTEM_ACTOR: Actor = { id: 0, openid: 'system', role: 'system' }

/** 用户展示名解析单源：display_name → name → nickname → ''。
 * ⚠️ users 表**没有 name 列**（只有 display_name / nickname，两者均 NOT NULL）：
 * 真实登录链路 auth_user 是 Users 模型 hydrate 实例，读 `.name` 恒 undefined。
 * status_logs.operator_name 等冗余姓名列），禁写 `actor.name` / `(actor as any).name`。
 * 兼容三种入参形态：
 *   1) Lucid 模型实例（原始列 display_name/nickname，列值经原型 getter 读 $attributes，
 *      **禁 spread** 断原型链——见 member-resolution / audit 同款坑）
 *   2) controller 已解析的 actor（如 TasksController.actorOf → {id, openid, name}，
 *      name 已取 display_name || nickname）
 *   3) 其余 plain object / 测试直接注入的 actor
 */
export function actorNameOf(actor: unknown): string {
  if (!actor || typeof actor !== 'object') return ''
  const a = actor as { display_name?: unknown; name?: unknown; nickname?: unknown }
  const display = a.display_name
  if (typeof display === 'string' && display) return display
  const resolved = a.name
  if (typeof resolved === 'string' && resolved) return resolved
  const nick = a.nickname
  return typeof nick === 'string' ? nick : ''
}

const OFFSET_MS = 8 * 60 * 60 * 1000 // 东八区

/** 当前时间 ISO 8601 +08:00，如 2026-08-28T12:00:00.000+08:00 */
export function now(): string {
  const local = new Date(Date.now() + OFFSET_MS)
  return local.toISOString().replace('Z', '+08:00')
}

/** 把东八区时间字符串转毫秒时间戳。覆盖 MySQL DATETIME 空格格式和 ISO+T格式。 */
export function east8ToMs(dt: string | null | undefined): number | null {
  if (!dt) return null
  const iso = dt.includes('T') ? dt : dt.replace(' ', 'T')
  const withTz = iso.includes('+') || iso.endsWith('Z') ? iso : iso + '+08:00'
  const ms = new Date(withTz).getTime()
  return Number.isNaN(ms) ? null : ms
}

/** 东八区本地日期 YYYY-MM-DD */
export function today(): string {
  return now().slice(0, 10)
}

// ── fmt 转发（轨道二：三端共享 @app/common，东八区墙钟语义）──
// east8Today：东八区今日 YYYY-MM-DD（与 today() 同语义，走共享实现）
export { east8Today, daysUntil, pad, formatDate }

/** 生成业务主键，如 u_abc123_def456 */
export function genId(prefix: string): string {
  const ts = Date.now().toString(36)
  const rand = crypto.randomBytes(4).toString('hex')
  return `${prefix}_${ts}_${rand}`
}

/**
  * 生成**安全凭据**令牌（impersonate token 等鉴权凭据专用）。
 *
 * 与 genId 的区别（「新增专用安全令牌函数」）：
 *   - genId 随机段 `randomBytes(4)` = **32bit 熵**，作业务主键够用，作**鉴权凭据**不够——
 *     32bit 空间约 4.3×10⁹，配合有效期内的在线请求可爆破命中，拿到即等于可冒用他人身份。
 *   - 本函数 `randomBytes(24)` = 192bit，与 AuthController 会话令牌（randomBytes(24)）同档。
 *
 * 纪律：凭据与业务主键语义分离——**禁止用 genId 生成任何鉴权凭据**。
 */
export function genSecureToken(prefix: string): string {
  const ts = Date.now().toString(36)
  const rand = crypto.randomBytes(24).toString('hex')
  return `${prefix}_${ts}_${rand}`
}

/** 生成 N 位数字随机码（admin_login_qrs.code / 绑定码用）。
  *  Math.random 为可预测 PRNG，绑定码是鉴权凭据 → crypto 随机源。 */
export function genCode(len = 6): string {
  let s = ''
  for (let i = 0; i < len; i++) s += crypto.randomInt(0, 10).toString()
  return s.toUpperCase()
}

// ── 错误工厂 ──
// 约定 D8：所有业务错误走 HTTP 200 + {code, msg, data}，code < 600 表示业务码
//
// 【SSOT】错误码与默认文案一律取自 canon 生成物（M5 P0-4）。
// 改错误码 → 改 canon.d/data.error_codes.yaml → 跑 python tools/gen_error_codes_js.py。
// 背景：此处若硬编码文案且与 canon 不等价（「请求参数无效」vs canon 的「参数错误」、
// 「未登录或会话已过期」vs「未登录」…），旧前端 109 处错误码断言会逐条失配——
// 这是 P-1 功能等价破裂，不是文案风格差异。G-2③「错误码-新后端」新鲜度闸门守漂移。
// `as 400` 等字面量断言仅为保住调用点的字面量类型推断（canon 索引类型是 number）。
export const ERROR_CODES = {
  badRequest: CANON_ERROR_CODES.badRequest as 400,
  unauthorized: CANON_ERROR_CODES.unauthorized as 401,
  forbidden: CANON_ERROR_CODES.forbidden as 403,
  notFound: CANON_ERROR_CODES.notFound as 404,
  conflict: CANON_ERROR_CODES.conflict as 409,
  server: CANON_ERROR_CODES.server as 500,
} as const

export class ApiError extends Error {
  public readonly code: number
  public readonly isApiError = true as const

  constructor(code: number, message: string) {
    super(message)
    this.name = 'ApiError'
    this.code = code
  }
}

export const err = {
  badRequest: (msg = DEFAULT_MESSAGES[400] ?? '') => new ApiError(ERROR_CODES.badRequest, msg),
  unauthorized: (msg = DEFAULT_MESSAGES[401] ?? '') => new ApiError(ERROR_CODES.unauthorized, msg),
  forbidden: (msg = DEFAULT_MESSAGES[403] ?? '') => new ApiError(ERROR_CODES.forbidden, msg),
  notFound: (msg = DEFAULT_MESSAGES[404] ?? '') => new ApiError(ERROR_CODES.notFound, msg),
  conflict: (msg = DEFAULT_MESSAGES[409] ?? '') => new ApiError(ERROR_CODES.conflict, msg),
  server: (msg = DEFAULT_MESSAGES[500] ?? '') => new ApiError(ERROR_CODES.server, msg),
}
