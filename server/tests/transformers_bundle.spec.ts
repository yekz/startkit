// 7 份 transformer 单元 spec 合并包。
// admin_backup_log_transformer.spec.ts 因 canon 守卫钉路径（canon.d/guards.roster.yaml、tests/test_assert_copy_triage.py）保留独立文件。

import { test } from '@japa/runner';
import assert from 'node:assert/strict';
import { AdminConfigItemTransformer } from '../app/transformers/admin-config-item.js';
import { AdminConsoleTeamTransformer } from '../app/transformers/admin-console-team.js';
import { AdminSessionUserTransformer } from '../app/transformers/admin-session-user.js';
import { AuditLogTransformer } from '../app/transformers/audit-log.js';
import { TaskInstanceRowTransformer } from '../app/transformers/task-row.js';
import { NotifyPointConfigTransformer, NotifyPointConfigRow } from '../app/transformers/notify-point.js';
import { NotifyChannelTransformer } from '../app/transformers/notify-channel.js';

// ══════════════ 并入自 admin_config_item_transformer.spec.ts ══════════════
// tests/admin_config_item_transformer.spec.ts — AdminConfigItemTransformer 出网契约验收
//
// 契约单一事实源 = app/transformers/admin-config-item.ts 文件头（base.ts 硬约束 3）。
// 对应真实 wire：services/ConfigService.ts:212-218（行形态显式返回类型标注）
//              + controllers/admin-config.ts:158-166（sanitized 装配）→ :171（data.configs）。
// 断言面：
//   1. 键集合 == 10 必存 + 3 条件键（min/max/multiple_of）；未声明域约束时**整键缺席**，
//      与 controller 的 `...(reg.min != null ? {min} : {})` 条件展开同形（吐 null 会让前端
//      Input 的 min/max/step 判据 `!= null` 反判为「有约束」）。
//   2. `sensitive` 与 `is_sensitive` **双键同值**是当前 wire 的事实（前者来自 `...c` 透传），
//      本档钉住「两者必等」，并钉住「拟剔除 sensitive 重复键」尚未经裁、不得先删。
//   3. 掩码值原样透出、投影层零改写：`maskValue()` 单源仍在 admin-config.ts:143-148，
//      真实脱敏行为由 HTTP 级红线 tests/config_sensitive_mask.spec.ts 守（本档不重复实现掩码）。
// 纯单元测试：无 DB / 无 HTTP。

/** 无域约束时的必存键集合（10 键） */
const plainName = '示例项目'

const BASE_KEYS: readonly string[] = [
  'key', 'default', 'current', 'type', 'description', 'category',
  'is_custom', 'source', 'sensitive', 'is_sensitive',
]

function makeMockConfigItemRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    key: 'wechat.app_secret',
    default: '',
    current: 'abcd***wxyz',
    type: 'string',
    description: '微信小程序 AppSecret',
    category: 'wechat',
    is_custom: true,
    source: 'db' as const,
    sensitive: true,
    is_sensitive: true,
    ...overrides,
  }
}

test.group('AdminConfigItemTransformer 序列化', () => {
  test('item() 键集合 == 契约（无域约束 = 10 键，条件键恒缺席）', () => {
    const dto = AdminConfigItemTransformer.item(makeMockConfigItemRow() as any)
    assert.deepEqual(
      Object.keys(dto).sort(),
      [...BASE_KEYS].sort(),
      `键集合漂移！应为 ${[...BASE_KEYS].sort()}，实际 ${Object.keys(dto).sort()}`,
    )
    for (const opt of ['min', 'max', 'multiple_of']) {
      assert.ok(!(opt in dto), `${opt} 未声明域约束时不得出现（吐 null 也算漂移）`)
    }
  })

  test('条件键：min/max/multiple_of 有值才出网，键集合随之扩', () => {
    const dto = AdminConfigItemTransformer.item(makeMockConfigItemRow({
      type: 'number', min: 0, max: 30, multiple_of: 1,
    }) as any)
    assert.deepEqual(Object.keys(dto).sort(), [...[...BASE_KEYS, 'min', 'max', 'multiple_of']].sort())
    assert.deepEqual([dto.min, dto.max, dto.multiple_of], [0, 30, 1])
  })

  test('0 是有效域约束：min=0 不得被当成「未声明」而丢键', () => {
    const dto = AdminConfigItemTransformer.item(makeMockConfigItemRow({ type: 'number', min: 0, max: undefined }) as any)
    assert.ok('min' in dto, 'min=0 用 != null 判据，禁 truthy 判定丢键')
    assert.equal(dto.min, 0)
    assert.ok(!('max' in dto))
  })

  test('sensitive 与 is_sensitive 双键同值出网（当前 wire 事实；重复键剔除须先经裁定）', () => {
    const dto = AdminConfigItemTransformer.item(makeMockConfigItemRow() as any)
    assert.ok('sensitive' in dto && 'is_sensitive' in dto, '两键本轮均须在网')
    assert.equal(dto.is_sensitive, dto.sensitive, 'is_sensitive 是 sensitive 的对外契约别名，禁漂移')
    assert.equal(dto.sensitive, true)
  })

  test('掩码值原样透出：投影层不改写、不再脱敏（maskValue 单源在 controller）', () => {
    const masked = AdminConfigItemTransformer.item(makeMockConfigItemRow({ current: 'abcd***wxyz', default: '***' }) as any)
    assert.equal(masked.current, 'abcd***wxyz')
    assert.equal(masked.default, '***')
    // 非敏感键：canon 原值（含 boolean/number/数组形态）逐类型透传
    const plain = AdminConfigItemTransformer.item(makeMockConfigItemRow({
      key: 'system.project_name', current: plainName, default: plainName, type: 'string',
      sensitive: false, is_sensitive: false,
    }) as any)
    assert.equal(plain.current, plainName)
    assert.equal(plain.is_sensitive, false)
    const arr = AdminConfigItemTransformer.item(makeMockConfigItemRow({ type: 'array', current: [1, 2, 3], default: [] }) as any)
    assert.deepEqual(arr.current, [1, 2, 3])
    assert.deepEqual(arr.default, [])
  })

  test('is_custom / source 三态如实：env 覆盖与 DB 覆盖不可混同', () => {
    for (const source of ['db', 'env', 'default'] as const) {
      const dto = AdminConfigItemTransformer.item(makeMockConfigItemRow({
        source, is_custom: source !== 'default',
      }) as any)
      assert.equal(dto.source, source)
      assert.equal(dto.is_custom, source !== 'default')
    }
  })

  test('collection() 顺序保留（前端按 category+key 排序渲染，投影层禁重排）+ 空输入空数组', () => {
    const rows = [makeMockConfigItemRow({ key: 'b.key' }), makeMockConfigItemRow({ key: 'a.key' })]
    assert.deepEqual(
      AdminConfigItemTransformer.collection(rows as any).map((d) => d.key),
      ['b.key', 'a.key'],
    )
    assert.deepEqual(AdminConfigItemTransformer.collection([]), [])
  })
})

// ══════════════ 并入自 admin_console_team_transformer.spec.ts ══════════════
// tests/admin_console_team_transformer.spec.ts — AdminConsoleTeamTransformer 出网契约验收
//
// 契约单一事实源 = app/transformers/admin-console-team.ts 文件头白名单（base.ts 硬约束 3）。
// 对应真实 wire：`auth/admin-console.ts::collectTeams` 逐条经该 transformer 产出，
// 落在 admin.me / admin.checkLoginQr / admin.devQuickLogin 三条 action 的 `data.teams` 上。
// 断言面：
//   1. item() 输出键集合 == 18 键（admin-console-team.ts 声明的 16 列 + my_role + is_view）。
//      〔原 19 键含 `owner_id`〕`teams.owner_id` 列已随 f35eb2917（SaaS 阶段 2 身份腿）删除——
//      「谁是老板」改读 members 的 active 老板档成员行（单源 services/lib/owner-guard.ts），
//      租户表不再承载老板单人列。库表无该列 ⇒ 任何 Teams 行都读不出它，期望集留着它只会恒红。
//      本档把 `owner_id` 转成**负向守卫**（喂进来也不得出网），见用例「已删列不得回潮」。
//   2. 拟剔除候选列仍在网且值不改（未批先删即红）。
//   3. `remind_log` 出网仍是 **JSON 字符串原样**（Teams.jsonArrayColumns=[]，serialize 不还原）
//      ——投影层若擅自 parse 成对象即与真实 wire 不符。
//   4. is_view 恒 boolean（booleanColumns 未 cast 的裸 SQL 形态归一）。
//   5. withTrashed 取数 ⇒ deleted_at 可非空出网，投影层不得抹平。
// 纯单元测试：无 DB / 无 HTTP。

/** AdminConsoleTeamDTO 固定键集合 —— 投影声明的 14 列 + 两个 collectTeams 派生键 */
const CONSOLE_TEAM_DTO_KEYS: readonly string[] = [
  'id', 'name', 'address', 'description', 'logo_url', 'status',
  'pre_delete_status',
  'deleted_at', 'remind_log', 'version',
  'created_by', 'created_at', 'updated_at', 'sort_order',
  'my_role', 'is_view',
]

/**
 * 交裁中的「拟剔除」候选列（双端 grep 零消费方，本轮仍须出网）。
 * `owner_id` 不在此列：它不是「候选待删」而是**列已删**（见文件头 1）。
 */
const CONSOLE_TEAM_PENDING_DROP_KEYS: readonly string[] = [
  'created_by', 'deleted_at', 'pre_delete_status',
  'remind_log',
  'logo_url', 'description', 'created_at', 'updated_at',
]

function makeMockTeamRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 12,
    owner_id: 6,
    name: '叶子烟·中山路',
    address: '中山路 12 号',
    description: null as string | null,
    logo_url: 'https://cdn.example.com/logo/12.png',
    status: 'active',
    pre_delete_status: null as string | null,
    deleted_at: null as string | null,
    remind_log: '[]' as string | null,
    version: 4,
    created_by: 6,
    created_at: '2026-01-01 10:00:00',
    updated_at: '2026-10-01 10:00:00',
    sort_order: 2,
    my_role: 'owner',
    is_view: false,
    ...overrides,
  }
}

test.group('AdminConsoleTeamTransformer 序列化', () => {
  test('item() 输出键集合 == 契约（18 键：投影 16 列 + my_role + is_view）', () => {
    const dto = AdminConsoleTeamTransformer.item(makeMockTeamRow() as any)
    assert.deepEqual(
      Object.keys(dto).sort(),
      [...CONSOLE_TEAM_DTO_KEYS].sort(),
      `键集合漂移！契约应为 ${[...CONSOLE_TEAM_DTO_KEYS].sort()}，实际 ${Object.keys(dto).sort()}`,
    )
  })

  test('退役列不得回潮（region_id / settings_audit_rules / settings_inventory_public / owner_id）', () => {
    // `owner_id` 与前三个同性质：列已从 `teams` 删除（f35eb2917），喂进来也不得出网——
    //   老板判据单源是成员行，投影层若把它透出去，端上就会多一条「按店主猜权限」的假口径。
    const dto = AdminConsoleTeamTransformer.item(makeMockTeamRow() as any) as unknown as Record<string, unknown>
    for (const key of ['region_id', 'settings_audit_rules', 'settings_inventory_public', 'owner_id']) {
      assert.ok(!(key in dto), `${key} 已退役／已删列，不得再出网`)
    }
  })

  test('拟剔除候选列本轮仍在网（剔除须经老板／主会话裁定后同步改契约与本档）', () => {
    const dto = AdminConsoleTeamTransformer.item(makeMockTeamRow() as any)
    for (const key of CONSOLE_TEAM_PENDING_DROP_KEYS) {
      assert.ok(key in dto, `键 ${key} 未批先删！`)
    }
  })

  test('json 型店列原样透出字符串（Teams.jsonArrayColumns=[] ⇒ serialize 不还原，禁投影层 parse）', () => {
    const row = makeMockTeamRow()
    const dto = AdminConsoleTeamTransformer.item(row as any)
    assert.equal(typeof dto.remind_log, 'string', 'remind_log 出网是 JSON 串而非对象')
    assert.equal(dto.remind_log, '[]')
    assert.ok(!('settings' in dto), '不得凭空造出嵌套 settings 键')
  })

  test('is_view 恒 true/false（0/1 裸 SQL 形态亦归一）', () => {
    assert.equal(AdminConsoleTeamTransformer.item(makeMockTeamRow({ is_view: 1 }) as any).is_view, true)
    assert.equal(AdminConsoleTeamTransformer.item(makeMockTeamRow({ is_view: 0 }) as any).is_view, false)
    assert.equal(AdminConsoleTeamTransformer.item(makeMockTeamRow({ is_view: undefined }) as any).is_view, false)
  })

  test('withTrashed 面：deleted_at 非空 / pre_delete_status 有值时如实透出，不抹平', () => {
    const dto = AdminConsoleTeamTransformer.item(makeMockTeamRow({
      deleted_at: '2026-09-30 01:02:03',
      pre_delete_status: 'suspended',
      status: 'deleted',
    }) as any)
    assert.equal(dto.deleted_at, '2026-09-30 01:02:03')
    assert.equal(dto.pre_delete_status, 'suspended')
    assert.equal(dto.status, 'deleted')
  })

  test('可空位恒 null（address / description / logo_url / remind_log …）', () => {
    const dto = AdminConsoleTeamTransformer.item(makeMockTeamRow({
      address: null, description: null, logo_url: null,
      pre_delete_status: null,
      remind_log: null,
    }) as any)
    for (const key of ['address', 'description', 'logo_url', 'pre_delete_status',
      'deleted_at', 'remind_log']) {
      assert.ok(key in dto, `${key} 键须恒存在`)
      assert.equal((dto as unknown as Record<string, unknown>)[key], null, `${key} 应归一为 null`)
    }
    assert.equal(Object.keys(JSON.parse(JSON.stringify(dto))).length, 16, '序列化后键数仍须 16')
  })

  test('派生位逐键等值：my_role / is_view 来自成员行，禁被店列同名值顶替', () => {
    const dto = AdminConsoleTeamTransformer.item(makeMockTeamRow({ status: 'active', my_role: 'manager', is_view: true }) as any)
    assert.equal(dto.my_role, 'manager')
    assert.equal(dto.is_view, true)
    assert.equal(dto.status, 'active')
  })

  test('collection() 顺序保留 + 空输入空数组', () => {
    const rows = [makeMockTeamRow({ id: 3 }), makeMockTeamRow({ id: 1 }), makeMockTeamRow({ id: 2 })]
    assert.deepEqual(AdminConsoleTeamTransformer.collection(rows as any).map((d) => d.id), [3, 1, 2])
    assert.deepEqual(AdminConsoleTeamTransformer.collection([]), [])
  })
})

// ══════════════ 并入自 admin_session_user_transformer.spec.ts ══════════════
// tests/admin_session_user_transformer.spec.ts — AdminSessionUserTransformer 出网契约验收
//
// 契约单一事实源 = app/transformers/admin-session-user.ts 文件头（base.ts 硬约束 3）。
// 对应真实 wire：controllers/admin-auth.ts:86-94（issueSession）与 :218-226（me）。
// 本档守的是「铁律②：out 必须等于实际返回」在本域最容易写错的三点：
//   1. 查到用户 = 5 键；**查不到用户 = 只有 openid 一键**（兜底分支），四展示键必须恒缺席
//      —— 写成必填五键就是契约撒谎。
//   2. `openid` 承载的是 users.id（**number**），不是微信 openid 串：类型必须 number，
//      不得照抄前端 `UserInfo.openid: string`（前端声明本身与 wire 漂移，已在
//      pages/ApprovalView.vue:1057 被点名）。
//   3. 空串/ null 归一口径：`display_name`/`phone` 走 `|| ''`（恒字符串），
//      `avatar_url` 原值可 null。
// 纯单元测试：无 DB / 无 HTTP。

/** 查到用户时的键集合 */
const FULL_KEYS: readonly string[] = ['openid', 'nickname', 'display_name', 'avatar_url', 'phone']
/** 交裁中的「拟剔除」候选（会话面双端零消费方；phone 属 PII） */
const SESSION_USER_PENDING_DROP_KEYS: readonly string[] = ['phone', 'avatar_url']

function makeMockSessionUserRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    openid: 6,
    nickname: '老板',
    display_name: '陈老板',
    avatar_url: 'https://cdn.example.com/avatar/6.png',
    phone: '13800000000',
    ...overrides,
  }
}

test.group('AdminSessionUserTransformer 序列化', () => {
  test('item() 查到用户时键集合 == 契约（5 键）', () => {
    const dto = AdminSessionUserTransformer.item(makeMockSessionUserRow() as any)
    assert.deepEqual(
      Object.keys(dto).sort(),
      [...FULL_KEYS].sort(),
      `键集合漂移！应为 ${[...FULL_KEYS].sort()}，实际 ${Object.keys(dto).sort()}`,
    )
  })

  test('拟剔除候选列（phone/avatar_url）本轮仍在网，未批不得删', () => {
    const dto = AdminSessionUserTransformer.item(makeMockSessionUserRow() as any)
    for (const key of SESSION_USER_PENDING_DROP_KEYS) {
      assert.ok(key in dto, `键 ${key} 未批先删！`)
    }
  })

  test('兜底分支只出 openid：四展示键恒缺席（不得补 null/空串）', () => {
    const dto = AdminSessionUserTransformer.item({ openid: 6 } as any)
    assert.deepEqual(Object.keys(dto), ['openid'], '查无用户时 wire 只有 openid 一键')
    assert.equal(dto.openid, 6)
    assert.equal('phone' in dto, false)
    assert.equal('avatar_url' in dto, false)
  })

  test('openid 实为 users.id：类型是 number，不得照前端声明改成 string', () => {
    const dto = AdminSessionUserTransformer.item(makeMockSessionUserRow() as any)
    assert.equal(typeof dto.openid, 'number')
    assert.equal(dto.openid, 6)
  })

  test('空值归一口径：display_name/phone/nickname 落空串，avatar_url 落 null', () => {
    const dto = AdminSessionUserTransformer.item(makeMockSessionUserRow({
      nickname: null, display_name: null, avatar_url: null, phone: null,
    }) as any)
    assert.equal(dto.nickname, '')
    assert.equal(dto.display_name, '')
    assert.equal(dto.phone, '')
    assert.equal(dto.avatar_url, null)
    assert.deepEqual(Object.keys(dto).sort(), [...FULL_KEYS].sort(), '四键仍须恒存在（值可为空，键不可消失）')
  })

  test('collection()（同一登录态多端复用）顺序保留 + 空输入空数组', () => {
    const rows = [makeMockSessionUserRow({ openid: 3 }), makeMockSessionUserRow({ openid: 1 })]
    assert.deepEqual(AdminSessionUserTransformer.collection(rows as any).map((d) => d.openid), [3, 1])
    assert.deepEqual(AdminSessionUserTransformer.collection([]), [])
  })
})

// ══════════════ 并入自 audit_log_transformer.spec.ts ══════════════
// tests/audit_log_transformer.spec.ts — AuditLogTransformer 出网契约验收（批L-8）
//
// 覆盖面（对齐 app/transformers/base.ts 硬约束 3）：
//   1. item() 输出键集合 == AuditLogRowDTO 的 9 键白名单
//   2. `on_behalf_of` 反钉死不出网（入参喂真值也不得出键）——筛选在 SQL 侧、CSV 导出直读模型列
//   3. before／after 是审计 diff 本体（产品载荷），原样字符串透出
//   4. 可空位如实 null：team_id（平台级留痕）／user_id／target_type／target_id
//   5. collection() 顺序保留 + 空输入空数组
// 纯单元测试：无 DB / 无 HTTP，plain object 同 shape 替代 Lucid 模型实例。

/** AuditLogRowDTO 固定键集合（9 键）—— 契约单一事实源 = wire.ts */
const AUDIT_KEYS: readonly string[] = [
  'id', 'team_id', 'user_id', 'action',
  'target_type', 'target_id', 'before', 'after', 'created_at',
]

function makeMockAudit(overrides: Record<string, unknown> = {}) {
  return {
    id: 91,
    team_id: 3,
    user_id: 7,
    on_behalf_of: 1,
    action: 'item.update',
    target_type: 'item',
    target_id: 512,
    before: '{"quantity":2}',
    after: '{"quantity":5}',
    created_at: '2026-10-03 09:12:00',
    ...overrides,
  }
}

test.group('AuditLogTransformer 序列化', () => {
  test('item() 输出键集合 == 9 键白名单，且 on_behalf_of 不出网', () => {
    const dto = AuditLogTransformer.item(makeMockAudit() as any)
    assert.deepEqual(
      Object.keys(dto).sort(),
      [...AUDIT_KEYS].sort(),
      `键集合漂移！应为 ${[...AUDIT_KEYS].sort()}，实际 ${Object.keys(dto).sort()}`,
    )
    assert.ok(!('on_behalf_of' in dto), 'on_behalf_of 已剔列回流（两端零读点，禁为凑键数加回）')
  })

  test('before／after 原样字符串透出（审计 diff 本体，投影层禁 parse）', () => {
    const dto = AuditLogTransformer.item(makeMockAudit() as any)
    assert.equal(dto.before, '{"quantity":2}')
    assert.equal(dto.after, '{"quantity":5}')
  })

  test('可空位缺值归一 null：team_id／user_id／target_type／target_id', () => {
    const dto = AuditLogTransformer.item(
      makeMockAudit({ team_id: null, user_id: null, target_type: null, target_id: null }) as any,
    )
    assert.equal(dto.team_id, null)
    assert.equal(dto.user_id, null)
    assert.equal(dto.target_type, null)
    assert.equal(dto.target_id, null)
  })

  test('collection() 顺序保留 + 空输入空数组（id desc 由查询侧决定，投影层禁重排）', () => {
    const rows = [makeMockAudit({ id: 3 }), makeMockAudit({ id: 1 }), makeMockAudit({ id: 2 })]
    assert.deepEqual(AuditLogTransformer.collection(rows as any).map((d) => d.id), [3, 1, 2])
    assert.deepEqual(AuditLogTransformer.collection([]), [])
  })
})

// ══════════════ 并入自 task_row_transformer.spec.ts ══════════════
// tests/task_row_transformer.spec.ts — TaskInstanceRowTransformer 出网契约验收（批次 I 取证 → 批L-5 接线＋裁列）
//
// 覆盖面：
//   1. item() 输出键集合 == task_instances 43 列 **减去三枚内部列**（client_token／ai_result／verify_history）＝ 40 键
//      ＝ `services/TaskService.ts::listEscalations` 经 `TasksController.escalateList` 出网的白名单面（逐列核对）
//   2. 键序零漂移：余 40 键与列声明/canon 顺序一致（本批口径＝除被裁三列外逐字不变）
//   3. JSON 数组列（本面仍出的三列）经 toJsonArray 还原成数组——与 AppBaseModel.serialize() 等价
//   4. **反向断言**：三列即便入参带值也不得出网（裁列＝改 wire，钉死防回流）
//   5. null 语义：数组列 null 回落 null（不吐 [] / 不吐空串）
//   6. 关系键（team / creator / taskList / comments 等）绝不出网
//   7. boolean 列 0/1 归一（AppBaseModel booleanColumns 钩子的裸 SQL 兜底）、allow_early 三态保 null
//   8. 编译期断言：Lucid 模型实例可直接作本投影器入参（生产路径零 cast）
//   9. collection() 顺序保留 + 空数组
//
// mock 同 shape 的 plain object 替代 Lucid 模型实例。
/** 出网白名单 40 键：与 models/TaskInstances.ts 列声明顺序一致（＝ canon task_instances 顺序），减去下面三枚内部列 */
const TASK_ROW_KEYS: ReadonlyArray<string> = [
  'id', 'team_id', 'template_id', 'business_type', 'business_id', 'name', 'rule_text', 'threshold',
  'description', 'assignee_id', 'assignee_ids', 'available_at', 'allow_early', 'early_completed',
  'early_reason', 'completion_nature', 'due_at', 'status', 'closed_at', 'closed_by', 'reject_count',
  'notified', 'completed_at', 'completed_by', 'task_list_id', 'parent_id', 'mode', 'priority', 'origin',
  'target', 'role_id', 'checkpoint_photos', 'photo_file_id', 'image_url',
  'escalated_at', 'note', 'creator_id', 'deleted_at', 'created_at', 'updated_at',
]

/**
 * 批L-5④「接生产＋剔敏感列同批一起做」剔出的三枚内部列。
 * 它们在 `makeRow()` 里**照样喂值**，用途就是让下面的反向断言能证明「入参有值也不得出网」。
 */
const DROPPED_INTERNAL_KEYS: ReadonlyArray<string> = ['client_token', 'ai_result', 'verify_history']

function makeRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 9001,
    team_id: 2,
    template_id: 12,
    business_type: null,
    business_id: null,
    name: '后厨清洁',
    rule_text: '收档后清洁台面',
    threshold: null,
    description: null,
    assignee_id: 7,
    assignee_ids: '[7]',
    available_at: '2026-10-02 09:00:00',
    allow_early: null,
    early_completed: false,
    early_reason: null,
    completion_nature: null,
    due_at: '2026-10-02 17:00:00',
    status: 'escalated',
    closed_at: null,
    closed_by: null,
    reject_count: 1,
    notified: true,
    completed_at: null,
    completed_by: '[]',
    task_list_id: 3,
    parent_id: null,
    mode: 2,
    priority: 'P1',
    origin: 'template',
    target: 'duty',
    role_id: null,
    checkpoint_photos: '["k1"]',
    client_token: 'tok-abc',
    photo_file_id: 55,
    image_url: 'https://cdn/x.jpg',
    ai_result: '{"checkpoint_results":[{"key":"k1","pass":true}]}',
    verify_history: '[{"by":7,"at":"2026-10-02 10:00:00"}]',
    escalated_at: '2026-10-02 10:00:00',
    note: '升级备注',
    creator_id: 7,
    deleted_at: null,
    created_at: '2026-10-02 08:00:00',
    updated_at: '2026-10-02 10:00:00',
    // 关系键（preload 才会出现在实例上）：必须不出网
    team: { id: 2, name: '总店' },
    creator: { id: 7, nickname: '张三' },
    taskList: { id: 3, name: '清洁清单' },
    comments: [{ id: 1 }],
    ...overrides,
  }
}

test.group('TaskInstanceRowTransformer 序列化（task.escalate.list 出网白名单）', () => {
  test('item() 输出键集合 == task_instances 43 列减三枚内部列 ＝ 40 键', () => {
    const dto = TaskInstanceRowTransformer.item(makeRow() as never)
    assert.deepEqual(
      Object.keys(dto).sort(),
      [...TASK_ROW_KEYS].sort(),
      `字段集合漂移！应为 ${[...TASK_ROW_KEYS].sort()}，实际 ${Object.keys(dto).sort()}`
    )
    assert.equal(Object.keys(dto).length, 40, '出网白名单固定 40 键（43 列 − 批L-5 剔的 3 列）')
  })

  test('键序与列声明/canon 一致（除被裁三列外逐字不变）', () => {
    const dto = TaskInstanceRowTransformer.item(makeRow() as never)
    assert.deepEqual(Object.keys(dto), [...TASK_ROW_KEYS], '键序改动须显式批复')
  })

  test('批L-5 剔列反向钉死：三枚内部列出参既无值也无键（入参有值也不得出网，禁回流）', () => {
    const dto = TaskInstanceRowTransformer.item(makeRow() as never) as unknown as Record<string, unknown>
    // makeRow() 对这三列都喂了真值（'tok-abc' / JSON 串 / 留痕数组），所以此处必须是「键不存在」而非「值为 null」
    for (const k of DROPPED_INTERNAL_KEYS) {
      assert.ok(!(k in dto), `内部列 ${k} 又出网了（批L-5 已按老板裁 ④ 剔除，回流＝敏感面复漏）`)
      assert.equal(dto[k], undefined, `内部列 ${k} 出参须无值`)
    }
  })

  test('关系键不出网（P2-18：未 preload 不进 toJSON，preload 了也不得经本投影出网）', () => {
    const dto = TaskInstanceRowTransformer.item(makeRow() as never)
    for (const rel of ['store', 'creator', 'taskList', 'comments', 'role', 'parent', 'taskTemplate', 'taskInstances']) {
      assert.ok(!(rel in (dto as unknown as Record<string, unknown>)), `关系键 ${rel} 泄露！`)
    }
  })

  test('JSON 数组列（本面仍出的三列）还原为数组——与 AppBaseModel.serialize() 等价', () => {
    const dto = TaskInstanceRowTransformer.item(makeRow() as never)
    assert.deepEqual(dto.assignee_ids, [7])
    assert.deepEqual(dto.completed_by, [])
    assert.deepEqual(dto.checkpoint_photos, ['k1'])
  })

  test('数组列 null 回落 null（不吐 [] / 不吐空串）', () => {
    const dto = TaskInstanceRowTransformer.item(
      makeRow({ assignee_ids: null, completed_by: null, checkpoint_photos: null }) as never
    )
    assert.equal(dto.assignee_ids, null)
    assert.equal(dto.completed_by, null)
    assert.equal(dto.checkpoint_photos, null)
  })

  test('boolean 列 0/1 归一（裸 SQL 路径兜底，对齐 AppBaseModel booleanColumns 钩子）；allow_early 三态保 null', () => {
    const dto = TaskInstanceRowTransformer.item(
      makeRow({ allow_early: 0, early_completed: 1, notified: 0 }) as never
    )
    assert.equal(dto.allow_early, false, '0 ⇒ false（但 null 必须仍是 null，不得被归一成 false）')
    assert.equal(dto.early_completed, true)
    assert.equal(dto.notified, false)
    assert.equal(TaskInstanceRowTransformer.item(makeRow({ allow_early: null }) as never).allow_early, null)
    assert.equal(TaskInstanceRowTransformer.item(makeRow({ allow_early: 1 }) as never).allow_early, true)
  })

  test('collection() 顺序保留 + 空数组', () => {
    const rows = [makeRow({ id: 7 }), makeRow({ id: 9 })]
    assert.deepEqual(TaskInstanceRowTransformer.collection(rows as never).map((d) => d.id), [7, 9])
    assert.deepEqual(TaskInstanceRowTransformer.collection([]), [])
  })
})

// ══════════════ 并入自 notify_point_transformer.spec.ts ══════════════
// tests/notify_point_transformer.spec.ts — NotifyPointConfigTransformer 出网契约验收
//
// 出处：批I「裸模型出网收口」站点 NotifyPointController.ts::save（原 `data: row` 裸模型直返）。
// 契约面 = 在册 6 键（wire.ts::NotificationPointConfigRowDTO，与本文件 item() 白名单同源）
// 断言面（对齐 base.ts 硬约束 3）：
//   1. item() 输出键集合 == 6 键，且 created_at／updated_at 反钉死不出网
//   2. cc_user_ids 出网仍是 JSON 字符串原样（模型无 jsonArrayColumns ⇒ 投影层禁 parse）
//   3. enabled / external 透传真 boolean（读路径 after:find 钩子 cast 后不再归一）
//   4. 无 `...rest`/裸展开旁路：入参多带内部键也不得透出
//   5. collection() 顺序保留 + 空输入空数组
// 纯单元测试：无 DB / 无 HTTP，plain object 同 shape 替代 Lucid 模型实例。

/** item() 固定键集合 —— 通知点配置的产品字段（6 键，禁漂移） */
const NOTIFY_POINT_KEYS: readonly string[] = [
  'id', 'notify_type', 'enabled', 'external',
  'cc_user_ids', 'wechat_rate_limit_seconds',
]

/** 严禁出网：serialize 全列里的时间戳（save 响应零消费，list 面另由手拼投影不出时间列） */
const NOTIFY_POINT_FORBIDDEN_KEYS: readonly string[] = ['created_at', 'updated_at']

function makeMockConfig(overrides: Partial<NotifyPointConfigRow> = {}): NotifyPointConfigRow {
  return {
    id: 4,
    notify_type: 'approval_submit',
    enabled: true,
    external: false,
    cc_user_ids: JSON.stringify([11, 22]),
    wechat_rate_limit_seconds: 300,
    ...overrides,
  }
}

test.group('NotifyPointConfigTransformer 序列化', () => {
  test('item() 输出键集合 == 6 键白名单（时间列反钉死不出网）', () => {
    // 入参按真实读取形态多带两枚时间列（模型 serialize 仍产出），投影层必须裁掉
    const dto = NotifyPointConfigTransformer.item(
      { ...makeMockConfig(), created_at: '2026-09-01 10:00:00', updated_at: '2026-10-02 09:30:00' } as never,
    )
    assert.deepEqual(
      Object.keys(dto).sort(),
      [...NOTIFY_POINT_KEYS].sort(),
      `键集合漂移！应为 ${[...NOTIFY_POINT_KEYS].sort()}，实际 ${Object.keys(dto).sort()}`,
    )
    for (const key of NOTIFY_POINT_FORBIDDEN_KEYS) {
      assert.ok(!(key in dto), `时间列出网：${key}`)
    }
  })

  test('cc_user_ids 原样字符串出网（禁投影层 parse——消费端自行 parse 的既有口径）', () => {
    const dto = NotifyPointConfigTransformer.item(makeMockConfig())
    assert.equal(typeof dto.cc_user_ids, 'string', 'cc_user_ids 必须是字符串而非数组')
    assert.equal(dto.cc_user_ids, '[11,22]')
    const empty = NotifyPointConfigTransformer.item(makeMockConfig({ cc_user_ids: '' }))
    assert.equal(empty.cc_user_ids, '', '空串列值不得被加工成 null/[]')
  })

  test('enabled / external 透传真 boolean（钩子 cast 后投影层不再归一）', () => {
    const dto = NotifyPointConfigTransformer.item(makeMockConfig({ enabled: false, external: true }))
    assert.equal(dto.enabled, false)
    assert.equal(dto.external, true)
    assert.equal(typeof dto.enabled, 'boolean')
    assert.equal(typeof dto.external, 'boolean')
  })

  test('wechat_rate_limit_seconds 数值原样透出（0 = 不限流，禁投影层加工）', () => {
    assert.equal(NotifyPointConfigTransformer.item(makeMockConfig({ wechat_rate_limit_seconds: 0 })).wechat_rate_limit_seconds, 0)
    assert.equal(NotifyPointConfigTransformer.item(makeMockConfig()).wechat_rate_limit_seconds, 300)
  })

  test('collection() 顺序保留 + 空输入空数组', () => {
    const rows = [makeMockConfig({ id: 3 }), makeMockConfig({ id: 1 }), makeMockConfig({ id: 2 })]
    assert.deepEqual(NotifyPointConfigTransformer.collection(rows).map((d) => d.id), [3, 1, 2])
    assert.deepEqual(NotifyPointConfigTransformer.collection([]), [])
  })
})

// ══════════════ 并入自 notify_channel_transformer.spec.ts ══════════════
// tests/notify_channel_transformer.spec.ts — NotifyChannelTransformer 出网契约验收
//
// 覆盖面（对齐 app/transformers/base.ts 硬约束 3「配套测试断言字段集合」）：
//   1. item() 输出键集合 == NotifyChannelRowDTO（固定 9 键，与 wire.ts 一一对应）
//   2. preload('user') 的关系对象不出网 —— list 面已接线本层投影（
//      「平铺单键」）：收件人展示名拍平成 user_display_name（display_name→nickname→phone
//      取首个非空，皆空为 null），user 整只对象在三个面（list/save/toggle）一律裁掉
//   3. webhook_url 明确保留（编辑弹窗回填依赖，剔除即打断设置页 —— 非敏感剔除项）
//   4. is_primary 直传模型 cast 后的形态（Transformer 不二次归一，防两套 boolean 口径）
//
// 设计原则：纯单元测试，无需 DB / HTTP，mock 同 shape 的 plain object 替代 Lucid 模型实例

/** NotifyChannelRowDTO 固定字段集合（9 键）—— 契约单一事实源 = wire.ts。
 *  名册写成数组字面量而非 `new Set(…)`：断言形态棘轮（R7 甲）只认「迭代本文件数组字面量常量」
 *  ＝循环必执行，Set 构造不在其判据内。 */
const CHANNEL_KEYS: readonly string[] = [
  'id', 'user_id', 'channel_type', 'webhook_url', 'is_primary',
  'scope', 'status', 'user_display_name', 'last_sent_at',
]

/** 严禁出网：时间列（行内不展示、save 响应零消费、toggle 只读 status） */
const DROP_KEYS: readonly string[] = ['created_at', 'updated_at']

/** 严禁出网：preload 关系对象整只 + 关联用户隐私列（user_display_name 是白名单平铺键，不在其列） */
const NOTIFY_CHANNEL_FORBIDDEN_KEYS: readonly string[] = [
  'user', 'userNickname', 'openid', 'feishu_open_id', 'phone', 'avatar_url',
]

/** 完整通道行（含已 preload 的 user 关系，模拟 list 的读取形态） */
function makeMockChannel(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 1,
    user_id: 7,
    channel_type: 'feishu',
    webhook_url: 'https://open.feishu.cn/open-apis/bot/v2/hook/abcdef',
    is_primary: true,
    scope: 'approval' as string | null,
    status: 'active',
    last_sent_at: '2026-09-20 18:00:00' as string | null,
    created_at: '2026-09-01 08:00:00',
    updated_at: '2026-09-20 18:00:00',
    // preload('user') 的关系对象 —— 必须被剔除
    user: { id: 7, display_name: '张三', nickname: 'zhang', phone: '13800000000' },
    ...overrides,
  }
}

test.group('NotifyChannelTransformer 序列化', () => {
  test('item() 输出字段集合 == NotifyChannelRowDTO（固定 9 键，无 user 关系位、无时间列）', () => {
    const dto = NotifyChannelTransformer.item(makeMockChannel() as any)
    const actual = Object.keys(dto)
    assert.deepEqual(
      [...actual].sort(),
      [...CHANNEL_KEYS].sort(),
      `字段集合漂移！应为 ${[...CHANNEL_KEYS].sort()}，实际 ${actual.sort()}`,
    )
    for (const key of NOTIFY_CHANNEL_FORBIDDEN_KEYS) {
      assert.ok(!(key in dto), `泄漏了禁出网键：${key}`)
    }
    for (const key of DROP_KEYS) {
      assert.ok(!(key in dto), `时间列应从出网视图剔除：${key}`)
    }
  })

  test('webhook_url 原值保留（编辑弹窗回填依赖，前端只做掩码展示）', () => {
    const dto = NotifyChannelTransformer.item(makeMockChannel() as any)
    assert.equal(dto.webhook_url, 'https://open.feishu.cn/open-apis/bot/v2/hook/abcdef')
  })

  test('toggle 语义：status 逐次翻转形态直传；is_primary 不做二次归一（cast 单源 = AppBaseModel）', () => {
    const off = NotifyChannelTransformer.item(makeMockChannel({ status: 'disabled', is_primary: false }) as any)
    assert.equal(off.status, 'disabled')
    assert.equal(off.is_primary, false)
    // 反例留痕：模型钩子未 cast 的行（tinyint 0/1）Transformer 不兜底，避免两套 cast 口径漂移
    const raw = NotifyChannelTransformer.item(makeMockChannel({ is_primary: 1 }) as any)
    assert.equal(raw.is_primary, 1)
  })

  test('可空列缺值归一 null；时间列入参喂真值也不得出键', () => {
    const dto = NotifyChannelTransformer.item(
      makeMockChannel({ scope: undefined, last_sent_at: undefined }) as any,
    )
    assert.equal(dto.scope, null)
    assert.equal(dto.last_sent_at, null)
    // save 新建态与 list 读取态都不带 created_at／updated_at（投影层不取，JSON 里也就无键）
    const stamped = NotifyChannelTransformer.item(
      makeMockChannel({ created_at: '2026-09-01 08:00:00', updated_at: '2026-09-20 18:00:00' }) as any,
    )
    const json = JSON.parse(JSON.stringify(stamped))
    for (const key of DROP_KEYS) {
      assert.ok(!(key in json), `时间列经 JSON 序列化仍出键：${key}`)
    }
  })

  test('user_display_name 兜底链：display_name→nickname→phone 取首个非空，皆空/无关系为 null', () => {
    assert.equal(
      NotifyChannelTransformer.item(makeMockChannel() as any).user_display_name,
      '张三',
    )
    assert.equal(
      NotifyChannelTransformer.item(makeMockChannel({
        user: { id: 7, display_name: '', nickname: 'zhang', phone: '13800000000' },
      }) as any).user_display_name,
      'zhang',
    )
    assert.equal(
      NotifyChannelTransformer.item(makeMockChannel({
        user: { id: 7, display_name: null, nickname: null, phone: '13800000000' },
      }) as any).user_display_name,
      '13800000000',
    )
    assert.equal(
      NotifyChannelTransformer.item(makeMockChannel({
        user: { id: 7, display_name: '', nickname: '', phone: '' },
      }) as any).user_display_name,
      null,
    )
    const noRel = makeMockChannel()
    delete (noRel as Record<string, unknown>).user
    assert.equal(NotifyChannelTransformer.item(noRel as any).user_display_name, null)
  })

  test('collection() 保序（list 按 id desc，前端表格顺序即服务端顺序）', () => {
    const rows = [makeMockChannel({ id: 3 }), makeMockChannel({ id: 2 }), makeMockChannel({ id: 1 })]
    assert.deepEqual(
      NotifyChannelTransformer.collection(rows as any).map(r => r.id),
      [3, 2, 1],
    )
  })
})