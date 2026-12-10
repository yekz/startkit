// FormSchemaService.ts — 表单库服务（Phase 1，全局资产）
// 三层解耦的第①层：form_schemas（草稿工作副本）+ form_schema_versions（发布快照）。
// 表单引擎不感知业务：无 team、无 slot；业务侧经 form_mounts 钉死 (schema_id, version) 引用。
//
// 状态机（canon form_schema_status）：draft → published / disabled；published → disabled；disabled → draft。
// 发布语义：current_version+1 并写不可变快照（含 name 快照，改名不影响历史版本展示）；
//           重复发布 = 以当前草稿内容再发一版（草稿与最新发布版内容一致时拒绝，防空转版本）。
import db from '@adonisjs/lucid/services/db'
import { DateTime } from 'luxon'
import FormSchemas from '../models/FormSchemas.js'
import FormSchemaVersions from '../models/FormSchemaVersions.js'
import type { AggregateRow } from './lib/query-rows.js'
import FormMounts from '../models/FormMounts.js'
import { err } from './util.js'
import { validateRules } from './FormSchemaValidator.js'
import { CAP } from './lib/limits.js'

/** 保存草稿（无 id 新建，有 id 更新）。published 表单可继续改草稿工作副本，再次发布即出新版本；disabled 不可编辑。 */
export async function save(params: {
  id?: number
  name: string
  description?: string | null
  form_rules: unknown
  actorId: number
}): Promise<FormSchemas> {
  const rulesJson = validateRules(params.form_rules)
  const nowIso = DateTime.now().toISO() ?? ''
  if (params.id) {
    const row = await FormSchemas.find(params.id)
    if (!row) throw err.notFound('表单不存在')
    if (row.status === 'disabled') throw err.badRequest('已停用表单不可编辑，请先恢复草稿')
    // published 可继续改草稿工作副本（线上挂载钉死的是版本快照，不受草稿影响），再次发布即出新版本
    row.name = params.name
    row.description = params.description ?? null
    row.form_rules = rulesJson
    row.updated_by = params.actorId
    row.updated_at = nowIso
    await row.save()
    return row
  }
  return await FormSchemas.create({
    name: params.name,
    description: params.description ?? null,
    form_rules: rulesJson,
    status: 'draft',
    current_version: 0,
    created_by: params.actorId,
    updated_by: params.actorId,
    created_at: nowIso,
    updated_at: nowIso,
  })
}

/** 发布：draft → published（或 published 再发新版）。事务内 version+1 + 写不可变快照。 */
export async function publish(schemaId: number, actorId: number): Promise<FormSchemas> {
  const schema = await FormSchemas.find(schemaId)
  if (!schema) throw err.notFound('表单不存在')
  if (schema.status === 'disabled') throw err.badRequest('已停用表单不可发布，请先恢复草稿')
  // 防重复发布空转版本：草稿内容与最新发布快照一致时拒绝
  if (schema.status === 'published' && schema.current_version > 0) {
    const latest = await FormSchemaVersions.query()
      .where('schema_id', schemaId).where('version', schema.current_version).first()
    if (latest && latest.form_rules === schema.form_rules) {
      throw err.badRequest('草稿内容与最新发布版本一致，无需重复发布')
    }
  }
  // 发布前再校验一次草稿结构（防历史脏数据直接进快照）
  const rulesJson = validateRules(schema.form_rules)
  return await db.transaction(async (trx) => {
    const newVersion = schema.current_version + 1
    const nowIso = DateTime.now().toISO() ?? ''
    await FormSchemaVersions.create({
      schema_id: schema.id,
      version: newVersion,
      name: schema.name,
      form_rules: rulesJson,
      created_by: actorId,
      created_at: nowIso,
    }, { client: trx })
    schema.current_version = newVersion
    schema.status = 'published'
    schema.updated_by = actorId
    schema.updated_at = nowIso
    await schema.useTransaction(trx).save()
    return schema
  })
}

/** 停用：draft/published → disabled（历史数据仍按快照可查，挂载解析视为未挂载由 FormMountService 负责）。 */
export async function disable(schemaId: number, actorId: number): Promise<FormSchemas> {
  const schema = await FormSchemas.find(schemaId)
  if (!schema) throw err.notFound('表单不存在')
  if (schema.status === 'disabled') throw err.badRequest('表单已处于停用状态')
  schema.status = 'disabled'
  schema.updated_by = actorId
  schema.updated_at = DateTime.now().toISO() ?? ''
  await schema.save()
  return schema
}

/** 恢复草稿：disabled → draft（published 不允许直接回 draft——编辑走「停用→恢复」或另存）。 */
export async function revertToDraft(schemaId: number, actorId: number): Promise<FormSchemas> {
  const schema = await FormSchemas.find(schemaId)
  if (!schema) throw err.notFound('表单不存在')
  if (schema.status !== 'disabled') throw err.badRequest('仅已停用表单可恢复草稿')
  schema.status = 'draft'
  schema.updated_by = actorId
  schema.updated_at = DateTime.now().toISO() ?? ''
  await schema.save()
  return schema
}

/**
 * 「有未发布草稿改动」判定（表单库列表页明显提醒）：
 * 草稿 form_rules 与最新发布版本快照 form_rules 字符串判等，口径与上方 publish 防空转的 `===` 同源。
 * current_version=0（从未发布）不入集合——该形态已由 status=draft 列表达，徽标只管「发过、又改了」；
 * version>0 但快照缺行（异常数据）按未发布计，提醒重发。
 */
export async function collectUnpublishedSchemaIds(rows: FormSchemas[]): Promise<Set<number>> {
  const withVersion = rows.filter((r) => Number(r.current_version) > 0)
  if (!withVersion.length) return new Set()

  const snapRows = await FormSchemaVersions.query()
    .whereIn('schema_id', withVersion.map((r) => Number(r.id)))
    .select('schema_id', 'version', 'form_rules')
  const latestBySchema = new Map<number, FormSchemaVersions>()
  for (const s of snapRows) {
    const prev = latestBySchema.get(Number(s.schema_id))
    if (!prev || Number(s.version) > Number(prev.version)) latestBySchema.set(Number(s.schema_id), s)
  }

  const out = new Set<number>()
  for (const r of withVersion) {
    const snap = latestBySchema.get(Number(r.id))
    if (!snap || snap.form_rules !== r.form_rules) out.add(Number(r.id))
  }
  return out
}

/** 版本快照列表（倒序）——挂载配置器「版本下拉」数据源 */
export async function listVersions(schemaId: number): Promise<FormSchemaVersions[]> {
  const schema = await FormSchemas.find(schemaId)
  if (!schema) throw err.notFound('表单不存在')
  return await FormSchemaVersions.query()
    .where('schema_id', schemaId)
    .orderBy('version', 'desc')
    .limit(CAP.SCHEMA_VERSION)
}

/** 取指定版本快照（业务提交校验 / 历史记录渲染用）。不存在返回 null。 */
export async function getVersionSnapshot(schemaId: number, version: number): Promise<FormSchemaVersions | null> {
  return await FormSchemaVersions.query()
    .where('schema_id', schemaId).where('version', version).first()
}

/** 软删除表单。前置：未被任何 form_mounts 引用（引用检查）。 */
export async function softDelete(schemaId: number): Promise<void> {
  const schema = await FormSchemas.query().where('id', schemaId).first()
  if (!schema) throw err.notFound('表单不存在')
  // 引用检查：被挂载引用则拒绝
  const refCount = await FormMounts.query().where('schema_id', schemaId).count('id as ref_count')
  if (Number((refCount as unknown as AggregateRow[])?.[0]?.ref_count) > 0) {
    throw err.badRequest('该表单已被挂载配置器引用，请先取消所有挂载后再删除')
  }
  // 真软删：写 deleted_at 即可（Lucid v22 无 SoftDeletes mixin，本仓的软删只是 AppBaseModel 读 scope）。
  // 不得硬删：已发布表单带 form_schema_versions 子行时硬删会被外键拦下 500；
  // 子行保留＝历史版本快照不丢，可复原。
  schema.deleted_at = DateTime.now().toISO() ?? ''
  await schema.save()
}
