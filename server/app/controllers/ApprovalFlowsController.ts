// ApprovalFlowsController.ts — 审批流程管理（admin 审批流程管理）
// 仅做参数提取 → 委托 ApprovalFlowService → response 包装
// 业务逻辑、事务与 FlowEngine 由 ApprovalFlowService.ts 承载，本层不重写判据。
import type { HttpContext } from '@adonisjs/core/http'
import * as ApprovalFlowSvc from '../services/ApprovalFlowService.js'
import { actionBody } from '../api/action-body.js'
import type { FlowDefinition } from '../services/lib/FlowEngine.js'
import { validateSchema } from '../validators/validate.js'
import { approvalFlowListSchema } from '../validators/approval-flows.js'

/**
 * 会话身份。**原样**传给服务层判据：服务层按 `openid` 锚取成员行。
 * 禁在本层拆出 `auth_user.id` 传下去——那是 users.id / platform_admins.id 空间，
 * 与 members.id 撞号即越权（`ApprovalFlowService.canManageFlow` 的约束）。
 */
type Actor = { id: number; openid: string }

/** list — 获取所有 Flow Definition（全局默认 + 店铺自定义） */
export async function list({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // 契约接线：本 action 的 schema 在此有运行期消费方（对象载荷下全放行，非对象载荷 400）
  await validateSchema(approvalFlowListSchema, body)
  const teamId = Number(body.team_id) || undefined
  const res = await ApprovalFlowSvc.listFlows(auth_user, teamId)
  if (res.code !== 0) return response.status(res.code).json(res)
  return response.json(res)
}

/** show — 单条（含 parsedDefinition） */
export async function show({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const res = await ApprovalFlowSvc.showFlow(auth_user, Number(body.id))
  if (res.code !== 0) {
    const status = res.code === 403 ? 403 : res.code
    return response.status(status).json(res)
  }
  return response.json(res)
}

/** update — 更新 definition JSON；变更前自动留版本快照（事务原子） */
export async function update({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const res = await ApprovalFlowSvc.updateFlow(auth_user, Number(body.id), body.definition as FlowDefinition)
  if (res.code !== 0) {
    const status = res.code === 403 ? 403 : res.code
    return response.status(status).json(res)
  }
  return response.json(res)
}

/** preview — 流程模拟（沙盒，不落库） */
export async function preview({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const teamId = Number(body.team_id) || undefined
  const res = await ApprovalFlowSvc.previewFlow(auth_user, Number(body.id), teamId, body.mock_form)
  if (res.code !== 0) {
    const status = res.code === 403 ? 403 : res.code
    return response.status(status).json(res)
  }
  return response.json(res)
}

/** history — 版本历史列表（倒序） */
export async function history({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const res = await ApprovalFlowSvc.historyFlow(auth_user, Number(body.id))
  if (res.code !== 0) {
    const status = res.code === 403 ? 403 : res.code
    return response.status(status).json(res)
  }
  return response.json(res)
}

/** rollback — 回滚到指定历史版本（事务原子） */
export async function rollback({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const res = await ApprovalFlowSvc.rollbackFlow(auth_user, Number(body.id), Number(body.version_id))
  if (res.code !== 0) {
    const status = res.code === 403 ? 403 : res.code
    return response.status(status).json(res)
  }
  return response.json(res)
}

/** create_custom — 创建店铺自定义流程（基于全局默认 copy） */
export async function create_custom({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  // `String(undefined)`='undefined' 是 truthy，会让 service 的必填校验失效，
  // 故用 `?? ''` 保留「未传」语义（400 而非 404）。
  const res = await ApprovalFlowSvc.createCustomFlow(auth_user, Number(body.team_id), String(body.business_type ?? ''))
  if (res.code !== 0) {
    const status = res.code === 403 ? 403 : res.code
    return response.status(status).json(res)
  }
  return response.json(res)
}

/** reset_to_global — 店铺自定义流程失效，回退到全局默认 */
export async function reset_to_global({ request, response, auth_user }: HttpContext & { auth_user: Actor }) {
  const body = actionBody(request)
  const res = await ApprovalFlowSvc.resetFlowToGlobal(auth_user, Number(body.id))
  if (res.code !== 0) {
    const status = res.code === 403 ? 403 : res.code
    return response.status(status).json(res)
  }
  return response.json(res)
}
