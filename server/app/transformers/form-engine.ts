// transformers/form-engine.ts — 表单引擎四张表 → API 视图（显式白名单出网）
//
// 职责：表单引擎四张表 → API 视图（显式白名单出网）；controller 出网一律经本层白名单，禁直吐 Lucid 实例。
// 投影的响应面：
//   form_schema.{list,show,save,publish,disable,revertDraft} → FormSchemaRowDTO
//   form_schema.versions                                     → FormSchemaVersionRowDTO
//   form_mount.{list,save} 与 form_submission.resolveForRef 的 mount
//                                                          → FormMountRowDTO
//   form_submission.{list,listForRef}                        → FormSubmissionRowDTO
//
// 字段表单一事实源 = `wire.ts`（三端 action-contract 的 out 同款），本文件不声明第二份。
//
// 刻意不纳入白名单的列与理由：
//   · FormSchemas/FormSchemaVersions/FormMounts 的 `created_by`／`updated_by` 与
//     FormSchemas.deleted_at：存的是内部 user id（展示名要 join）、软删列经全局 scope 后恒 null，两端零读方；
//     写侧仍在 service 里逐处赋值，落库列不受影响（`form_schemas_service` 侧断言读模型行）。
//   · FormSubmissions.task_instance_id —— 内部回链列，全仓零读方（admin-web / miniprogram /
//     Japa / MP 桥测试均未取；PunchService.spec 读的是 db.all 裸行，不经 HTTP）。
//   · FormSubmissions.formSchema / FormMounts.formSchema / NotifyChannels.user 等 preload
//     关系对象一律不出网（平铺单键）：挂载表单名拍平成
//     FormMountRowDTO.schema_name（取 formSchema.name，关系缺失为 null），消费方
//     （form_mount.list / form_submission.resolveForRef）经本层投影出网；通知通道收件人
//     展示名同口径见 transformers/notify-channel.ts。
//
// 三条硬约束（base.ts）：纯函数 / 不发 DB 查询 / 不读 HttpContext；显式列字段，无 ...rest。
import { BaseTransformer, type TransformCtx } from './base.js'
import type { FormSchemaRowDTO, FormSchemaVersionRowDTO, FormMountRowDTO, FormSubmissionRowDTO } from './wire.js'
import type FormSchemas from '../models/FormSchemas.js'
import type FormSchemaVersions from '../models/FormSchemaVersions.js'
import type FormMounts from '../models/FormMounts.js'
import type FormSubmissions from '../models/FormSubmissions.js'

/**
 * form_schemas 行 → 出网视图（草稿工作副本 `form_rules` 按库内原样出网 = JSON 串，
 * 解析归各端渲染层，禁在服务端派生第二形态）。
 */
class _FormSchemaTransformer extends BaseTransformer<FormSchemas, FormSchemaRowDTO> {
  item(src: FormSchemas, ctx?: TransformCtx): FormSchemaRowDTO {
    const unpublished = ctx?.unpublishedSchemaIds as Set<number> | undefined
    return {
      id: src.id,
      name: src.name,
      description: src.description ?? null,
      form_rules: src.form_rules,
      status: src.status,
      current_version: src.current_version,
      created_at: src.created_at ?? null,
      updated_at: src.updated_at ?? null,
      has_unpublished_changes: unpublished?.has(Number(src.id)) ?? false,
    }
  }
}

export const FormSchemaTransformer = new _FormSchemaTransformer()

/**
 * form_schema_versions 快照行 → 出网视图（挂载配置器「版本下拉」数据源）。
 * 快照不可变：name 保留发布时旧名，故逐列显式出网、禁与主表列混用。
 */
class _FormSchemaVersionTransformer extends BaseTransformer<FormSchemaVersions, FormSchemaVersionRowDTO> {
  item(src: FormSchemaVersions): FormSchemaVersionRowDTO {
    return {
      id: src.id,
      schema_id: src.schema_id,
      version: src.version,
      name: src.name,
      form_rules: src.form_rules,
      created_at: src.created_at ?? null,
    }
  }
}

export const FormSchemaVersionTransformer = new _FormSchemaVersionTransformer()

/**
 * form_mounts 行 → 出网视图（接 `form_mount.list`／`form_mount.save` 与
 * `form_submission.resolveForRef` 的 mount 半边）。
 * `schema_name` = 平铺单键：list/resolveForRef 侧 preload('formSchema') 带出取 name；
 * save 路径无 preload（未加载的关系访问为 undefined）→ null。关系对象本身不出网。
 */
class _FormMountTransformer extends BaseTransformer<FormMounts, FormMountRowDTO> {
  item(src: FormMounts): FormMountRowDTO {
    const rel = (src as unknown as { formSchema?: { name?: string } | null }).formSchema ?? null
    return {
      id: src.id,
      slot: src.slot,
      ref_type: src.ref_type,
      ref_id: src.ref_id ?? null,
      ordinal: src.ordinal,
      schema_id: src.schema_id,
      version: src.version,
      // enabled 由 AppBaseModel booleanColumns 统一 cast，此处不再归一（恒 boolean 出网）
      enabled: src.enabled,
      schema_name: rel?.name ?? null,
      created_at: src.created_at ?? null,
      updated_at: src.updated_at ?? null,
    }
  }
}

export const FormMountTransformer = new _FormMountTransformer()

/**
 * form_submissions 行 → 出网视图（员工回显 + 老板全局列表共用同一投影，两端读法不分叉）。
 *
 * 四枚展示平铺键（表单库「数据」tab）经 TransformCtx 批量注名（notify-channel 先例）：
 *   · 仅 `form_submission.list` 通路传 ctx（schemaNames/teamNames/userNames/refTitles/refActors 由
 *     FormSubmissionService.hydrateListNames 一次 whereIn 查好注入，禁 N+1）；`listForRef`／`resolveForRef` 不传＝全 null。
 *     不传 ctx（员工通路）时该键为 null，禁把 `#id` 文案推给端上。
 *     再回落业务行归属人（`refActors`）。归属人 id 只用于查名，不出网。
 */
class _FormSubmissionTransformer extends BaseTransformer<FormSubmissions, FormSubmissionRowDTO> {
  item(src: FormSubmissions, ctx?: TransformCtx): FormSubmissionRowDTO {
    const schemaNames = ctx?.schemaNames as Map<number, string> | undefined
    const teamNames = ctx?.teamNames as Map<number, string> | undefined
    const userNames = ctx?.userNames as Map<number, string> | undefined
    const refTitles = ctx?.refTitles as Map<string, Map<number, string>> | undefined
    const refActors = ctx?.refActors as Map<string, Map<number, number>> | undefined
    const submittedById = src.submitted_by == null ? 0 : Number(src.submitted_by)
    const actorId = refActors?.get(src.ref_type)?.get(Number(src.ref_id)) ?? 0
    const submitterName = (submittedById > 0 ? userNames?.get(submittedById) : null)
      ?? (actorId > 0 ? userNames?.get(actorId) : null)
      ?? null
    return {
      id: src.id,
      team_id: src.team_id,
      slot: src.slot,
      ref_type: src.ref_type,
      ref_id: src.ref_id,
      schema_id: src.schema_id,
      schema_version: src.schema_version,
      content: src.content,
      ai_result: src.ai_result ?? null,
      ai_status: src.ai_status ?? null,
      submitted_by: src.submitted_by ?? null,
      submitted_at: src.submitted_at ?? null,
      created_at: src.created_at ?? null,
      updated_at: src.updated_at ?? null,
      schema_name: schemaNames?.get(Number(src.schema_id)) ?? null,
      team_name: teamNames?.get(Number(src.team_id)) ?? null,
      submitter_name: submitterName,
      ref_title: refTitles ? refTitles.get(src.ref_type)?.get(Number(src.ref_id)) ?? `#${src.ref_id}` : null,
    }
  }
}

export const FormSubmissionTransformer = new _FormSubmissionTransformer()
