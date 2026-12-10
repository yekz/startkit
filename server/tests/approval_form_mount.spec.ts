// tests/approval_form_mount.spec.ts — 审批附加表单挂载验收（P0-5 红线）
//
// 背景：审批附加表单模板的 form_rules 曾误用 `{fields:[...],version:1}` 对象 + `key`/`label` 键
//   （form-create 风格），而引擎契约要求数组 + `field`/`title` → parseRules 抛「必须是数组」被
//   调用方静默吞掉 → 审批附加表单整体失效（内容丢弃 + 前端渲染不出）。
//
//   通用能力且零注册业务类型（`canon.d/data.capabilities.yaml` `domains: {}`）。
//   故本 spec 现存两条红线：
//   ① 审批表单模板常量形态合规（数组 + field/title），可直接过 validateRules；
//   ④ approval_flow 层挂载（审批附加表单的挂载形态）经 save() 可编辑，ref_type/ref_id 不丢。
//   其 subject 就是 approval_leave／approval_expense／approval_swap 三个挂载点，
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './factory_helper.js'
import { V1_FORM_RULES } from '../database/seeders/03_ApprovalFormSeeder.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const FormSchemas = (await import('../app/models/FormSchemas.js')).default
const FormSchemaVersions = (await import('../app/models/FormSchemaVersions.js')).default
const FormMounts = (await import('../app/models/FormMounts.js')).default
const FormSubmissions = (await import('../app/models/FormSubmissions.js')).default
const ApprovalFlows = (await import('../app/models/ApprovalFlows.js')).default
import { seedMember, memberIdOf } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()

/** 现役唯一挂载点（canon `form_mount_slot` 唯一值） */
const SLOT = 'task_complete'

test.group('审批附加表单挂载（P0-5 红线）', (group) => {
  let teamId = 0
  let ownerId = 0
  /** 本 spec 创建的 schema id（teardown 精确回收，避免全表 delete 污染种子挂载） */
  const createdSchemaIds: number[] = []
  /** 本 spec 创建的审批流 id（同上，精确回收） */
  const createdFlowIds: number[] = []

  group.setup(async () => {
    const team = await Teams.create({
      name: `审批表单测试店-${process.pid}`, address: '审批路1号', status: 'active', sort_order: 0, created_by: 1, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    teamId = team.id
    ownerId = Number(team.created_by) // teams 已无 owner_id 列（建档人即 created_by）
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
  })

  group.teardown(async () => {
    // 只清本 spec 自建的行（按 schema_id / 流 id 精确回收）——全表 delete 会抹掉种子挂载
    // （如 task_complete 的「任务完成表单」），污染依赖 seed 的其它 spec。
    if (createdSchemaIds.length) {
      await FormSubmissions.query().whereIn('schema_id', createdSchemaIds).delete()
      await FormMounts.query().whereIn('schema_id', createdSchemaIds).delete()
      await FormSchemaVersions.query().whereIn('schema_id', createdSchemaIds).delete()
      await FormSchemas.query().whereIn('id', createdSchemaIds).delete()
    }
    if (createdFlowIds.length) await ApprovalFlows.query().whereIn('id', createdFlowIds).delete()
    await FormSubmissions.query().where('team_id', teamId).delete()
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
  })

  test('① V1_FORM_RULES 形态合规：数组 + field/title，可过 validateRules', async () => {
    const parsed = JSON.parse(V1_FORM_RULES) as unknown
    assert.ok(Array.isArray(parsed), 'V1_FORM_RULES 必须是数组（引擎契约），实际为对象')
    assert.ok((parsed as any[]).length > 0, 'V1_FORM_RULES 不能为空数组')
    for (const r of parsed as any[]) {
      assert.equal(typeof r.field, 'string', '字段必须有 field（引擎契约，非 key）')
      assert.equal(typeof r.title, 'string', '字段必须有 title（引擎契约，非 label）')
      assert.equal(r.key, undefined, '不得残留 form-create 风格的 key 键')
      assert.equal(r.label, undefined, '不得残留 form-create 风格的 label 键')
    }
    // 过 validateRules（保存/发布前的唯一合法构造入口）
    const { validateRules } = await import('../app/services/FormSchemaValidator.js')
    assert.doesNotThrow(() => validateRules(parsed))
  })

  test('④ approval_flow 层挂载可编辑：save() 不再报「ref_type 非法」且 ref_id 不丢', async () => {
    const { save } = await import('../app/services/FormMountService.js')
    const { VALUES } = await import('../app/canon-enums.generated.js')

    // 前置：ref_type 必须落在 canon 枚举内（旧值 approval_form 曾在此处恒被拒）
    assert.ok(
      (VALUES.form_mount_ref_type as readonly string[]).includes('approval_flow'),
      'approval_flow 必须在 form_mount_ref_type 枚举内',
    )

    // 审批引擎零业务类型后，挂载点只剩 task_complete；本条只钉「approval_flow 层的行可经 save() 编辑」
    // 这一机制（新业务类型挂入时复用同一层），不再依赖任何审批业务类型或 approval_* 挂载点。
    const now = nowISO()
    const flow = await ApprovalFlows.create({
      team_id: null, business_type: 'approval_probe', name: `审批挂载探针流-${process.pid}`,
      version: 1, is_active: true, definition: '{"nodes":[],"policies":{},"rules":{}}',
      created_by: ownerId, updated_by: ownerId, created_at: now, updated_at: now,
    } as any)
    createdFlowIds.push(flow.id)

    const schema = await FormSchemas.create({
      name: `审批挂载探针表单-${Date.now()}`, description: 'approval_flow 层可编辑探针',
      form_rules: V1_FORM_RULES, status: 'published', current_version: 1,
      created_by: ownerId, updated_by: ownerId, created_at: now, updated_at: now,
    } as any)
    createdSchemaIds.push(schema.id)
    await FormSchemaVersions.create({
      schema_id: schema.id, version: 1, name: '审批挂载探针表单 v1', form_rules: V1_FORM_RULES,
      created_by: ownerId, created_at: now,
    } as any)

    // 复刻审批附加表单的挂载形态：ref_type=approval_flow + ref_id=审批流主键
    const mount = await FormMounts.create({
      slot: SLOT, ref_type: 'approval_flow', ref_id: Number(flow.id), ordinal: 0,
      schema_id: schema.id, version: 1, enabled: true,
      created_by: ownerId, updated_by: ownerId, created_at: now, updated_at: now,
    } as any)

    // 以该挂载现有形态重新保存（管理端「编辑→保存」路径）：不应抛 ref_type/ref_id 非法
    const saved = await save({
      id: mount.id,
      slot: SLOT,
      ref_type: mount.ref_type,
      ref_id: mount.ref_id ?? null,
      schema_id: schema.id,
      version: 1,
      actorId: ownerId,
    })
    assert.equal(saved.ref_type, 'approval_flow', '保存后 ref_type 应保持 approval_flow')
    assert.equal(Number(saved.ref_id), Number(mount.ref_id), '保存后 ref_id 不应丢失')
  })
})
