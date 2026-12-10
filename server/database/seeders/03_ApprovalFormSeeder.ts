// ApprovalFormSeeder.ts — Phase 统一：预置 4 个审批表单模板（v1，仅备注长文本字段）
// 部署须单独执行：node ace db:seed --files=database/seeders/03_ApprovalFormSeeder.ts
// 依赖 BaselineSeeder（users.owner 存在）、ApprovalFlowSeeder（approval_flows 已落盘）

import db from '@adonisjs/lucid/services/db'
import FormSchemas from '../../app/models/FormSchemas.js'
import FormSchemaVersions from '../../app/models/FormSchemaVersions.js'
import FormMounts from '../../app/models/FormMounts.js'
import ApprovalFlows from '../../app/models/ApprovalFlows.js'
import { validateRules } from '../../app/services/FormSchemaValidator.js'

// ── 审批表单模板定义 ──────────────────────────
// U-P2-01：挂载 ref_type 必须与 canon 枚举 `form_mount_ref_type` 一致。
// 旧值 'approval_form' 不在枚举内（仅 global/team/task_template/approval_flow），
// 导致 FormMountService.save() 按枚举校验时恒抛「ref_type 非法」→ 管理端挂载**不可编辑**。
// 现对齐为 'approval_flow' + ref_id 指向对应全局审批流（FormMountService 要求非 global 的
// ref_type 必须带正整数 ref_id）。
// 只余存活槽位 ⇒ 三枚审批槽不再播种（本表为空）。迁移 133／150 仍 import 本常量，
// 空集使其循环成为 no-op（历史迁移不改写）；新 kind 挂入时在此补该型的槽位定义。
export const APPROVAL_SLOTS: Array<{ slot: string; business_type: string; name: string; desc: string }> = []

// 统一 v1 表单定义：仅一个 remark 长文本字段
// form_rules 为表单引擎契约形态（JSON 数组，字段键 field/title）。
// 必须经 validateRules() 产出（唯一合法构造入口）：它保证数组形态 + 自动补 field，
// 与 FormSubmissionsController.resolveForRef / FormSubmissionService.attach 的
// parseRules 契约一致——直接 JSON.stringify 手写对象会被 parseRules 拒（审批表单整体失效）。
export const V1_FORM_RULES = validateRules([
  {
    field: 'remark',
    title: '备注',
    type: 'textarea',
    placeholder: '请填写审批备注说明...',
    required: false,
  },
])

export default class ApprovalFormSeeder {
  async run() {
    // 删除旧数据（幂等）
    await FormMounts.query().whereIn('slot', APPROVAL_SLOTS.map((s) => s.slot)).delete()
    await FormSchemas.query().whereIn('name', APPROVAL_SLOTS.map((s) => s.name)).delete()

    // 取 owner 作为 created_by（BaselineSeeder 保证存在）
    let ownerId: number | undefined
    try {
      const [rows] = await db.rawQuery(
        "SELECT id FROM users WHERE openid = 'owner' OR username = 'owner' LIMIT 1",
        [],
      )
      ownerId = (rows as any[])[0]?.id
    } catch {
      ownerId = 1
    }

    for (const { slot, business_type, name, desc } of APPROVAL_SLOTS) {
      // form_schemas
      const schema = await FormSchemas.create({
        name,
        description: desc,
        form_rules: V1_FORM_RULES,
        status: 'published',
        current_version: 1,
        created_by: ownerId,
        updated_by: ownerId,
      })

      // form_schema_versions
      await FormSchemaVersions.create({
        schema_id: schema.id,
        version: 1,
        name: `${name} v1`,
        form_rules: V1_FORM_RULES,
        created_by: ownerId,
      })

      // U-P2-01：ref_id 指向全局审批流（枚举要求非 global 必须带正整数 ref_id）。
      // 取不到流时不落挂载（写 ref_id=null 的 approval_flow 行会被 save() 再拒，等于制造坏数据），
      // 只告警——全局流由 02_ApprovalFlowSeeder / 迁移 132 保证，本分支属异常场景。
      const flow = await ApprovalFlows.query()
        .where('business_type', business_type)
        .whereNull('team_id')
        .first()
      if (!flow) {
        console.warn(`[ApprovalFormSeeder] ⚠️ ${slot} 跳过挂载：未找到 business_type=${business_type} 的全局审批流`)
        continue
      }

      // form_mounts（关联 slot → schema.version=1）
      await FormMounts.create({
        slot,
        ref_type: 'approval_flow',
        ref_id: Number(flow.id),
        ordinal: 0,
        schema_id: schema.id,
        version: 1,
        enabled: true,
        created_by: ownerId,
        updated_by: ownerId,
      })

      console.log(`[ApprovalFormSeeder] ${slot} → schema#${schema.id} v1 mounted（approval_flow#${flow.id}）`)
    }

    console.log('[ApprovalFormSeeder] ✓ 4 个审批表单模板已落盘')
  }
}
