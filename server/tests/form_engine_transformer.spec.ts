// tests/form_engine_transformer.spec.ts — 表单引擎四只 Transformer 出网契约验收
//
// 覆盖面（对齐 app/transformers/base.ts 硬约束 3「配套测试断言字段集合」）：
//   1. 四个 item() 输出键集合 == wire.ts 对应 *RowDTO 的固定键集（禁漂移）
//   2. 关系对象与内部列恒不出网：formSchema / form_schema / team / submittedBy / task_instance_id
//      （裸模型出网时代这些键就在线上跑，本批收口的靶子就是它们）
//   3. 可空列缺值归一 null（description/ref_id/updated_at/ai_* 等），undefined 不泄漏成缺键
//   4. collection() 顺序保留、逐条等价于 item()
//   5. 内部审计列（created_by/updated_by/deleted_at）即使入参有真值也不得出网（批L-6 反向钉死）
//
// 设计原则：纯单元测试，无需 DB / HTTP，mock 同 shape 的 plain object 替代 Lucid 模型实例
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import {
  FormSchemaTransformer,
  FormSchemaVersionTransformer,
  FormMountTransformer,
  FormSubmissionTransformer,
} from '../app/transformers/form-engine.js'

/** FormSchemaRowDTO 固定字段集合（9 键＝8 存储列 + 未发布改动徽标位） */
const SCHEMA_KEYS: ReadonlySet<string> = new Set([
  'id', 'name', 'description', 'form_rules', 'status', 'current_version',
  'created_at', 'updated_at', 'has_unpublished_changes',
])

/** FormSchemaVersionRowDTO 固定字段集合（6 键） */
const VERSION_KEYS: ReadonlySet<string> = new Set([
  'id', 'schema_id', 'version', 'name', 'form_rules', 'created_at',
])

/** FormMountRowDTO 固定字段集合（11 键，与 wire.ts 一一对应） */
const MOUNT_KEYS: ReadonlySet<string> = new Set([
  'id', 'slot', 'ref_type', 'ref_id', 'ordinal', 'schema_id', 'version', 'enabled',
  'schema_name', 'created_at', 'updated_at',
])

/** FormSubmissionRowDTO 固定字段集合（18 键＝14 存储列 + 4 展示平铺键，数据 tab 扩位） */
const SUBMISSION_KEYS: ReadonlySet<string> = new Set([
  'id', 'team_id', 'slot', 'ref_type', 'ref_id', 'schema_id', 'schema_version',
  'content', 'ai_result', 'ai_status', 'submitted_by', 'submitted_at',
  'created_at', 'updated_at',
  'schema_name', 'team_name', 'submitter_name', 'ref_title',
])

/**
 * 严禁出网的键：preload 关系对象（Lucid 关系 serializeAs = 声明的属性名，故是 camelCase；
 * snake_case 写法一并拦，防日后改显式 serializeAs）+ 内部回链列 + 内部审计列
 * （批L-6 老板逐字裁「甲·剔全部审计列」；三只 mock 一律喂真值，故「键不存在」是硬证而非缺值巧合）。
 */
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  'formSchema', 'form_schema', 'formSchemaVersions', 'form_schema_versions',
  'formMounts', 'form_mounts', 'formSubmissions', 'form_submissions',
  'createdBy', 'updatedBy', 'taskTemplate', 'task_template',
  'approvalFlow', 'approval_flow', 'store', 'submittedBy',
  'task_instance_id', 'user',
  'created_by', 'updated_by', 'deleted_at',
])

function assertKeySet(dto: Record<string, unknown>, expected: ReadonlySet<string>, label: string) {
  const actual = Object.keys(dto)
  assert.deepEqual(
    [...actual].sort(),
    [...expected].sort(),
    `${label} 字段集合漂移！应为 ${[...expected].sort()}，实际 ${actual.sort()}`,
  )
  for (const key of FORBIDDEN_KEYS) {
    assert.ok(!(key in dto), `${label} 泄漏了禁出网键：${key}`)
  }
}

/** 完整 form_schemas 行（含两个已 preload 的关系对象 + 多余列） */
function makeMockSchema(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 7,
    name: '交接班检查单',
    description: '每日两班交接用' as string | null,
    form_rules: '[{"field":"a","title":"A","type":"text"}]',
    status: 'published',
    current_version: 2,
    created_by: 3,
    updated_by: 4,
    created_at: '2026-09-01 08:00:00',
    updated_at: '2026-09-20 18:00:00',
    deleted_at: '2026-09-21 00:00:00' as string | null,
    // 关系对象 —— 必须被剔除
    createdBy: { id: 3, nickname: '张三' },
    updatedBy: { id: 4, nickname: '李四' },
    formMounts: [{ id: 11 }],
    ...overrides,
  }
}

function makeMockVersion(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 21,
    schema_id: 7,
    version: 2,
    name: '改名前的表单',
    form_rules: '[{"field":"a","title":"A","type":"text"}]',
    created_by: 3,
    created_at: '2026-09-10 08:00:00',
    // 关系对象 —— 必须被剔除
    formSchema: { id: 7, name: '交接班检查单' },
    createdBy: { id: 3, nickname: '张三' },
    ...overrides,
  }
}

function makeMockMount(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 31,
    slot: 'handover_checklist',
    ref_type: 'store',
    ref_id: 5 as number | null,
    ordinal: 0,
    schema_id: 7,
    version: 2,
    enabled: true,
    created_by: 3,
    updated_by: 3,
    created_at: '2026-09-10 08:00:00',
    updated_at: '2026-09-11 08:00:00',
    // preload('formSchema') 的关系对象 —— 只取 name 拍平成 schema_name，整只对象不出网
    formSchema: { id: 7, name: '交接班检查单', status: 'published', current_version: 2 },
    taskTemplate: null,
    approvalFlow: null,
    ...overrides,
  }
}

function makeMockSubmission(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 41,
    team_id: 5,
    slot: 'task_complete',
    ref_type: 'task_instance',
    ref_id: 9101,
    schema_id: 7,
    schema_version: 2,
    content: '{"a":"1"}',
    ai_result: '{"passed":true}' as string | null,
    ai_status: 'passed' as string | null,
    submitted_by: 3 as number | null,
    submitted_at: '2026-09-20 18:00:00',
    created_at: '2026-09-20 18:00:00',
    updated_at: '2026-09-20 18:00:00',
    // 内部回链列 + 关系对象 —— 均不出网
    task_instance_id: 9101,
    formSchema: { id: 7, name: '完成确认' },
    team: { id: 5, name: '测试店' },
    submittedBy: { id: 3, nickname: '张三' },
    ...overrides,
  }
}

test.group('FormSchemaTransformer 序列化', () => {
  test('item() 输出字段集合 == FormSchemaRowDTO（固定 9 键）+ 剔除关系对象与审计列', () => {
    const dto = FormSchemaTransformer.item(makeMockSchema() as any)
    assertKeySet(dto as unknown as Record<string, unknown>, SCHEMA_KEYS, 'FormSchemaRowDTO')
  })

  test('未发布改动徽标位：不传 ctx＝false（写操作回显面）；传集合＝按 id 命中出真值', () => {
    assert.equal(FormSchemaTransformer.item(makeMockSchema() as any).has_unpublished_changes, false)
    const hit = FormSchemaTransformer.item(makeMockSchema({ id: 7 }) as any, { unpublishedSchemaIds: new Set([7]) } as any)
    const miss = FormSchemaTransformer.item(makeMockSchema({ id: 8 }) as any, { unpublishedSchemaIds: new Set([7]) } as any)
    assert.equal(hit.has_unpublished_changes, true)
    assert.equal(miss.has_unpublished_changes, false)
  })

  test('可空列缺值归一 null（新建态未加载的列不得变成缺键）', () => {
    const dto = FormSchemaTransformer.item(
      makeMockSchema({ description: undefined, created_at: undefined, updated_at: undefined }) as any,
    )
    assert.equal(dto.description, null)
    assert.equal(dto.created_at, null)
    assert.equal(dto.updated_at, null)
  })

  test('批L-6 剔列反向钉死：三枚内部审计列出参既无值也无键（入参有真值也不得出网，禁回流）', () => {
    // makeMockSchema() 对这三列都喂了真值（3 / 4 / 软删时间串），所以此处判据必须是「键不存在」
    const cases: { label: string; dto: Record<string, unknown> }[] = [
      { label: 'FormSchemaRowDTO', dto: FormSchemaTransformer.item(makeMockSchema() as any) as never },
      { label: 'FormSchemaVersionRowDTO', dto: FormSchemaVersionTransformer.item(makeMockVersion() as any) as never },
      { label: 'FormMountRowDTO', dto: FormMountTransformer.item(makeMockMount() as any) as never },
    ]
    for (const { label, dto } of cases) {
      for (const key of ['created_by', 'updated_by', 'deleted_at']) {
        assert.ok(!(key in dto), `${label} 又出网了内部列 ${key}（批L-6 已按老板裁「甲·剔全部审计列」剔除）`)
        assert.equal(dto[key], undefined, `${label} 的 ${key} 出参须无值`)
      }
    }
  })

  test('collection() 保序逐条等价 item()', () => {
    const rows = [makeMockSchema({ id: 1 }), makeMockSchema({ id: 2 })]
    const list = FormSchemaTransformer.collection(rows as any)
    assert.deepEqual(list.map(r => r.id), [1, 2])
    assert.equal(list.length, rows.length)
  })
})

test.group('FormSchemaVersionTransformer 序列化', () => {
  test('item() 输出字段集合 == FormSchemaVersionRowDTO（固定 6 键）', () => {
    const dto = FormSchemaVersionTransformer.item(makeMockVersion() as any)
    assertKeySet(dto as unknown as Record<string, unknown>, VERSION_KEYS, 'FormSchemaVersionRowDTO')
    // 快照 name 保留发布时旧名，不做任何派生
    assert.equal(dto.name, '改名前的表单')
  })

  test('collection() 保序（挂载器版本下拉按 version desc 取首条 = 最新）', () => {
    const rows = [makeMockVersion({ version: 3 }), makeMockVersion({ version: 2 })]
    assert.deepEqual(
      FormSchemaVersionTransformer.collection(rows as any).map(r => r.version),
      [3, 2],
    )
  })
})

test.group('FormMountTransformer 序列化', () => {
  test('item() 输出字段集合 == FormMountRowDTO（固定 11 键）+ formSchema 关系不出网', () => {
    const dto = FormMountTransformer.item(makeMockMount() as any)
    assertKeySet(dto as unknown as Record<string, unknown>, MOUNT_KEYS, 'FormMountRowDTO')
    assert.equal(dto.enabled, true)
    assert.equal(dto.schema_id, 7)
    // 平铺单键：表单名取 preload 关系的 name，关系里的 status/current_version 不外泄
    assert.equal(dto.schema_name, '交接班检查单')
  })

  test('无 formSchema 关系（save 路径未 preload）⇒ schema_name 归 null，不缺键', () => {
    const bare = makeMockMount()
    delete (bare as Record<string, unknown>).formSchema
    const dto = FormMountTransformer.item(bare as any)
    assertKeySet(dto as unknown as Record<string, unknown>, MOUNT_KEYS, 'FormMountRowDTO(save 形态)')
    assert.equal(dto.schema_name, null)
  })

  test('global 层 ref_id = null 原样出网（缺值归 null，不吞成 undefined）', () => {
    const dto = FormMountTransformer.item(makeMockMount({ ref_id: null, ref_type: 'global' }) as any)
    assert.equal(dto.ref_id, null)
    assert.equal(dto.ref_type, 'global')
  })
})

test.group('FormSubmissionTransformer 序列化', () => {
  test('item() 输出字段集合 == FormSubmissionRowDTO（固定 18 键）+ 内部列/关系不出网', () => {
    const dto = FormSubmissionTransformer.item(makeMockSubmission() as any)
    assertKeySet(dto as unknown as Record<string, unknown>, SUBMISSION_KEYS, 'FormSubmissionRowDTO')
    // content / ai_result 保持库内 JSON 串形态，解析归各端渲染层
    assert.equal(dto.content, '{"a":"1"}')
    assert.equal(dto.ai_result, '{"passed":true}')
  })

  test('系统写入（submitted_by = null）与 AI 未核验行归一 null', () => {
    const dto = FormSubmissionTransformer.item(
      makeMockSubmission({ submitted_by: null, ai_result: undefined, ai_status: undefined }) as any,
    )
    assert.equal(dto.submitted_by, null)
    assert.equal(dto.ai_result, null)
    assert.equal(dto.ai_status, null)
  })

  test('collection() 保序（员工回显按 ref_id/slot 升序，面板取首条回填）', () => {
    const rows = [makeMockSubmission({ id: 1 }), makeMockSubmission({ id: 2 }), makeMockSubmission({ id: 3 })]
    assert.deepEqual(
      FormSubmissionTransformer.collection(rows as any).map(r => r.id),
      [1, 2, 3],
    )
  })

  test('不传 ctx（listForRef/resolveForRef 员工通路）＝四枚展示键全 null，禁把 #id 文案推给端上', () => {
    const dto = FormSubmissionTransformer.item(makeMockSubmission() as any)
    assert.equal(dto.schema_name, null)
    assert.equal(dto.team_name, null)
    assert.equal(dto.submitter_name, null)
    assert.equal(dto.ref_title, null)
  })

  test('传 ctx（老板 list 通路）＝四枚平铺键按批量映射表注名', () => {
    const dto = FormSubmissionTransformer.item(makeMockSubmission() as any, {
      teamNames: new Map([[5, '示例团队']]),
      schemaNames: new Map([[7, '完成确认']]),
      userNames: new Map([[3, '张三']]),
      refTitles: new Map([['task_instance', new Map([[9101, '每周大扫除']])]]),
    } as any)
    assert.equal(dto.team_name, '示例团队')
    assert.equal(dto.schema_name, '完成确认')
    assert.equal(dto.submitter_name, '张三')
    assert.equal(dto.ref_title, '每周大扫除')
  })

  test('传 ctx 但查无业务行／无解析表（shift_handover）＝ref_title 回落 `#<ref_id>`；系统写入 submitted_by=null 仍出 null', () => {
    const ghost = FormSubmissionTransformer.item(
      makeMockSubmission({ ref_type: 'shift_handover', ref_id: 88 }) as any,
      { refTitles: new Map() } as any,
    )
    assert.equal(ghost.ref_title, '#88')
    const sys = FormSubmissionTransformer.item(
      makeMockSubmission({ submitted_by: null }) as any,
      { userNames: new Map([[3, '张三']]) } as any,
    )
    assert.equal(sys.submitter_name, null)
  })

  // （生产库 335/342 行为 NULL），旧兜底文案把「查无提交人」说成「系统写的」。
  // 归属人 id 只用于查名，绝不出网（提交人列仍是姓名，零新增出网面）。
  test('submitted_by=null 且 ctx 带 refActors＝提交人回落业务行归属人姓名', () => {
    const dto = FormSubmissionTransformer.item(
      makeMockSubmission({ submitted_by: null, ref_type: 'shift_punch', ref_id: 6001 }) as any,
      {
        userNames: new Map([[42, '李四']]),
        refActors: new Map([['shift_punch', new Map([[6001, 42]])]]),
      } as any,
    )
    assert.equal(dto.submitter_name, '李四')
    // 归属人 id 不得成为新的出网键（键集仍是 18 枚）
    assertKeySet(dto as unknown as Record<string, unknown>, SUBMISSION_KEYS, 'FormSubmissionRowDTO(归属人回落形态)')
  })

  test('submitted_by 有真值＝优先本人，不被业务行归属人覆盖', () => {
    const dto = FormSubmissionTransformer.item(
      makeMockSubmission({ submitted_by: 3, ref_type: 'shift_punch', ref_id: 6001 }) as any,
      {
        userNames: new Map([[3, '张三'], [42, '李四']]),
        refActors: new Map([['shift_punch', new Map([[6001, 42]])]]),
      } as any,
    )
    assert.equal(dto.submitter_name, '张三')
  })

  test('refActors 查无该业务行（行已删／无解析表）＝提交人仍 null，禁回落成他人', () => {
    const dto = FormSubmissionTransformer.item(
      makeMockSubmission({ submitted_by: null, ref_type: 'shift_punch', ref_id: 9999 }) as any,
      {
        userNames: new Map([[42, '李四']]),
        refActors: new Map([['shift_punch', new Map([[6001, 42]])]]),
      } as any,
    )
    assert.equal(dto.submitter_name, null)
  })

  test('不传 ctx（员工通路）＝即便归属人可查也不注入，submitter_name 恒 null', () => {
    const dto = FormSubmissionTransformer.item(
      makeMockSubmission({ submitted_by: null, ref_type: 'shift_punch', ref_id: 6001 }) as any,
    )
    assert.equal(dto.submitter_name, null)
  })
})
