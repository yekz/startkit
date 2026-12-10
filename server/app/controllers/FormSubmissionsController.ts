// FormSubmissionsController.ts — form_submission.*（表单填写记录）
// 权限：list → auth:['user'] + assertAnyTeamOwner（老板全局视图，判据＝成员表）；listForRef / resolveForRef / submit → auth:['store']（员工店域）
import type { HttpContext } from '@adonisjs/core/http'
import logger from '@adonisjs/core/services/logger'
import * as FormSubmissionService from '../services/FormSubmissionService.js'
import { actionBody } from '../api/action-body.js'
import { ApiError } from '../services/util.js'
import { FormSubmissionTransformer, FormMountTransformer } from '../transformers/form-engine.js'
import { assertAnyTeamOwner } from '../services/lib/owner-guard.js'

type Actor = { id: number; openid: string }


/** list — 老板全局数据视图（表单库「数据」tab）：七枚过滤 + 分页 + 四枚展示名批量注名 */
export async function list(ctx: HttpContext & { auth_user: Actor }) {
  await assertAnyTeamOwner(ctx.auth_user, '仅老板可查看全局表单提交记录')
  const { request, response } = ctx
  const body = actionBody(request)
  const num = (v: unknown) => (v != null && v !== '' ? Number(v) : undefined)
  const dateOk = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)
  // 多选筛选位＝正整数数组（脏值逐项剔除）；空数组与缺省同义＝不限表单
  const idsOk = (v: unknown): number[] | undefined => {
    if (!Array.isArray(v)) return undefined
    const ids = [...new Set(v.map((x) => Number(x)).filter((n) => Number.isFinite(n) && n > 0))]
    return ids.length ? ids : undefined
  }

  const { rows, total, page, pageSize } = await FormSubmissionService.listPaged({
    teamId: num(body.team_id),
    refType: body.ref_type ? String(body.ref_type) : undefined,
    schemaId: num(body.schema_id),
    schemaIds: idsOk(body.schema_ids),
    slot: body.slot ? String(body.slot) : undefined,
    submittedFrom: dateOk(body.submitted_from) ? body.submitted_from : undefined,
    submittedTo: dateOk(body.submitted_to) ? body.submitted_to : undefined,
    page: num(body.page),
    pageSize: num(body.page_size),
  })

  // 关联名表与业务行归属人：DB 读取在 service 侧（hydrateListNames），controller 只取注名结果进 TransformCtx
  const { teamNames, schemaNames, userNames, refTitles, refActors } = await FormSubmissionService.hydrateListNames(rows)

  return response.json({
    code: 0,
    msg: 'ok',
    data: {
      records: FormSubmissionTransformer.collection(rows, { teamNames, schemaNames, userNames, refTitles, refActors }),
      total,
      page,
      page_size: pageSize,
    },
  })
}

/** listForRef — 员工侧店域查询：按 teamId + refType + refIds[] 拉取关联提交，可选 slot 过滤 */
export async function listForRef(ctx: HttpContext & { auth_user: Actor }) {
  const { request, response } = ctx
  const body = actionBody(request)
  const teamId = Number(body.team_id)
  if (!teamId) return response.json({ code: 400, msg: '缺少 team_id' })
  const refType = String(body.ref_type ?? '')
  if (!refType) return response.json({ code: 400, msg: '缺少 ref_type' })
  const refIdsRaw = body.ref_ids
  if (!Array.isArray(refIdsRaw) || refIdsRaw.length === 0) {
    return response.json({ code: 400, msg: 'ref_ids 必须是非空数组' })
  }
  const refIds = refIdsRaw.map((id: unknown) => Number(id)).filter((n: number) => n > 0)
  const slot = body.slot ? String(body.slot) : undefined
  const rows = await FormSubmissionService.listForRef({ teamId, refType, refIds, slot })
  return response.json({ code: 0, msg: 'ok', data: FormSubmissionTransformer.collection(rows) })
}

/** resolveForRef — 前端 FormMountPanel 快捷接口：先 resolve 生效挂载，再拉取关联提交，一次往返搞定 */
export async function resolveForRef(ctx: HttpContext & { auth_user: Actor }) {
  const { request, response } = ctx
  const body = actionBody(request)
  const teamId = Number(body.team_id)
  if (!teamId) return response.json({ code: 400, msg: '缺少 team_id' })
  const slot = String(body.slot ?? '')
  if (!slot) return response.json({ code: 400, msg: '缺少 slot' })
  const refType = body.ref_type ? String(body.ref_type) : undefined
  const refId = body.ref_id != null && body.ref_id !== '' ? Number(body.ref_id) : undefined
  const shiftEndTime = body.shift_end_time != null && body.shift_end_time !== ''
    ? String(body.shift_end_time)
    : undefined
  const [mounts, submissions] = await Promise.all([
    FormSubmissionService.resolveMounts(slot, { teamId, refType, refId, shiftEndTime }),
    refType && refId
      ? FormSubmissionService.listForRef({ teamId, refType, refIds: [refId], slot })
      : Promise.resolve([]),
  ])

  // mounts 半边经 FormMountTransformer 白名单投影：preload('formSchema') 的关系对象拍平成
  // 单键 schema_name（取 name，关系缺失为 null），formSchema/form_schema 键不出网
  // （「平铺单键，三端同轮改」）。
  // submissions 半边与 listForRef 同走 FormSubmissionTransformer，两端口径一致。
  return response.json({
    code: 0,
    msg: 'ok',
    data: {
      mounts: mounts.map((m) => ({ mount: FormMountTransformer.item(m.mount), formRules: m.formRules })),
      submissions: FormSubmissionTransformer.collection(submissions),
    },
  })
}

/** submit — 保存单个 slot 的表单填写数据（幂等 updateOrCreate）。
 *  前端 body：{ team_id, slot, ref_type, ref_id, content: {...} }
 *  attach() 内部会按 slot + (team/ref_type/ref_id) resolve 生效挂载，校验内容，落库。
 *  校验拒绝（业务性 400）原样抛回调用方，另在服务端记一条低噪声留痕（见下）。
 */
export async function submit(ctx: HttpContext & { auth_user: Actor }) {
  const { request, response, auth_user } = ctx
  const body = actionBody(request)
  const teamId = Number(body.team_id)
  if (!teamId) return response.json({ code: 400, msg: '缺少 team_id' })
  const slot = String(body.slot ?? '')
  if (!slot) return response.json({ code: 400, msg: '缺少 slot' })
  const refType = String(body.ref_type ?? '')
  if (!refType) return response.json({ code: 400, msg: '缺少 ref_type' })
  const refId = Number(body.ref_id)
  if (!refId) return response.json({ code: 400, msg: '缺少 ref_id' })
  const content = (body.content && typeof body.content === 'object') ? (body.content as Record<string, unknown>) : {}
  const submittedBy = auth_user?.id ? Number(auth_user.id) : undefined

  let sub
  try {
    sub = await FormSubmissionService.attach({
      teamId,
      slot,
      refType,
      refId,
      content,
      submittedBy,
    })
  } catch (e: unknown) {
    // 业务性 400 留痕（P2  表单校验拒绝零日志）：attach 的校验拒绝只回端上一句文案，
    // 服务端既不 log 也不入 error_log ⇒ 员工报障「提示 X 但实际没 X」只能数据面现查。
    // 低噪声口径＝只记定位键（店/slot/参照/提交人）＋首条文案，不落整只 body；
    // ≥500 由 ApiController 的 ApiError 分支与 error_log 单源负责，此处不重复记。
    if (e instanceof ApiError && e.code === 400) {
      logger.warn(
        { team_id: teamId, slot, ref_type: refType, ref_id: refId, submitted_by: submittedBy, msg: e.message },
        '[form_submission.submit] 校验拒绝（业务性 400）',
      )
    }
    throw e
  }
  return response.json({ code: 0, msg: 'ok', data: sub })
}
