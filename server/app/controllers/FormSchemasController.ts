// FormSchemasController.ts — form_schema.* （表单库，全局资产）
// 权限：沿用 approval_flow.* 先例——ACTION_META auth:['user']，owner 护栏在 handler 内
// assertAnyTeamOwner（判据＝成员表 role=owner＋active，单源 owner-guard）；表单引擎配置老板专属。
// 表单引擎不感知业务：本控制器只管「表单要填哪些东西」与版本发布，挂载归 FormMountsController。
// 出网口径（阶段一 Transformer 收口批②）：本控制器七个响应面一律走
//   `transformers/form-engine.ts` 白名单投影（FormSchemaRowDTO / FormSchemaVersionRowDTO），
//   不再直吐 Lucid 实例——表里加列即等于线上多列，那种默认出网已禁。
import type { HttpContext } from '@adonisjs/core/http'
import { FormSchemas, qFormSchemas } from '../services/lib/model-access.js'
import { validateSchema } from '../validators/validate.js'
import { saveFormSchemaSchema, saveFormSchemaMessages } from '../validators/form-engine.js'
import * as FormSchemaService from '../services/FormSchemaService.js'
import { actionBody } from '../api/action-body.js'
import { FormSchemaTransformer, FormSchemaVersionTransformer } from '../transformers/form-engine.js'
import { assertAnyTeamOwner } from '../services/lib/owner-guard.js'
import { audit } from '../services/audit.js'
import { auditSnapshot } from '../services/lib/audit-snapshot.js'

type Actor = { id: number; openid: string }


/** list — 表单库列表（可按 status 过滤） */
export async function list(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '表单引擎配置仅老板可用')
  const { request, response } = ctx
  const body = actionBody(request)
  let q = qFormSchemas()
  if (body.status) q = q.where('status', String(body.status))
  const rows = await q.orderBy('id', 'desc').exec()
  // 未发布改动徽标位＝一次批量快照比对（谓词单源 collectUnpublishedSchemaIds，禁 N+1）
  const unpublishedSchemaIds = await FormSchemaService.collectUnpublishedSchemaIds(rows)
  // 出网走白名单投影（form-engine.ts）——禁把模型实例直接吐给客户端
  return response.json({ code: 0, msg: 'ok', data: FormSchemaTransformer.collection(rows, { unpublishedSchemaIds }) })
}

/** show — 单条（含解析后的 form_rules） */
export async function show(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '表单引擎配置仅老板可用')
  const { request, response } = ctx
  const body = actionBody(request)
  const row = await FormSchemas.find(Number(body.id))
  if (!row) return response.json({ code: 404, msg: '表单不存在' })
  return response.json({ code: 0, msg: 'ok', data: FormSchemaTransformer.item(row) })
}

/** save — 新建/编辑草稿工作副本（结构校验在 service 层） */
export async function save(ctx: HttpContext & { auth_user: Actor }) {
  const ownerId = await assertAnyTeamOwner(ctx.auth_user, '表单引擎配置仅老板可用')
  const { request, response } = ctx
  const body = actionBody(request)
  const data = await validateSchema(saveFormSchemaSchema, body, saveFormSchemaMessages)
  const schemaId = data.id != null && data.id !== '' ? Number(data.id) : undefined
  // 变更前快照须在 service 原地改写前抓取；新建（无 id）为 null
  const before = auditSnapshot(schemaId != null ? await FormSchemas.find(schemaId) : null)
  const row = await FormSchemaService.save({
    id: schemaId,
    name: data.name,
    description: data.description ?? null,
    form_rules: data.form_rules,
    actorId: ownerId,
  })
  await audit({ user_id: ctx.auth_user?.id ?? null }, 'form_schema.save', 'form_schemas', row.id, before, auditSnapshot(row))
  return response.json({ code: 0, msg: 'ok', data: FormSchemaTransformer.item(row) })
}

/** publish — 发布：version+1 + 不可变快照 */
export async function publish(ctx: HttpContext & { auth_user: Actor }) {
  const ownerId = await assertAnyTeamOwner(ctx.auth_user, '表单引擎配置仅老板可用')
  const { request, response } = ctx
  const body = actionBody(request)
  const id = Number(body.id)
  if (!id) return response.json({ code: 400, msg: '缺少 id' })
  const row = await FormSchemaService.publish(id, ownerId)
  return response.json({ code: 0, msg: 'ok', data: FormSchemaTransformer.item(row) })
}

/** disable — 停用（历史数据仍按快照可查） */
export async function disable(ctx: HttpContext & { auth_user: Actor }) {
  const ownerId = await assertAnyTeamOwner(ctx.auth_user, '表单引擎配置仅老板可用')
  const { request, response } = ctx
  const body = actionBody(request)
  const id = Number(body.id)
  if (!id) return response.json({ code: 400, msg: '缺少 id' })
  const row = await FormSchemaService.disable(id, ownerId)
  return response.json({ code: 0, msg: 'ok', data: FormSchemaTransformer.item(row) })
}

/** revertDraft — 已停用表单恢复草稿（canon 状态机 disabled → draft） */
export async function revertDraft(ctx: HttpContext & { auth_user: Actor }) {
  const ownerId = await assertAnyTeamOwner(ctx.auth_user, '表单引擎配置仅老板可用')
  const { request, response } = ctx
  const body = actionBody(request)
  const id = Number(body.id)
  if (!id) return response.json({ code: 400, msg: '缺少 id' })
  const row = await FormSchemaService.revertToDraft(id, ownerId)
  return response.json({ code: 0, msg: 'ok', data: FormSchemaTransformer.item(row) })
}

/** versions — 版本快照列表（挂载配置器版本下拉数据源） */
export async function versions(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '表单引擎配置仅老板可用')
  const { request, response } = ctx
  const body = actionBody(request)
  const id = Number(body.id)
  if (!id) return response.json({ code: 400, msg: '缺少 id' })
  const rows = await FormSchemaService.listVersions(id)
  return response.json({ code: 0, msg: 'ok', data: FormSchemaVersionTransformer.collection(rows) })
}

/** del — 软删除（未被 form_mounts 引用才能删；delete 是 JS 保留字，与 FormMountsController.del 对齐） */
export async function del(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '表单引擎配置仅老板可用')
  const { request, response } = ctx
  const body = actionBody(request)
  const id = Number(body.id)
  if (!id) return response.json({ code: 400, msg: '缺少 id' })
  await FormSchemaService.softDelete(id)
  return response.json({ code: 0, msg: 'ok' })
}
