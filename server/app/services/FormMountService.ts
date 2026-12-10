// FormMountService.ts — 挂载配置器服务（D3：多引用目标升级版）
// 三层解耦的第③层：form_mounts（slot → 钉死 schema_id + version）。
// 业务模块只认 slot；表单引擎不感知业务。挂载引用约束：
//   · 仅 status=published 的表单可被挂载；
//   · version 必须 ≤ 表单 current_version 且对应快照真实存在（钉死后不自动跟随新版）。
// 解析顺序（层级单源 MOUNT_TIER_ORDER，低→高）：global < approval_form < approval_flow < team < task_template；
// 生效集取最高层，层内按 ordinal。enabled=false 视同未挂载。
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import FormMounts from '../models/FormMounts.js'
import FormSchemas from '../models/FormSchemas.js'
import { VALUES } from '../canon-enums.generated.js'
import { err } from './util.js'
import { MOUNT_SLOTS } from './FormSchemaValidator.js'
import { getVersionSnapshot } from './FormSchemaService.js'

const REF_TYPES: readonly string[] = VALUES.form_mount_ref_type ?? []

/** 挂载层级优先单源（升序）：生效集只保留现存挂载中的最高层，层内按 ordinal。
  *  读侧 resolveMount 与写侧 FormSubmissionService.resolveMounts 共用。
 *  本数组是「顺序」单源而非 canon 枚举副本（canon form_mount_ref_type 的取值顺序≠层级顺序）；
 *  值集与枚举相等的形态已在 tests/test_structural_governance.py G-2③②′ 判定名册登记在案。 */
export const MOUNT_TIER_ORDER = ['global', 'approval_form', 'approval_flow', 'store', 'task_template'] as const
export function mountTier(refType: string): number {
  return MOUNT_TIER_ORDER.indexOf(refType as (typeof MOUNT_TIER_ORDER)[number])
}

interface MountOrderable {
  ref_type: string
  ordinal?: number
  id?: number
  schema_id?: number
  version?: number
}

/** 生效集 = 最高层级全集，层内 ordinal asc、id asc 稳定序；同 schema-version 去重保先进。 */
export function resolveEffectiveMounts<T extends MountOrderable>(rows: T[]): T[] {
  if (!rows.length) return []
  const top = Math.max(...rows.map((r) => mountTier(r.ref_type)))
  const tiered = rows.filter((r) => mountTier(r.ref_type) === top)
  tiered.sort((a, b) => (a.ordinal ?? 0) - (b.ordinal ?? 0) || (a.id ?? 0) - (b.id ?? 0))
  const seen = new Set<string>()
  return tiered.filter((r) => {
    const key = `${r.schema_id}-${r.version}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

/** 审批 slot → 全局审批流（team_id IS NULL）反查挂载引用：
 *  审批附加表单以 approval_flow + ref_id=全局流 id 播种）。读/写两侧共用，禁各写一份。 */
export async function approvalFlowRefBySlot(slot: string): Promise<{ ref_type: string; ref_id: number } | null> {
  if (!slot.startsWith('approval_')) return null
  const { default: ApprovalFlows } = await import('../models/ApprovalFlows.js')
  const flow = await ApprovalFlows.query()
    .where('business_type', slot.slice('approval_'.length))
    .whereNull('team_id')
    .first()
  return flow ? { ref_type: 'approval_flow', ref_id: Number(flow.id) } : null
}

/** 保存挂载（无 id 新建，有 id 更新）。唯一口径镜像 uk_mount：NULL ref 层同 slot 仅一条；非 NULL ref 层同三元组仅同 schema 唯一（一槽多表单合法）。 */
export async function save(params: {
  id?: number
  slot: string
  ref_type: string
  ref_id?: number | null
  ordinal?: number
  schema_id: number
  version: number
  enabled?: boolean
  actorId: number
}): Promise<FormMounts> {
  const { slot, ref_type, schema_id, version, actorId } = params
  const refId = params.ref_id ?? null
  const ordinal = params.ordinal ?? 0

  if (!MOUNT_SLOTS.includes(slot)) {
    throw err.badRequest(`挂载点非法（${slot}），允许：${MOUNT_SLOTS.join('/')}`)
  }
  if (!REF_TYPES.includes(ref_type)) {
    throw err.badRequest(`ref_type 非法（${ref_type}），允许：${REF_TYPES.join('/')}`)
  }
  // 无目标主键的层：global 与 approval_form（审批单全局默认，03 种子形态）ref_id 恒 null
  const NULL_REF_TYPES: readonly string[] = ['global', 'approval_form']
  if (NULL_REF_TYPES.includes(ref_type) && refId !== null) {
    throw err.badRequest(`ref_type=${ref_type} 时 ref_id 必须为 null`)
  }
  if (!NULL_REF_TYPES.includes(ref_type) && (refId === null || !Number.isInteger(refId))) {
    throw err.badRequest('ref_id 非法')
  }
  if (!Number.isInteger(ordinal) || ordinal < 0) {
    throw err.badRequest('ordinal 必须为 ≥0 的整数')
  }
  const schema = await FormSchemas.find(schema_id)
  if (!schema) throw err.badRequest('挂载的表单不存在')
  if (schema.status !== 'published') throw err.badRequest('仅已发布表单可被挂载')
  if (!Number.isInteger(version) || version < 1 || version > schema.current_version) {
    throw err.badRequest(`版本号非法（须为 1~${schema.current_version} 的已发布版本）`)
  }
  const snap = await getVersionSnapshot(schema_id, version)
  if (!snap) throw err.badRequest(`版本 v${version} 快照不存在`)
  const enabled = params.enabled !== false

  return await db.transaction(async (trx) => {
    // 查重镜像 uk_mount [slot, ref_type, ref_id, schema_id]：NULL ref 唯一键不去重，
    // 显式按 (slot, ref_type, null) 整三元组查（「同 slot 全局默认仅一条」业务规则）；
    // 非 NULL ref 只禁同 schema 重复（一槽多表单=同三元组挂不同 schema 合法，canon 注释口径）。
    const dupQ = FormMounts.query().where('slot', slot).where('ref_type', ref_type).useTransaction(trx)
    if (refId === null) dupQ.whereNull('ref_id')
    else dupQ.where('ref_id', refId).where('schema_id', schema_id)
    if (params.id) dupQ.where('id', '!=', params.id)
    const dup = await dupQ.first()
    if (dup) throw err.conflict('该挂载点已存在配置，请直接编辑现有挂载')
    const nowIso = DateTime.now().toISO() ?? ''
    if (params.id) {
      const row = await FormMounts.find(params.id)
      if (!row) throw err.notFound('挂载配置不存在')
      if (row.slot !== slot) throw err.badRequest('挂载点不可变更，请删除后新建')
      if (row.ref_type !== ref_type) throw err.badRequest('挂载目标类型不可变更，请删除后新建')
      row.ref_id = refId
      row.ordinal = ordinal
      row.schema_id = schema_id
      row.version = version
      row.enabled = enabled
      row.updated_by = actorId
      row.updated_at = nowIso
      await row.useTransaction(trx).save()
      return row
    }
    return await FormMounts.create({
      slot,
      ref_type,
      ref_id: refId,
      ordinal,
      schema_id,
      version,
      enabled,
      created_by: actorId,
      updated_by: actorId,
      created_at: nowIso,
      updated_at: nowIso,
    }, { client: trx })
  })
}

/** 解析某店某 slot 的生效挂载（首行）：与写侧 resolveMounts 同一候选集、同一层级单源
 *  resolveEffectiveMounts（层级优先、层内 ordinal），保证「员工看到的 = 提交写进去的」。 */
export async function resolveMount(
  slot: string,
  teamId: number,
  // 形参位保留（调用面统一传 { shiftEndTime }）：本函数不再消费它——
  _options: { shiftEndTime?: string | null } = {},
): Promise<FormMounts | null> {
  // `task_complete` 一值），故本函数不再产生 task_template 级候选。
  const flowRef = await approvalFlowRefBySlot(slot)

  const rows = await FormMounts.query()
    .where('slot', slot)
    .where('enabled', true)
    .where((qq) => {
      qq.where({ ref_type: 'global' })
        .orWhere({ ref_type: 'approval_form' })
        .orWhere({ ref_type: 'store', ref_id: teamId })
      if (flowRef) {
        qq.orWhere({ ref_type: flowRef.ref_type, ref_id: flowRef.ref_id })
      }
    })

  return resolveEffectiveMounts(rows)[0] ?? null
}

/** 解析某店全部已注册 slot 的生效挂载（打卡页一次拉齐）。 */
export async function resolveAllMounts(teamId: number): Promise<Record<string, FormMounts>> {
  const out: Record<string, FormMounts> = {}
  for (const slot of MOUNT_SLOTS) {
    const m = await resolveMount(slot, teamId)
    if (m) out[slot] = m
  }
  return out
}

export interface ResolvedMount {
  slot: string
  schema_id: number
  schema_version: number
  form_rules: unknown
}

/** 员工侧解析：批量拉取指定 slots 的生效挂载（店级覆盖优先），每条附带 form_rules 快照。 */
export async function resolveForStaff(
  teamId: number,
  slots: string[],
  options: { shiftEndTime?: string | null } = {},
): Promise<ResolvedMount[]> {
  const out: ResolvedMount[] = []
  for (const slot of slots) {
    const mount = await resolveMount(slot, teamId, options)
    if (!mount) continue
    const snap = await getVersionSnapshot(mount.schema_id, mount.version)
    if (!snap) continue
    let parsedRules: unknown
    if (typeof snap.form_rules === 'string') {
      try { parsedRules = JSON.parse(snap.form_rules) } catch { parsedRules = null }
    } else {
      parsedRules = snap.form_rules ?? null
    }
    out.push({
      slot,
      schema_id: mount.schema_id,
      schema_version: mount.version,
      form_rules: parsedRules,
    })
  }
  return out
}

/** 挂载列表（teamId 传入时含全局默认 + 该店覆盖；不传查全部）。 */
export async function list(teamId?: number): Promise<FormMounts[]> {
  let q = FormMounts.query()
  if (teamId != null) {
    q = q.where((qq) =>
      qq.where('ref_type', 'store').where('ref_id', teamId)
        .orWhere('ref_type', 'global').whereNull('ref_id')
    )
  }
  return await q.preload('formSchema', (sq) => sq.select('id', 'name', 'status', 'current_version'))
    .orderBy('slot').orderBy('ref_type')
    .exec()
}

/** 删除挂载（店级覆盖删除后该店回退全局默认）。 */
export async function del(id: number): Promise<void> {
  const row = await FormMounts.find(id)
  if (!row) throw err.notFound('挂载配置不存在')
  await row.delete()
}
