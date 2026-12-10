// tests/transformers.spec.ts — Transformer 序列化层验收
//
// 覆盖面：
//   1. TeamTransformer.item() 输出字段集合 == TeamDTO 契约
//   2. 敏感字段（owner_id/deleted_at/remind_log）不作为顶层键输出
//      （业绩考核三枚扁平列不外露原列名，只以 settings.perf_review_* 形态对该店 owner 回）
//      （version 例外：公开乐观锁契约，小程序 edit.ts/index.ts 与 admin-web TeamView 均依赖，定）
//   3. 扩展字段 my_role/is_view 正确注入（ctx + model 临时属性双路径）
//   4. collection() 批量转换正确 + 顺序保留
//
// 设计原则：纯单元测试，无需 DB，mock 同 shape 的 plain object 替代 Lucid 模型实例
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { TeamTransformer } from '../app/transformers/team.js'
import type { TeamDTO } from '../app/transformers/team.js'
import { TeamMemberTransformer } from '../app/transformers/team-member.js'
import { COPY_TEXT } from './fixtures/error-copy.js'
import { BUILTIN_ROLE_IDS } from '../app/auth/builtin-role-ids.js'

/** TeamDTO 固定字段集合（不含可选扩展字段）—— 契约单一事实源 */
const TEAM_DTO_FIXED_KEYS: ReadonlySet<string> = new Set([
  'id', 'name', 'address', 'description', 'logo_url',
  'status', 'sort_order', 'created_by', 'version',
  'created_at', 'updated_at',
])

/** 严禁出现在 DTO 中的敏感字段（version 属乐观锁公开契约，不在此列）
 * 改由三枚业绩考核扁平列充当「原列名不得出网」的断言面（出网只走 settings.perf_review_*）。 */
const TEAM_SENSITIVE_KEYS: ReadonlySet<string> = new Set([
  'owner_id', 'deleted_at', 'remind_log',
  'settings_perf_review_enabled', 'settings_perf_review_min', 'settings_perf_review_reward',
])

/** 构造最小合法 mock team（含敏感字段、空值边界） */
function makeMockTeam(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 1,
    name: '测试店铺',
    address: '北京市朝阳区',
    description: null as string | null,
    logo_url: null as string | null,
    status: 'active',
    sort_order: 0,
    created_by: 99,
    created_at: '2026-08-01T00:00:00.000Z',
    updated_at: '2026-09-01T00:00:00.000Z',
    // 敏感字段 —— 必须被剔除
    deleted_at: null,
    version: 3,
    settings_perf_review_enabled: true,
    settings_perf_review_min: '1000.00',
    settings_perf_review_reward: '3000.00',
    remind_log: [],
    ...overrides,
  }
}

test.group('TeamTransformer 序列化', () => {
  test('item() 输出字段集合 == TeamDTO 契约（固定 13 键，含乐观锁 version 与店级营业时间覆盖）', () => {
    const team = makeMockTeam()
    const dto = TeamTransformer.item(team as any)
    // 排除可能注入的扩展字段再验证
    const baseKeys = Object.keys(dto).filter(k => k !== 'my_role' && k !== 'is_view')
    assert.deepEqual(
      [...baseKeys].sort(),
      [...TEAM_DTO_FIXED_KEYS].sort(),
      `字段集合漂移！DTO 固定字段应为 ${[...TEAM_DTO_FIXED_KEYS].sort()}，实际 ${baseKeys.sort()}`
    )
  })

  test('item() 剔除全部敏感字段', () => {
    const team = makeMockTeam()
    const dto = TeamTransformer.item(team as any)
    const leaked = [...TEAM_SENSITIVE_KEYS].filter(key => key in dto)
    assert.deepEqual(leaked, [], `敏感字段泄露到 DTO 输出：${leaked}`)
  })

  test('item() 对 null/undefined 源字段做 ?? null / ?? 0 归一化', () => {
    const team = makeMockTeam({
      sort_order: undefined,
      created_by: undefined,
      // ⇒ 改钉同族可空列 address（归一化目的不变）
      address: undefined,
      description: undefined,
    })
    const dto = TeamTransformer.item(team as any)
    assert.equal(dto.sort_order, 0)
    assert.equal(dto.created_by, 0)
    assert.equal(dto.address, null)
    assert.equal(dto.description, null)
  })

  test('item() 通过 ctx 注入 my_role / is_view 扩展字段', () => {
    const team = makeMockTeam()
    const dto = TeamTransformer.item(team as any, { my_role: 'manager', is_view: true } as any)
    assert.equal(dto.my_role, 'manager')
    assert.equal(dto.is_view, true)
  })

  test('item() 通过 model 实例临时属性注入 my_role / is_view（回退路径）', () => {
    const team = makeMockTeam({ my_role: 'cashier', is_view: false })
    const dto = TeamTransformer.item(team as any)
    assert.equal(dto.my_role, 'cashier')
    assert.equal(dto.is_view, false)
  })

  test('item() ctx 注入优先于 model 临时属性', () => {
    const team = makeMockTeam({ my_role: 'cashier' })
    const dto = TeamTransformer.item(team as any, { my_role: 'owner' } as any)
    assert.equal(dto.my_role, 'owner', 'ctx 注入应覆盖 model 上的同名字段')
  })

  test('item() settings：该店 owner 回业绩考核三真值，DECIMAL 字符串归一成 number', () => {
    const team = makeMockTeam({
      settings_perf_review_enabled: false,
      settings_perf_review_min: '1000.00',
      settings_perf_review_reward: '3000.50',
    })
    const dto = TeamTransformer.item(team as any, { my_role: 'owner' } as any)
    // 缺键会让已关的开关刷新后显示成「开」（会撒谎的开关），故真值必须由服务端给
    assert.equal(dto.settings?.perf_review_enabled, false)
    assert.equal(dto.settings?.perf_review_min, 1000, 'mysql2 回字符串，出网归一成 number')
    assert.equal(dto.settings?.perf_review_reward, 3000.5)
    assert.deepEqual(Object.keys(dto.settings ?? {}).sort(),
      ['perf_review_enabled', 'perf_review_min', 'perf_review_reward'])
  })

  test('item() settings：脏值 fail-safe 落 0/缺省开；非 owner 整段不回', () => {
    const dirty = TeamTransformer.item(makeMockTeam({
      settings_perf_review_min: 'abc',
      settings_perf_review_reward: null,
    }) as any, { my_role: 'owner' } as any)
    assert.equal(dirty.settings?.perf_review_min, 0, '脏 DECIMAL 落 0＝不考核，禁回 NaN')
    assert.equal(dirty.settings?.perf_review_reward, 0, 'NULL 落 0＝不考核')

    const undefinedSwitch = TeamTransformer.item(
      makeMockTeam({ settings_perf_review_enabled: undefined }) as any,
      { my_role: 'owner' } as any
    )
    assert.equal(undefinedSwitch.settings?.perf_review_enabled, true, '开关缺省＝开（`!== false` 判据）')

    const staff = TeamTransformer.item(makeMockTeam() as any, { my_role: 'staff' } as any)
    assert.equal(staff.settings, undefined, '店级治理项不外露给店长/店员')
  })

  test('collection() 批量转换 + 顺序保留', () => {
    const teams = [
      makeMockTeam({ id: 3, name: 'C店', sort_order: 3 }),
      makeMockTeam({ id: 1, name: 'A店', sort_order: 1 }),
      makeMockTeam({ id: 2, name: 'B店', sort_order: 2 }),
    ]
    const ctx = { my_role: 'staff' } as any
    const dtos = TeamTransformer.collection(teams as any[], ctx)
    assert.equal(dtos.length, 3)
    assert.deepEqual(dtos.map((d: TeamDTO) => d.id), [3, 1, 2], 'collection 应保留输入数组顺序')
    for (const d of dtos) {
      assert.equal(d.my_role, 'staff')
      for (const key of TEAM_SENSITIVE_KEYS) {
        assert.ok(!(key in d), `敏感字段 ${key} 在 collection 输出中泄露`)
      }
    }
  })

  test('collection() 空输入返回空数组', () => {
    assert.deepEqual(TeamTransformer.collection([] as any[]), [])
  })
})

// ── member 域（接线，方案阶段一 Step 2 点名项）──

/**
 * `TeamMemberListRowDTO` 固定字段集合。
 *
 * 【加入码已下线】`invite_code`（源自 `members.bind_code`）随「邀请／加入码／模拟登录」整组
 * 产品面一起退役（见 `TeamMembersController` 文件头）⇒ 它**不再是门控可选键**，而是
 * 任何 ctx 下都不得出网的键。下方单列一条守卫钉这件事，防哪天有人把 bind_code 顺手带出来。
 */
const MEMBER_DTO_FIXED_KEYS: ReadonlySet<string> = new Set([
  'id', 'team_id', 'user_id', 'role', 'status',
  'nickname', 'display_name', 'avatar_url', 'avatar_temp_url', 'phone',
  'has_wechat', 'openid',
  'invited_at', 'joined_at', 'removed_at', 'left_at', 'primary_team_id',
  // 人级业绩考核开关＝`app/transformers/wire.ts` 声明的固定键（`TeamMemberDTO.perf_review_enabled: boolean`）
  'perf_review_enabled',
])

/** 标准微信 openid 形态（o + 27 位）——has_wechat 判据见 services/openid.ts */
const REAL_OPENID = `o${'a'.repeat(27)}`
/** 占位行的假值 openid 形态（非标准形态 ⇒ 视为未绑微信） */
const PLACEHOLDER_OPENID = 'fake_placeholder_13'

/**
 * 构造成员行（**members 行本身就是完整身份档**，不再有关联 users 腿）。
 *
 * 口径（`f35eb2917` 身份腿之后）：展示名／头像／手机号／微信态全部长在成员行上，
 * 每租户一份；`user_id` 出网值 = `row.id`（人员列取值域＝members.id）。
 */
function makeMemberInput(row: Partial<Record<string, unknown>> = {}) {
  return {
    row: {
      id: 11,
      team_id: 3,
      openid: REAL_OPENID,
      role_id: BUILTIN_ROLE_IDS.role_builtin_staff,
      status: 'active',
      nickname: '张三',
      display_name: '店长张三',
      avatar_url: 'http://a/1.png',
      phone: '138',
      perf_review_enabled: true,
      invited_at: '2026-09-01 10:00:00',
      joined_at: '2026-09-02 10:00:00',
      removed_at: null,
      left_at: null,
      ...row,
    },
  }
}

test.group('TeamMemberTransformer 序列化', () => {
  test('item() 输出字段集合 == wire 契约（18 固定键，无任何可选键）', () => {
    const dto = TeamMemberTransformer.item(makeMemberInput())
    assert.deepEqual(
      Object.keys(dto).sort(),
      [...MEMBER_DTO_FIXED_KEYS].sort(),
      `字段集合漂移！应为 ${[...MEMBER_DTO_FIXED_KEYS].sort()}，实际 ${Object.keys(dto).sort()}`,
    )
    // 带「门控」ctx 也照旧同集合——加入码下线后 transformer 不再有可选键
    const withCtx = TeamMemberTransformer.item(makeMemberInput(), { canSeeInviteCode: true })
    assert.deepEqual(Object.keys(withCtx).sort(), [...MEMBER_DTO_FIXED_KEYS].sort(), 'ctx 不再改变键集合')
  })

  test('加入码已随产品面下线：bind_code 在任何 ctx 下都不得出网（禁换名泄露）', () => {
    for (const ctx of [undefined, { canSeeInviteCode: false }, { canSeeInviteCode: true },
      { canSeeInviteCode: () => true }]) {
      const dto = TeamMemberTransformer.item(
        makeMemberInput({ status: 'pending', bind_code: '123456' }),
        ctx as any,
      )
      assert.ok(!('invite_code' in dto), `invite_code 不得出网（ctx=${JSON.stringify(ctx)}）`)
      assert.ok(!Object.values(dto).includes('123456'), '绑定码本体禁以任何键名泄露')
    }
  })

  test('跨店聚合：逐行同形态（不再有按店谓词可门控）', () => {
    const dtos = TeamMemberTransformer.collection(
      [
        makeMemberInput({ id: 11, team_id: 1, status: 'pending', bind_code: '111111' }),
        makeMemberInput({ id: 12, team_id: 2, status: 'pending', bind_code: '222222' }),
      ],
      { canSeeInviteCode: (teamId: number) => teamId === 1 },
    )
    assert.equal(dtos.length, 2)
    for (const d of dtos) {
      assert.deepEqual(Object.keys(d).sort(), [...MEMBER_DTO_FIXED_KEYS].sort(), '逐店同形态')
      assert.ok(!('invite_code' in d), '聚合面上同样不得带绑定码')
    }
  })

  test('待加入行（未绑微信）：昵称回落占位文案，微信态与手机号清空', () => {
    const dto = TeamMemberTransformer.item(makeMemberInput({ status: 'pending', openid: null, nickname: null }))
    assert.equal(dto.nickname, COPY_TEXT.member_pending_nickname)
    assert.equal(dto.openid, '')
    assert.equal(dto.has_wechat, false)

    // 展示面清空的行：头像/手机号回落空值，主租户恒等于本行 team_id
    const bare = TeamMemberTransformer.item(
      makeMemberInput({ avatar_url: null, phone: null, display_name: null }),
    )
    assert.equal(bare.avatar_url, '')
    assert.equal(bare.phone, null)
    assert.equal(bare.primary_team_id, 3, '主租户恒等于本行 team_id（成员行即租户绑定）')
  })

  test('has_wechat 走 openid 形态判据：占位假值 openid 算未绑，真形态算已绑', () => {
    const placeholder = TeamMemberTransformer.item(makeMemberInput({ openid: PLACEHOLDER_OPENID }))
    assert.equal(placeholder.has_wechat, false, '非标准形态 openid = 占位用户')
    assert.equal(placeholder.openid, PLACEHOLDER_OPENID, 'openid 原样出网（非凭据）')

    const real = TeamMemberTransformer.item(makeMemberInput({ openid: REAL_OPENID }))
    assert.equal(real.has_wechat, true)
  })

  test('已绑账号但无昵称 → 微信用户；joined/left/removed 原样透出', () => {
    const dto = TeamMemberTransformer.item(
      makeMemberInput({ status: 'left', left_at: '2026-09-20 09:00:00', removed_at: '2026-09-20 09:00:00', nickname: '' }),
    )
    assert.equal(dto.nickname, COPY_TEXT.wechat_placeholder_nickname)
    assert.equal(dto.left_at, '2026-09-20 09:00:00')
    assert.equal(dto.removed_at, '2026-09-20 09:00:00')
  })

  test('collection() 顺序保留 + 空输入空数组', () => {
    const inputs = [
      makeMemberInput({ id: 3 }),
      makeMemberInput({ id: 1 }),
      makeMemberInput({ id: 2 }),
    ]
    const dtos = TeamMemberTransformer.collection(inputs)
    assert.deepEqual(dtos.map((d) => d.id), [3, 1, 2], 'collection 应保留输入顺序')
    assert.deepEqual(TeamMemberTransformer.collection([]), [])
  })
})
