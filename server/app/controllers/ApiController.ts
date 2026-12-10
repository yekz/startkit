// ApiController.ts — POST /api 入口（薄壳 v2，四重注册表抽到 api/registry.ts）
// 旧前端协议：{ action: 'item.create', data: { team_id: 1, ... } }
// 注册表 / 鉴权链 / 预加载 Controller —— 全在 api/registry.ts
import type { HttpContext } from '@adonisjs/core/http'
import type { AuthScope } from '../auth/scope.js'
import logger from '@adonisjs/core/services/logger'
import { ApiError } from '../services/util.js'
import { getCode, isDbLikeError, publicErrorText } from '../services/lib/safe-error.js'
import { recordServerError } from '../services/lib/error-log-record.js'
import { withAuditContext } from '../services/audit-context.js'
import {
  ACTION_TO_MODULE, ACTION_TO_HANDLER, ACTION_ID_PARAM, ACTION_META,
  checkActionAuth, applyImpersonation,
} from '../api/registry.js'

export { ACTION_TO_MODULE, ACTION_TO_HANDLER, ACTION_ID_PARAM, ACTION_META, checkActionAuth }

// request 上的注入槽形状：`body_` = json_body_middleware / 本文件写入的 action 载荷镜像
// （读取口见 api/action-body.ts），`_body` = 旧协议遗留同值镜像；均不在 Request 类型声明里。
type RequestWithBody = { body_?: Record<string, unknown>; _body?: Record<string, unknown> }
// 模拟态注入槽：registry.applyImpersonation 命中后在 ctx 上挂 real_auth_user / impersonating
// （见 auth/impersonate.ts），HttpContext 类型无此槽，故按写入侧真实形状 cast。
type ImpersonationSlots = { real_auth_user?: { id?: number } | null; impersonating?: boolean }

/**
 * POST /api 统一入口
 * body: { action: 'xxx.yyy', data: {...} }
 */
export async function handle(ctx: HttpContext & { state?: AuthScope; auth_user?: { id: number; openid?: string } }) {
  const body = ((ctx.request as unknown as RequestWithBody).body_ || {}) as Record<string, unknown>
  const action: string = (body?.action || '') as string
  const data: Record<string, unknown> = (body?.data || {}) as Record<string, unknown>

  if (!action) {
    ctx.response.status(200).send({ code: 400, msg: '缺少 action 字段', data: null })
    return
  }

  const dotIdx = action.indexOf('.')
  if (dotIdx < 0) {
    ctx.response.status(200).send({ code: 400, msg: `action 格式错误: ${action}`, data: null })
    return
  }

  // ── 解析优先级：显式映射表 ACTION_TO_HANDLER > 前缀+方法名默认规则 ──
  const mapped = ACTION_TO_HANDLER[action]
  const prefix = action.slice(0, dotIdx)
  const method = mapped ? mapped.method : action.slice(dotIdx + 1)
  const ctrlModule = mapped ? mapped.module : ACTION_TO_MODULE[prefix]
  // defaults 合并：前端显式传值时以前端为准
  const finalData: Record<string, unknown> = mapped?.defaults ? { ...mapped.defaults, ...data } : data

  if (!ctrlModule) {
    ctx.response.status(200).send({ code: 404, msg: `未知 action 前缀: ${prefix}`, data: null })
    return
  }

  try {
    await applyImpersonation(ctx, body?.impersonate_token)
    await checkActionAuth(ctx, action, finalData)

    const handler = ctrlModule[method]
    if (typeof handler !== 'function') {
      ctx.response.status(200).send({ code: 404, msg: `action 不存在: ${action}`, data: null })
      return
    }

    // 注入 data 作为 body
    ;(ctx.request as unknown as RequestWithBody).body_ = finalData
    ;(ctx.request as unknown as RequestWithBody)._body = finalData
    // params.id 取值：先看本 action 声明的具名参数键，取不到再回落 data.id
    const idParamKey = ACTION_ID_PARAM[action]
    const idValue = (idParamKey && finalData[idParamKey] !== undefined)
      ? finalData[idParamKey]
      : finalData.id
    if (idValue !== undefined) {
      ctx.params.id = idValue
    }

    // B5 模拟态审计穿透：applyImpersonation 命中后，真实发起人（老板）进入请求级审计上下文，
    // audit() 缺省补 on_behalf_of（非模拟态 → null）。handler 整段包在作用域内执行。
    const realAuthUser = (ctx as unknown as ImpersonationSlots).real_auth_user
    const onBehalfOf: number | null = (ctx as unknown as ImpersonationSlots).impersonating ? Number(realAuthUser?.id ?? null) : null
    await withAuditContext(onBehalfOf, async () => {
      await handler(ctx)
    })
  } catch (e: unknown) {
    if (e instanceof ApiError) {
      // ApiError 的 code 不限于 4xx：`err.server()` / registry 的鉴权元数据缺项都抛 500，
      // 而本分支曾直接 return ⇒ 全局 handler 不触发（异常已被吞）、这里又不落日志，
      // 服务端 5xx 详情两头空。对外文案不收敛（`e.message` 带排障价值），
      // 只补留痕。
      if (e.code >= 500) {
        logger.error({ err: e, action }, '[api] ApiError 5xx')
        recordServerError(ctx, e, { action })
      }
      ctx.response.status(200).send({ code: e.code, msg: e.message, data: null })
      return
    }
    const code = getCode(e)
    if (typeof code === 'number') {
      // 非 ApiError 却带数字 code = 第三方/框架异常（本仓自带数字 code 的只有 ApiError），
      // 一律按「意外错误」处理，曾是两处静默：
      //   · ≥500 只 fire-and-forget 入库，DB 写失败仅剩 logger.warn ⇒ 两头空，故补 logger.error；
      //   · <500 既不 log 也不入库。现只打 warn 留痕、不入 error_log（同单源口径：上游 4xx 噪音不淹表）。
      // 对外文案走 publicErrorText：此处曾是 U-P1-19 掩码的漏口（e.message 原样回显给前端）。
      if (code >= 500) {
        logger.error({ err: e, action, code }, '[api] 数字 code ≥500 的意外异常')
        recordServerError(ctx, e, { action })
      } else {
        logger.warn({ err: e, action, code }, '[api] 非 ApiError 的 4xx 数字 code（仅留痕，不入库）')
      }
      ctx.response.status(200).send({
        code,
        msg: publicErrorText(e, '服务内部错误'),
        data: null,
      })
      return
    }
    // U-P1-19：此处曾是 DB 异常泄漏表名/列名的真实路径——
    //   `getCode(e)` 会把 MySQL 的**字符串**错误码（ER_BAD_FIELD_ERROR 等）原样返回，
    //   `typeof code === 'number'` 判否 → 落到本分支 → `e.message` 无条件回显，
    //   全局异常处理器（exceptions/handler.ts）的生产脱敏被整段绕过。
    //   同时本 catch 吞掉异常后 handler.report() 不再执行 → 详情连 error_log 都进不去，
    //   故这里必须先落日志再返回对外文案（生产固定文案，dev 保留原文）。
    logger.error(
      { err: e, action, dbLike: isDbLikeError(e) },
      '[api] 未预期异常（详情仅入日志，响应体对外收敛）',
    )
    recordServerError(ctx, e, { action })
    ctx.response.status(200).send({
      code: 500,
      msg: publicErrorText(e, '服务内部错误'),
      data: null,
    })
  }
}

export default { handle }
