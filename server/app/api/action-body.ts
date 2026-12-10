// server/app/api/action-body.ts — POST /api 业务入参的单一读取入口
//
// 协议：前端发 `{ action, data }` 信封，`ApiController.handle()` 鉴权后把 **本 action 的载荷
// data** 注入 `request.body_`（`ApiController.ts:61`，与 `json_body_middleware` 的官方 body
// 镜像同名同槽）。handler 读入参一律经本函数，禁止在各处对 `request` 自行 cast——这里是
// 《三端契约层引入方案》§2 所说「编译期类型链在入口即断」中入参那一半的收口点。
//
// 语义：`body_` 缺省（GET、非 POST /api 路由等）→ 空对象，不抛。
//
// 值形状 = `Record<string, unknown>`：不隐式 any，读取点必须逐键声明期望类型（`as string`／
// `Number()`／typeof 守卫），键名集合仍无契约提示。终态 = 按 action 键取
// `packages/common/action-contract.d.ts`（方案阶段二产物）逐动作定型，届时本函数改泛型签名。
import type { HttpContext } from '@adonisjs/core/http'

/** action 载荷的静态形状：键任意、值不隐式 any（每个读取点自己声明它期望什么） */
export type ActionBody = Record<string, unknown>

/** 取本 action 的业务载荷（`{action,data}` 信封里的 data，已合并 defaults） */
export function actionBody(request: HttpContext['request']): ActionBody {
  return ((request as unknown as { body_?: ActionBody }).body_ ?? {}) as ActionBody
}

// ---- 围栏态（无 action 身份）读取面 ----
//
// 鉴权/埋点/错误日志类中间件跑在 dispatch 之前，拿不到 action 名，无法走上面按 action
// 契约投影的 `actionBody()`；它们只能读 bodyparser 的原始解析结果（`request.body()`）。
// 本段是该形态的**唯一**读取点：`.body()` 只出现在这里（本文件在契约旁路度量的豁免清单内），
// 调用方一律经窄类型按 key 取值，禁止再拿到 `Record<string, any>` 散装读。

/** bodyparser 原始解析结果的窄形状（GET／未解析路由 → `undefined`） */
type RawBody = Record<string, unknown> | undefined

/** 围栏态读取面的公共入口：原始 body 的唯一定型 cast，其余函数都从它取值 */
function rawBody(request: HttpContext['request']): RawBody {
  return request.body() as RawBody
}

/** 围栏态按 key 取 body 数值：缺键／body 缺失／非数值 → `0`（逐字等价旧形态 `Number(data?.[key]) || 0`） */
export function bodyNumber(request: HttpContext['request'], key: string): number {
  return Number(rawBody(request)?.[key]) || 0
}

/** 围栏态按 key 取 body 原值：缺失（无 body 或无键）→ `null`；存在即原样返回（含假值），宽松度与旧 `body?.[key]` 一致 */
export function bodyValue(request: HttpContext['request'], key: string): unknown {
  return rawBody(request)?.[key] ?? null
}

/** 围栏态整体取 body（供 requirePrimary 这类把载荷整体下传的调用方）：缺失／假值 → `{}`（照搬旧 `body() || {}` 的宽松度） */
export function bodyPayload(request: HttpContext['request']): ActionBody {
  return rawBody(request) || {}
}
