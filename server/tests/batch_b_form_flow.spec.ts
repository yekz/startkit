// tests/batch_b_form_flow.spec.ts — 批次B 红线（U-P2-01 / U-P2-02 / U-P2-10）
// 见 docs/方案/-必然触发缺陷批次B方案.md §三
//
// U-P2-01：种子挂载 ref_type='approval_form' 不在枚举 → FormMountService.save 必 400，
//          挂载永不可编辑。红线 = approval_form 行经 save 更新必须成功。
// U-P2-02：读侧 resolveMount（CASE+limit1 无视 ordinal）与写侧 resolveMounts（混层全返、
//          ordinal 优先）两套优先级 → 显示A表/提交写B表。红线 = 同入参读侧行 === 写侧[0]，
//          且生效集只含最高层。
// U-P2-10：FlowEngine.evaluateCondition 缺失短路 + eq/ne 宽松相等。红线 = 纯函数矩阵。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const FormSchemas = (await import('../app/models/FormSchemas.js')).default
const FormSchemaVersions = (await import('../app/models/FormSchemaVersions.js')).default
const FormMounts = (await import('../app/models/FormMounts.js')).default
const FormSubmissions = (await import('../app/models/FormSubmissions.js')).default
const ApprovalFlows = (await import('../app/models/ApprovalFlows.js')).default

const { VALUES } = await import('../app/canon-enums.generated.js')
const { validateRules } = await import('../app/services/FormSchemaValidator.js')
import { seedMember, memberIdOf } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()
const RULES = validateRules([{ field: 'remark', title: '备注', type: 'textarea', required: false }])

async function makeSchemaVersion(name: string, ownerId: number, versions: number[] = [1]) {
  const now = nowISO()
  const schema = await FormSchemas.create({
    name: `${name}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    description: name, form_rules: RULES, status: 'published',
    current_version: Math.max(...versions),
    created_by: ownerId, updated_by: ownerId, created_at: now, updated_at: now,
  } as any)
  for (const v of versions) {
    await FormSchemaVersions.create({
      schema_id: schema.id, version: v, name: `${name} v${v}`, form_rules: RULES,
      created_by: ownerId, created_at: now,
    } as any)
  }
  return schema
}

async function makeMount(p: {
  slot: string; ref_type: string; ref_id: number | null; ordinal: number
  schema_id: number; version?: number; ownerId: number
}) {
  const now = nowISO()
  return await FormMounts.create({
    slot: p.slot, ref_type: p.ref_type, ref_id: p.ref_id, ordinal: p.ordinal,
    schema_id: p.schema_id, version: p.version ?? 1, enabled: true,
    created_by: p.ownerId, updated_by: p.ownerId, created_at: now, updated_at: now,
  } as any)
}

test.group('批次B 表单挂载与流程引擎红线', (group) => {
  let teamId = 0
  let ownerId = 0
  const createdSchemaIds: number[] = []
  const createdMountIds: number[] = []
  const createdFlowIds: number[] = []

  group.setup(async () => {
    const team = await Teams.create({
      name: `批次B测试店-${process.pid}`, address: '批次路1号', status: 'active', sort_order: 0, created_by: 1, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    teamId = team.id
    ownerId = Number(team.created_by) // teams 已无 owner_id 列（建档人即 created_by）
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
  })

  group.teardown(async () => {
    if (createdMountIds.length) await FormMounts.query().whereIn('id', createdMountIds).delete()
    if (createdSchemaIds.length) {
      await FormSubmissions.query().whereIn('schema_id', createdSchemaIds).delete()
      await FormMounts.query().whereIn('schema_id', createdSchemaIds).delete()
      await FormSchemaVersions.query().whereIn('schema_id', createdSchemaIds).delete()
      await FormSchemas.query().whereIn('id', createdSchemaIds).delete()
    }
    // whereLike 在 MySQL 上会加 COLLATE utf8_bin（与 utf8mb4 列不兼容，teardown 报 1253）→ whereRaw 走列默认 collation
    await FormMounts.query().whereRaw('`slot` LIKE ?', ['batch_b_probe_%']).delete()
    await FormMounts.query().where('slot', 'approval_batch_b_probe').delete()
    if (createdFlowIds.length) await ApprovalFlows.query().whereIn('id', createdFlowIds).delete()
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
  })

  // ── U-P2-01 枚举补 approval_form：种子挂载可编辑 ──────────────
  test('U-P2-01: approval_form 在 form_mount_ref_type 枚举内', async () => {
    assert.ok(
      (VALUES.form_mount_ref_type as string[]).includes('approval_form'),
      'canon 枚举必须含 approval_form（种子与提交侧无条件匹配的真实语义）',
    )
  })

  test('U-P2-01: approval_form 挂载行经 save() 编辑必须成功（修复前 400）', async () => {
    const { save } = await import('../app/services/FormMountService.js')
    // 它没有预置 approval_form 层挂载（种子行是 task_template 层），故 dup 干扰隔离如旧。
    const schema = await makeSchemaVersion('批次B可编辑挂载', ownerId, [1, 2])
    createdSchemaIds.push(schema.id)
    const mount = await makeMount({
      slot: 'task_complete', ref_type: 'approval_form', ref_id: null, ordinal: 0,
      schema_id: schema.id, version: 1, ownerId,
    })
    createdMountIds.push(mount.id)

    const saved = await save({
      id: mount.id, slot: 'task_complete', ref_type: 'approval_form', ref_id: null,
      ordinal: 7, schema_id: schema.id, version: 2, actorId: ownerId,
    })
    assert.equal(saved.id, mount.id, 'save 应更新原行而非报错')
    assert.equal(saved.ordinal, 7)
    assert.equal(saved.version, 2)
  })

  // ── U-P2-02 读写优先级单源 ────────────────────────────────────
  test('U-P2-01/02 合并口径: approval_flow 层挂载（种子形态），读侧 resolveMount 与写侧 resolveMounts 命中同一行', async () => {
    const { resolveMount, approvalFlowRefBySlot } = await import('../app/services/FormMountService.js')
    const { resolveMounts } = await import('../app/services/FormSubmissionService.js')
    // 自带夹具复刻 03 seeder 形态（不依赖种子数据——全量顺序下他人 spec 可清掉 approval_leave 挂载）
    const now = nowISO()
    const flow = await ApprovalFlows.create({
      team_id: null, business_type: 'batch_b_probe', name: `批次B探针流-${process.pid}`,
      version: 1, is_active: true, definition: '{"nodes":[],"policies":{},"rules":{}}',
      created_by: ownerId, updated_by: ownerId, created_at: now, updated_at: now,
    } as any)
    createdFlowIds.push(flow.id)
    const schema = await makeSchemaVersion('批次B审批挂载', ownerId)
    createdSchemaIds.push(schema.id)
    const seedMount = await makeMount({
      slot: 'approval_batch_b_probe', ref_type: 'approval_flow', ref_id: Number(flow.id),
      ordinal: 0, schema_id: schema.id, ownerId,
    })
    createdMountIds.push(seedMount.id)

    const flowRef = await approvalFlowRefBySlot('approval_batch_b_probe')
    assert.deepEqual(flowRef, { ref_type: 'approval_flow', ref_id: Number(flow.id) }, 'slot→全局流反查单源须给出挂载引用')

    const readRow = await resolveMount('approval_batch_b_probe', teamId)
    assert.ok(readRow, '读侧必须命中 approval_flow 挂载（修复前 conds 缺 approval_flow → null，读写分叉复现点）')
    assert.equal(readRow!.id, seedMount.id)
    const resolved = await resolveMounts('approval_batch_b_probe', { teamId })
    assert.ok(resolved.length, '写侧应解析出审批附加表单')
    assert.equal(resolved[0]!.mount.id, readRow!.id, '同入参读侧行 === 写侧[0]（approval_flow 层跨读写单源成立）')
  })

  test('U-P2-02: resolveEffectiveMounts 层级优先、层内 ordinal、schema-version 去重', async () => {
    const { resolveEffectiveMounts } = await import('../app/services/FormMountService.js')
    const row = (ref_type: string, ordinal: number, id: number, schema_id = id, version = 1) =>
      ({ ref_type, ordinal, id, schema_id, version })
    // 混层：team 出现即屏蔽 global/approval_form
    let out = resolveEffectiveMounts([
      row('global', 0, 1), row('approval_form', 0, 2), row('store', 5, 3), row('task_template', 9, 4),
    ])
    assert.deepEqual(out.map((r: any) => r.id), [4])
    // 层内 ordinal 升序，id 兜底稳定序
    out = resolveEffectiveMounts([row('store', 3, 11), row('store', 1, 12), row('store', 1, 10)])
    assert.deepEqual(out.map((r: any) => r.id), [10, 12, 11])
    // 同层同 schema-version 去重保先进
    out = resolveEffectiveMounts([row('store', 0, 21, 99, 1), row('store', 1, 22, 99, 1)])
    assert.deepEqual(out.map((r: any) => r.id), [21])
    assert.deepEqual(resolveEffectiveMounts([]), [])
  })

  test('U-P2-02: 同入参读侧行 === 写侧[0]，生效集不含低层泄漏', async () => {
    const { resolveMount } = await import('../app/services/FormMountService.js')
    const { resolveMounts } = await import('../app/services/FormSubmissionService.js')
    const slot = 'batch_b_probe_matrix'

    const g = await makeSchemaVersion('批次B全局表', ownerId)
    const s = await makeSchemaVersion('批次B店级表', ownerId)
    createdSchemaIds.push(g.id, s.id)
    // 故意让全局 ordinal 更小：旧写侧会因 ordinal 排序把全局顶到 [0]（分叉复现点）
    await makeMount({ slot, ref_type: 'global', ref_id: null, ordinal: 0, schema_id: g.id, ownerId })
    await makeMount({ slot, ref_type: 'store', ref_id: teamId, ordinal: 5, schema_id: s.id, ownerId })

    const read = await resolveMount(slot, teamId)
    const write = await resolveMounts(slot, { teamId })
    assert.ok(read, '读侧应命中')
    assert.equal(read!.ref_type, 'store', '店级覆盖优先于全局')
    assert.equal(write[0]!.mount.id, read!.id, '读写两侧必须解析出同一生效行')
    assert.equal(write.length, 1, '生效集只含最高层，低层不得泄漏')
  })

  test('U-P2-02: 层内多表单按 ordinal 全返、读侧取首', async () => {
    const { resolveMount } = await import('../app/services/FormMountService.js')
    const { resolveMounts } = await import('../app/services/FormSubmissionService.js')
    const slot = 'batch_b_probe_multi'
    const s1 = await makeSchemaVersion('批次B同层一', ownerId)
    const s2 = await makeSchemaVersion('批次B同层二', ownerId)
    createdSchemaIds.push(s1.id, s2.id)
    await makeMount({ slot, ref_type: 'global', ref_id: null, ordinal: 3, schema_id: s1.id, ownerId })
    await makeMount({ slot, ref_type: 'global', ref_id: null, ordinal: 1, schema_id: s2.id, ownerId })

    const write = await resolveMounts(slot, { teamId })
    assert.equal(write.length, 2, '同层多表单应全返')
    assert.ok(write[0]!.mount.schema_id === s2.id && write[1]!.mount.schema_id === s1.id, '层内按 ordinal 升序')
    const read = await resolveMount(slot, teamId)
    assert.equal(read!.id, write[0]!.mount.id, '读侧=写侧生效集首行')
  })

  // ── U-P2-10 条件分支：缺失≠不成立 + 严格相等 ──────────────────
  test('U-P2-10: evaluateCondition 缺失/同型归一矩阵', async () => {
    const { evaluateCondition } = await import('../app/services/lib/FlowEngine.js')
    const inst: Record<string, unknown> = {
      amount: 100, str_amount: '100', name: 'x', empty: '',
      nested: { deep: { v: 'k' } }, nullish: null,
    }
    // 缺字段：ne 应为真、eq 应为假（旧实现缺失即整体 false，ne 永无机会）
    assert.equal(evaluateCondition({ field: 'missing', op: 'ne', value: 'x' }, inst), true, '缺失字段 ne 应成立')
    assert.equal(evaluateCondition({ field: 'missing', op: 'eq', value: 'x' }, inst), false)
    assert.equal(evaluateCondition({ field: 'missing', op: 'eq', value: null }, inst), false, 'undefined === null 不得假命中')
    // 中间层缺失不短路 false 也不抛错
    assert.equal(evaluateCondition({ field: 'absent.deep.v', op: 'eq', value: 'k' }, inst), false)
    assert.equal(evaluateCondition({ field: 'nullish.deep', op: 'ne', value: 1 }, inst), true)
    assert.equal(evaluateCondition({ field: 'nested.deep.v', op: 'eq', value: 'k' }, inst), true, '正常路径不回退')
    // 同型归一：数字字符串 vs number
    assert.equal(evaluateCondition({ field: 'str_amount', op: 'eq', value: 100 }, inst), true)
    assert.equal(evaluateCondition({ field: 'amount', op: 'eq', value: '100' }, inst), true)
    assert.equal(evaluateCondition({ field: 'empty', op: 'eq', value: 0 }, inst), false, "'' == 0 宽松相等必须废弃")
    assert.equal(evaluateCondition({ field: 'amount', op: 'gt', value: '50' }, inst), true)
    // in / regex
    assert.equal(evaluateCondition({ field: 'name', op: 'in', value: ['x', 'y'] }, inst), true)
    assert.equal(evaluateCondition({ field: 'amount', op: 'in', value: [100, 200] }, inst), true, 'in 作用于归一后值')
    assert.equal(evaluateCondition({ field: 'missing', op: 'in', value: [null] }, inst), false, '缺失不得命中 in')
    assert.equal(evaluateCondition({ field: 'missing', op: 'regex', value: '.*' }, inst), false, '缺失不参与 regex')
    assert.equal(evaluateCondition({ field: 'name', op: 'regex', value: '^x$' }, inst), true)
    // 未知 op
    assert.equal(evaluateCondition({ field: 'name', op: 'gtee' as any, value: 1 }, inst), false)
  })
})
