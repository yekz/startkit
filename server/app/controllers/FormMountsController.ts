// FormMountsController.ts — form_mount.*（挂载配置器，D3 多引用目标版）
// 权限：沿用 approval_flow.* 先例——ACTION_META auth:['user']，owner 护栏在 handler 内
// assertAnyTeamOwner（单源 owner-guard＝成员表）；挂载配置器老板专属。
// D3 升级：team_id → ref_type + ref_id + ordinal，支持 global / team / task_template / approval_flow 四种挂载目标。
// 解析优先级：特定目标覆盖（如 ref_type='store'+ref_id=本店）→ 全局默认（ref_type='global', ref_id=null）→ null。
import type { HttpContext } from '@adonisjs/core/http'
import { FormMounts } from '../services/lib/model-access.js'
import * as FormMountService from '../services/FormMountService.js'
import { MOUNT_SLOTS } from '../services/FormSchemaValidator.js'
import { actionBody } from '../api/action-body.js'
import { FormMountTransformer } from '../transformers/form-engine.js'
import { assertAnyTeamOwner } from '../services/lib/owner-guard.js'
import { audit } from '../services/audit.js'
import { auditSnapshot } from '../services/lib/audit-snapshot.js'
import { validateSchema } from '../validators/validate.js'
import { formMountListMessages, formMountListSchema } from '../validators/form-mounts.js'

type Actor = { id: number; openid: string }


/** resolve — 员工侧读取指定 slots 的生效挂载（D3：内部通过 ref_type/ref_id 解析，teamId 映射为团队级覆盖 + 全局默认；无 owner 护栏，staff 可调用）。
 *  shift_end_time 是调用面兼容形参，服务端不据它挑选挂载变体（见 FormMountService.resolveMount）。 */
export async function resolve(ctx: HttpContext) {
  const { request, response } = ctx
  const body = actionBody(request)
  const teamId = Number(body.team_id)
  if (!teamId) return response.json({ code: 400, msg: '缺少 team_id' })
  const slotsRaw = body.slots
  if (!Array.isArray(slotsRaw) || slotsRaw.length === 0) {
    return response.json({ code: 400, msg: 'slots 必须是非空数组' })
  }
  const slots = slotsRaw.map((s: unknown) => String(s))
  for (const s of slots) {
    if (!MOUNT_SLOTS.includes(s)) return response.json({ code: 400, msg: `挂载点非法（${s}）` })
  }
  const shiftEndTime = body.shift_end_time != null && body.shift_end_time !== '' ? String(body.shift_end_time) : null
  const data = await FormMountService.resolveForStaff(teamId, slots, { shiftEndTime })
  return response.json({ code: 0, msg: 'ok', data })
}

/** list — 挂载列表（D3：team_id 传入时返回 ref_type='store'+ref_id=本店 与 ref_type='global'+ref_id=null 的并集；不传则查全量） */
export async function list(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '表单引擎配置仅老板可用')
  const { request, response } = ctx
  const body = actionBody(request)
  // 契约接线：本 action 的 schema 在此有运行期消费方（对象载荷下全放行，非对象载荷 400）
  await validateSchema(formMountListSchema, body, formMountListMessages)
  const teamId = body.team_id != null && body.team_id !== '' ? Number(body.team_id) : undefined
  const rows = await FormMountService.list(teamId)
  // 白名单投影出网：service 的 preload('formSchema') 结果拍平成单键 schema_name（取 name，
  // 关系缺失为 null），formSchema/form_schema 关系键彻底剔掉（「平铺单键」）。
  return response.json({ code: 0, msg: 'ok', data: FormMountTransformer.collection(rows), slots: MOUNT_SLOTS })
}

/** save — 新建/编辑挂载（D3：team_id → ref_type + ref_id + ordinal；ref_type 默认 'global'；仅 published 表单且 version ≤ current_version） */
export async function save(ctx: HttpContext & { auth_user: Actor }) {
  const ownerId = await assertAnyTeamOwner(ctx.auth_user, '表单引擎配置仅老板可用')
  const { request, response } = ctx
  const body = actionBody(request)
  const ref_type = String(body.ref_type ?? 'global')
  const ref_id = ref_type === 'global'
    ? null
    : (body.ref_id != null && body.ref_id !== '' ? Number(body.ref_id) : null)
  const mountId = body.id != null && body.id !== '' ? Number(body.id) : undefined
  // 变更前快照须在 service 原地改写前抓取；新建（无 id）为 null
  const before = auditSnapshot(mountId != null ? await FormMounts.find(mountId) : null)
  const row = await FormMountService.save({
    id: mountId,
    slot: String(body.slot ?? ''),
    ref_type,
    ref_id,
    ordinal: body.ordinal != null && body.ordinal !== '' ? Number(body.ordinal) : undefined,
    schema_id: Number(body.schema_id),
    version: Number(body.version),
    enabled: body.enabled as boolean | undefined,
    actorId: ownerId,
  })
  await audit({ user_id: ctx.auth_user?.id ?? null }, 'form_mount.save', 'form_mounts', row.id, before, auditSnapshot(row))
  // save 路径不带关系（FormMountService.save 返回未 preload 的行）⇒ 可直接走白名单投影
  return response.json({ code: 0, msg: 'ok', data: FormMountTransformer.item(row) })
}

/** delete — 删除挂载（店级覆盖删除后回退全局默认） */
export async function del(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '表单引擎配置仅老板可用')
  const { request, response } = ctx
  const body = actionBody(request)
  const id = Number(body.id)
  if (!id) return response.json({ code: 400, msg: '缺少 id' })
  await FormMountService.del(id)
  return response.json({ code: 0, msg: 'ok' })
}
