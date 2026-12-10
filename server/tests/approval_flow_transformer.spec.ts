// tests/approval_flow_transformer.spec.ts — ApprovalFlowTransformer 出网契约验收
//
// 出处：批I「裸模型出网收口」站点 ApprovalFlowService.ts::listFlows / ::withParsedDefinition。
// 契约单一事实源 = wire.ts::ApprovalFlowRowDTO（approval_flow.list/show/update/rollback 已落籍）。
// 断言面（对齐 base.ts 硬约束 3）：
//   1. item() 输出键集合 == 列白名单 7 键（批L-7 起；本面无 parsedDefinition 键＝list 形态）
//   2. detail() 输出键集合 == 7 键 + parsedDefinition（该键恒存在＝withParsedDefinition 契约）
//   3. parsedDefinition 注入路径：合法 JSON → 解析对象；非法/空串 → null（不抛错）
//   4. definition 列原样字符串透出（两视图均带）；is_active 恒 boolean（钩子 cast 后透出）
//   5. 可空位如实 null：team_id（全局模板）
//   6. collection() 顺序保留 + 空输入空数组
//   7. 批L-7 剔列反向钉死：created_by / updated_by / created_at / updated_at 入参喂真值也不得出网
// 纯单元测试：无 DB / 无 HTTP，plain object 同 shape 替代 Lucid 模型实例。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import {
  ApprovalFlowTransformer,
  ApprovalFlowVersionTransformer,
} from '../app/transformers/approval-flow.js'
import type { ApprovalFlowRow, ApprovalFlowVersionRow } from '../app/transformers/approval-flow.js'

/** item() 固定键集合 —— 列白名单 7 键（批L-7 「甲·两族同批 9 面」后不含 4 枚审计列，禁漂移） */
const FLOW_ROW_KEYS: readonly string[] = [
  'id', 'team_id', 'business_type', 'name', 'version', 'is_active', 'definition',
]

/** detail() 键集合 = 列白名单 7 键 + parsedDefinition（show/update/rollback 出参形态） */
const FLOW_DETAIL_KEYS: readonly string[] = [...FLOW_ROW_KEYS, 'parsedDefinition']

/** 批L-7 剔出的纯审计列：出参既无值也无键（入参有真值也不得出网，禁回流） */
const DROPPED_AUDIT_KEYS: readonly string[] = ['created_by', 'updated_by', 'created_at', 'updated_at']

/** OD-12-C 批 5-H＝C 类：本支是纯 transformer 回显验收，节点名从头到尾是**测试自 seed**的语料
 *  （服务端不产这个名字），按体例留本文件具名常量、不进单源（进了就把「测试数据」伪装成「产品契约」）。 */
const MOCK_NODE_NAME = '店长'

function makeMockFlow(overrides: Partial<ApprovalFlowRow> = {}): ApprovalFlowRow {
  return {
    id: 7,
    team_id: null,
    business_type: 'leave',
    name: '请假审批（全局默认）',
    version: 2,
    is_active: true,
    definition: JSON.stringify({ nodes: [{ key: 'n1', name: MOCK_NODE_NAME, approver_type: 'team_manager' }] }),
    created_by: 3,
    updated_by: null,
    created_at: '2026-09-01 10:00:00',
    updated_at: '2026-09-20 18:00:00',
    ...overrides,
  }
}

test.group('ApprovalFlowTransformer 序列化', () => {
  test('item() 输出键集合 == 列白名单 7 键（list 面不带 parsedDefinition 键）', () => {
    const dto = ApprovalFlowTransformer.item(makeMockFlow())
    assert.deepEqual(
      Object.keys(dto).sort(),
      [...FLOW_ROW_KEYS].sort(),
      `键集合漂移！应为 ${[...FLOW_ROW_KEYS].sort()}，实际 ${Object.keys(dto).sort()}`,
    )
    assert.ok(!('parsedDefinition' in dto), 'list 行历史上不带 parsedDefinition（前端自回退解析 definition），加键即砸契约')
  })

  test('detail() 输出键集合 == 列白名单 7 键 + parsedDefinition（该键恒存在）', () => {
    const dto = ApprovalFlowTransformer.detail(makeMockFlow())
    assert.deepEqual(
      Object.keys(dto).sort(),
      [...FLOW_DETAIL_KEYS].sort(),
      `detail 键集合漂移！应为 ${[...FLOW_DETAIL_KEYS].sort()}，实际 ${Object.keys(dto).sort()}`,
    )
  })

  test('parsedDefinition 注入路径：合法 JSON → 解析对象（与列字符串并存透出，语义同原 withParsedDefinition）', () => {
    const dto = ApprovalFlowTransformer.detail(makeMockFlow())
    assert.deepEqual(dto.parsedDefinition, {
      nodes: [{ key: 'n1', name: MOCK_NODE_NAME, approver_type: 'team_manager' }],
    })
    assert.equal(typeof dto.definition, 'string', 'definition 原列仍按字符串出网')
    assert.deepEqual(JSON.parse(dto.definition).nodes.length, 1)
  })

  test('parsedDefinition 非法形态 → null，不抛错（原 try/catch 语义逐字保留）', () => {
    for (const raw of ['{bad json', '', '   ']) {
      const dto = ApprovalFlowTransformer.detail(makeMockFlow({ definition: raw }))
      assert.equal(dto.parsedDefinition, null, `definition=${JSON.stringify(raw)} 应解析为 null`)
    }
    // JSON 合法但非对象（数字/数组）：JSON.parse 原样成功 → parsedDefinition 保持解析产物
    assert.equal(ApprovalFlowTransformer.detail(makeMockFlow({ definition: '123' })).parsedDefinition, 123)
    assert.deepEqual(ApprovalFlowTransformer.detail(makeMockFlow({ definition: '[1,2]' })).parsedDefinition, [1, 2])
  })

  test('is_active 恒 boolean（booleanColumns 钩子 cast 后原样透出，投影层不再归一）', () => {
    assert.equal(ApprovalFlowTransformer.item(makeMockFlow({ is_active: false })).is_active, false)
    assert.equal(ApprovalFlowTransformer.item(makeMockFlow({ is_active: true })).is_active, true)
  })

  test('可空位如实 null：team_id（全局默认模板行 = null，店铺自定义行 = 店 id）', () => {
    assert.equal(ApprovalFlowTransformer.item(makeMockFlow({ team_id: null })).team_id, null)
    assert.equal(ApprovalFlowTransformer.item(makeMockFlow({ team_id: 5 })).team_id, 5)
  })

  test('批L-7 剔列反向钉死：四枚纯审计列入参喂真值也不得出网（item/detail 两视图，禁回流）', () => {
    const row = makeMockFlow({
      created_by: 3,
      updated_by: 9,
      created_at: '2026-09-01 10:00:00',
      updated_at: '2026-09-20 18:00:00',
    })
    const views: Array<{ label: string; dto: Record<string, unknown> }> = [
      { label: 'item（list）', dto: ApprovalFlowTransformer.item(row) as unknown as Record<string, unknown> },
      {
        label: 'detail（show/update/rollback）',
        dto: ApprovalFlowTransformer.detail(row) as unknown as Record<string, unknown>,
      },
    ]
    for (const { label, dto } of views) {
      for (const key of DROPPED_AUDIT_KEYS) {
        assert.ok(
          !(key in dto),
          `${label} 出参含内部审计列 ${key}（批L-7 已按老板裁「甲·两族同批 9 面」剔除，禁回流）`,
        )
        assert.equal(dto[key], undefined, `${label} 的 ${key} 出参须无值`)
      }
    }
  })

  test('collection() 顺序保留 + 空输入空数组（listFlows 的 orderBy 由查询侧决定，投影层禁重排）', () => {
    const rows = [makeMockFlow({ id: 3 }), makeMockFlow({ id: 1 }), makeMockFlow({ id: 2 })]
    assert.deepEqual(ApprovalFlowTransformer.collection(rows).map((d) => d.id), [3, 1, 2])
    assert.deepEqual(ApprovalFlowTransformer.collection([]), [])
  })
})

// ── 批L-8：approval_flow.history 版本快照投影 ──────────────────────────
/** item() 固定键集合 —— 版本快照 5 键白名单（禁漂移） */
const VERSION_ROW_KEYS: readonly string[] = ['id', 'flow_id', 'version', 'definition', 'created_at']

/** 批L-8 剔列：三枚对主表的冗余复制 + 裸 FK created_by（入参喂真值也不得出网） */
const VERSION_DROPPED_KEYS: readonly string[] = ['team_id', 'business_type', 'name', 'created_by']

function makeMockVersion(overrides: Partial<ApprovalFlowVersionRow> = {}): ApprovalFlowVersionRow {
  return {
    id: 21,
    flow_id: 7,
    team_id: 5,
    business_type: 'leave',
    name: '请假审批 v1',
    version: 1,
    definition: JSON.stringify({ nodes: [{ key: 'n1', name: MOCK_NODE_NAME }] }),
    created_by: 3,
    created_at: '2026-09-01 10:00:00',
    ...overrides,
  }
}

test.group('ApprovalFlowVersionTransformer 序列化（approval_flow.history）', () => {
  test('item() 输出键集合 == 5 键白名单', () => {
    const dto = ApprovalFlowVersionTransformer.item(makeMockVersion())
    assert.deepEqual(
      Object.keys(dto).sort(),
      [...VERSION_ROW_KEYS].sort(),
      `键集合漂移！应为 ${[...VERSION_ROW_KEYS].sort()}，实际 ${Object.keys(dto).sort()}`,
    )
  })

  test('剔列反向钉死：team_id／business_type／name／created_by 喂真值也不得出网', () => {
    const dto = ApprovalFlowVersionTransformer.item(makeMockVersion()) as unknown as Record<string, unknown>
    for (const key of VERSION_DROPPED_KEYS) {
      assert.ok(!(key in dto), `出参含已剔列 ${key}（回滚只读 definition／version，主表上下文由 flow_id 回查）`)
    }
  })

  test('definition 原样字符串透出；created_at 缺值归一 null', () => {
    assert.equal(
      ApprovalFlowVersionTransformer.item(makeMockVersion()).definition,
      JSON.stringify({ nodes: [{ key: 'n1', name: MOCK_NODE_NAME }] }),
    )
    assert.equal(ApprovalFlowVersionTransformer.item(makeMockVersion({ created_at: null })).created_at, null)
  })

  test('collection() 顺序保留 + 空输入空数组（倒序由查询侧 orderBy version desc 决定）', () => {
    const rows = [makeMockVersion({ id: 3 }), makeMockVersion({ id: 1 }), makeMockVersion({ id: 2 })]
    assert.deepEqual(ApprovalFlowVersionTransformer.collection(rows).map((d) => d.id), [3, 1, 2])
    assert.deepEqual(ApprovalFlowVersionTransformer.collection([]), [])
  })
})
