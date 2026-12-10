// app/services/lib/error-log-record.ts — error_log 服务端写入侧单源
//
// 【为什么存在】服务端异常入库若只靠 `app/exceptions/handler.ts` 一处内联字面量，业务主通道
// `POST /api` 的兜底 catch（`app/controllers/ApiController.ts`）吞掉异常后自行返回 HTTP 200，
// 框架异常处理器对主流量**永不触发** ⇒ 详情既不进 error_log、也不报错，「服务端异常行近乎 0」。
// 两处各写各的即词表漂移的成因，故行形状与取值只留这一份：
//   · source='server'、kind='exception' —— 取值域由 canon 生成枚举约束
//     （canon.d/data.enums.yaml 的 error_log_source／error_log_kind；读取侧 admin-config.ts 的筛选词表
//     与 admin-web ErrorLogView 下拉同引这份生成物，OD-04-A ），
//     偏离即「表里有也查不到」，漂移由 `tests/test_error_log_kind_alignment.py` 机器守卫拦截，
//     且这两枚字面量一旦离开 canon 值域，tsc 在 `as ErrorLogSource`／`as ErrorLogKind` 处当场报错。
//   · 只记意外错误（code >= 500），业务错误（ApiError / 4xx）不入库——否则认证失败、
//     参数校验失败会把 error_log 表淹没。
//   · 无 HTTP 上下文的调用方（service 层的外呼失败）走 recordServerException(seed)：
//     与 ctx 版共用同一份行形状，差别只在归属字段由调用方显式给出。
//   · 每次落库成功/落库失败同时打一个 OTel 计数（`services/lib/server-metrics.ts`）：
//     表回答「出了什么错」，指标回答「错得多不多」，两条腿一起才是完整的异常发现链路。
import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import { now } from '../util.js'
import { bodyNumber } from '../../api/action-body.js'
import { ctxAuthUser, ctxState } from '../../api/ctx-auth.js'
import { incExceptionRecorded, incExceptionWriteFailed } from './server-metrics.js'
import { type ErrorLogKind, type ErrorLogSource } from '../../canon-enums.generated.js'

/** 服务端异常入库的上下文无关入参（service 层拿不到 HttpContext，归属由调用方给）。 */
export type ServerExceptionSeed = {
  /** 后台按前缀 LIKE 筛的动作名，如 `item.create` / `ai.check.scene`（service 层自造时须可前缀筛） */
  action: string
  error: unknown
  teamId?: number | null
  userId?: number | null
  openid?: string | null
}

/**
 * 入库行形状的唯一拼装点（词表只在这里出现一次）。
 * action 缺省由调用方保证给出——无 ctx 可推 `${method} ${url}`。
 */
export function serverExceptionRow(seed: ServerExceptionSeed): Record<string, unknown> {
  // 抛掷物未必是 Error 实例（可能只携带 message/stack），保留原宽松取值语义（String() 兜底不变）
  const e = seed.error as { message?: unknown; stack?: unknown } | undefined
  return {
    team_id: Number(seed.teamId) || null,
    user_id: Number(seed.userId) || null,
    openid: seed.openid || null,
    action: seed.action,
    message: e?.message || String(seed.error),
    stack: e?.stack || null,
    created_at: now(),
    source: 'server' as ErrorLogSource,
    kind: 'exception' as ErrorLogKind,
    client_source: null,
    client_type: null,
    page: null,
    req_id: null,
  }
}

/** 从 HttpContext 提取归属（state/body/auth_user），拼成上下文无关的 seed。 */
function _seedFromCtx(
  ctx: HttpContext,
  error: unknown,
  options: { action?: string } = {},
): ServerExceptionSeed {
  const authUser = ctxAuthUser(ctx)
  const state = ctxState(ctx) || {}
  return {
    action: options.action || `${ctx.request.method()} ${ctx.request.url()}`,
    error,
    teamId: Number(state.teamId) || bodyNumber(ctx.request, 'team_id') || null,
    userId: Number(authUser?.id) || null,
    openid: authUser?.openid || null,
  }
}

/** 入库行形状（不含 created_at 之外的时间来源）。action 缺省为 `${method} ${url}`。 */
export function serverErrorLogRow(
  ctx: HttpContext,
  error: unknown,
  options: { action?: string } = {},
): Record<string, unknown> {
  return serverExceptionRow(_seedFromCtx(ctx, error, options))
}

/**
 * fire-and-forget 落库：不 await（调用方要给前端返回响应），写失败只留痕不影响请求。
 */
export function recordServerException(seed: ServerExceptionSeed): void {
  void (async () => {
    try {
      // 动态 import 避免启动时循环依赖
      const { default: ErrorLog } = await import('../../models/ErrorLog.js')
      await ErrorLog.create(serverExceptionRow(seed))
      incExceptionRecorded(seed.action)
    } catch (writeErr: unknown) {
      const msg = writeErr instanceof Error ? writeErr.message : String(writeErr)
      logger.warn('[error_log] write failed: %j', msg)
      // 写库失败 = 异常发生了但 error_log 里没有行，只能靠指标这条腿发现（同一条链的两个互斥出口）
      incExceptionWriteFailed()
    }
  })()
}

/**
 * fire-and-forget 落库（HTTP 请求腿）：handler.ts 与 POST /api 兜底 catch 走这条。
 */
export function recordServerError(
  ctx: HttpContext,
  error: unknown,
  options: { action?: string } = {},
): void {
  recordServerException(_seedFromCtx(ctx, error, options))
}
