// tests/admin_console_scope.spec.ts — SaaS 阶段 2 · §三硬约束 2 准入矩阵
//
// 方案 §八 风险表对「admin-console.ts 准入判定重写（改为读 role.scope）」的缓解措施明确要求：
//   **先写测试用例矩阵（4 角色 × 5 入口），再改实现**。本文件即该矩阵，落 Japa 域测试。
//
// 判据口径（方案 §三 §四 §七）：
//   · 准入只认 `roles.scope`，不认角色名 —— 加角色不必改准入代码；
//   · platform → 平台域；tenant → 租户域；c → 一律拒绝后台登录；
//   · 平台管理员经 impersonation 只读进入租户后台（Q5 裁定，mode=readonly）；
//   · 未知 / 空 scope 一律 fail-closed 拒绝。
//
// 5 入口取方案 §七「登录与会话」表的五行 + 双后台边界（§四）：
//   platform_console（SaaS 管理后台）／tenant_console（租户后台）／mp_b（小程序 B 端）
//   ／mp_c（小程序 C 端）／impersonation（平台只读进入）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
// Japa 引导由 ignitor-boot.ts 承担；本 spec 用 db.rawQuery 直接落库，不依赖 Lucid Factory。

const { scopeAccessForEntry, canAccessAdminConsole } = await import('../app/auth/admin-console.js')
const { BUILTIN_ROLES } = await import('../app/utils/canon-rbac.js')
const { BUILTIN_ROLE_IDS } = await import('../app/auth/builtin-role-ids.js')
// G-2③②′：scope / 内置角色枚举一律消费 canon 生成物 VALUES，不内联字面量副本。
const { VALUES } = await import('../app/canon-enums.generated.js')
const { default: db } = await import('@adonisjs/lucid/services/db')

type Entry = 'platform_console' | 'tenant_console' | 'mp_b' | 'mp_c' | 'impersonation'
type Domain = 'platform' | 'tenant' | 'c' | null
type Mode = 'full' | 'readonly' | null
interface Access { allowed: boolean; domain: Domain; mode: Mode }

const ENTRIES: readonly Entry[] = [
  'platform_console', 'tenant_console', 'mp_b', 'mp_c', 'impersonation',
]

const allow = (domain: Exclude<Domain, null>, mode: Exclude<Mode, null>): Access =>
  ({ allowed: true, domain, mode })
const deny: Access = { allowed: false, domain: null, mode: null }

/** 期望矩阵：scope × entry → Access。这是本轮准入判定的唯一期望表。 */
const EXPECTED: Record<string, Record<Entry, Access>> = {
  platform: {
    platform_console: allow('platform', 'full'),
    tenant_console: deny,
    mp_b: deny,
    mp_c: deny,
    impersonation: allow('tenant', 'readonly'),
  },
  tenant: {
    platform_console: deny,
    tenant_console: allow('tenant', 'full'),
    mp_b: allow('tenant', 'full'),
    mp_c: deny,
    impersonation: deny,
  },
  c: {
    platform_console: deny,
    tenant_console: deny,
    mp_b: deny,
    mp_c: allow('c', 'full'),
    impersonation: deny,
  },
}

/** 4 类内置角色（方案 §三 表格四行）→ 其 scope 由 canon 生成物读出，不写死字符 */
const ROLE_FIXTURES = [
  { label: '系统管理员', slug: 'role_builtin_platform_admin' },
  { label: '管理员（老板）', slug: 'role_builtin_owner' },
  { label: '员工（店员）', slug: 'role_builtin_staff' },
  { label: '注册用户', slug: 'role_builtin_end_user' },
] as const

function canonScopeOf(slug: string): string | null {
  const role = BUILTIN_ROLES.find((r) => r.id === slug)
  return role ? role.scope : null
}

test.group('admin-console · 4 角色 × 5 入口 准入矩阵（§八 风险缓解）', () => {
  for (const fixture of ROLE_FIXTURES) {
    const scope = canonScopeOf(fixture.slug)
    assert.ok(scope, `canon 缺少内置角色 ${fixture.slug}`)
    const row = EXPECTED[scope]
    assert.ok(row, `期望矩阵缺 scope=${scope} 这一行`)

    for (const entry of ENTRIES) {
      const want: any = (row as any)[entry]
      assert.ok(want, `期望矩阵缺 ${scope} × ${entry} 这一格`)
      test(`${fixture.label}(scope=${scope}) × ${entry} → ${want.allowed ? '放行' : '拒绝'}`, () => {
        const got = scopeAccessForEntry(scope, entry)
        assert.deepEqual(got, want, `角色 ${fixture.label} 在入口 ${entry} 的准入判定不符`)
      })
    }
  }

  test('矩阵规模自证：4 类角色 × 5 入口 = 20 格，且 scope 只有 platform/tenant/c 三档', () => {
    assert.equal(ROLE_FIXTURES.length, 4)
    assert.equal(ENTRIES.length, 5)
    assert.deepEqual(Object.keys(EXPECTED).sort(), [...(VALUES.role_scope ?? [])].sort())
    // 每类角色的期望行都覆盖全部 5 个入口
    for (const scope of Object.keys(EXPECTED)) {
      const row = EXPECTED[scope]
      assert.ok(row, `期望矩阵缺 scope=${scope}`)
      assert.deepEqual(Object.keys(row).sort(), [...ENTRIES].sort())
    }
  })
})

test.group('admin-console · 判据只认 scope，不认角色名', () => {
  test('同 scope 不同角色（老板 / 店长 / 店员）结果逐格一致', () => {
    // 先钉集合非空：canon 角色枚举若空，循环体一条断言都不执行＝假绿。
    const slugs = VALUES.role_builtin ?? []
    assert.ok(slugs.length > 0, 'canon.d/data.enums.yaml 的 role_builtin 不得为空')
    for (const slug of slugs) {
      const scope = canonScopeOf(slug)
      assert.equal(scope, 'tenant', `${slug} 应归 tenant 档`)
      for (const entry of ENTRIES) {
        assert.deepEqual(
          scopeAccessForEntry(scope, entry),
          EXPECTED.tenant![entry],
          `${slug} × ${entry} 不得因角色名不同而改变准入`,
        )
      }
    }
  })

  test('未知 / 空 / 大小写异常 scope 一律 fail-closed 拒绝全 5 入口', () => {
    for (const bad of [null, undefined, '', 'PLATFORM', 'Tenant', 'root', 'unknown']) {
      for (const entry of ENTRIES) {
        assert.deepEqual(
          scopeAccessForEntry(bad as never, entry),
          deny,
          `scope=${JSON.stringify(bad)} × ${entry} 不得放行`,
        )
      }
    }
  })

  test('c 档对三个后台入口（platform/tenant console + impersonation）一律拒绝', () => {
    for (const entry of ['platform_console', 'tenant_console', 'impersonation'] as const) {
      assert.equal(scopeAccessForEntry('c', entry).allowed, false, `c 档不得进入 ${entry}`)
    }
  })

  test('平台域只读进入：impersonation 的 mode 必须是 readonly（写类 handler 据此拒绝）', () => {
    const access = scopeAccessForEntry('platform', 'impersonation')
    assert.equal(access.allowed, true)
    assert.equal(access.domain, 'tenant')
    assert.equal(access.mode, 'readonly', '平台进入租户一律只读，不得是 full')
  })
})

test.group('admin-console · canAccessAdminConsole 按 role.scope 实库判定', () => {
  const uniq = () => `scope_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

  /** 直接落一行 members（唯一键 (openid, team_id)；team_id=1 为基线租户） */
  async function mkMember(roleId: number, status = 'active'): Promise<number> {
    const openid = uniq()
    const [res] = await db.rawQuery(
      `INSERT INTO members (team_id, openid, role_id, status, nickname, display_name, joined_at)
       VALUES (1, ?, ?, ?, '准入测试', '准入测试', NOW())`,
      [openid, roleId, status],
    )
    return Number((res as { insertId: number }).insertId)
  }

  test('挂 C 端内置档（roles.scope=c）的身份行 → 拒绝后台登录', async () => {
    // 负例取「身份行误挂 c 档」而非 users.id：members.id 与 users.id 取值域重叠，
    // 用 users.id 调本函数会把同号的成员行误当本人（见 canAccessAdminConsole 头注）。
    // 这里直接钉判据本身＝scope=c 一律拒绝，与角色名无关。
    const memberId = await mkMember(BUILTIN_ROLE_IDS.role_builtin_end_user)
    assert.equal(await canAccessAdminConsole(memberId), false, 'c 档一律拒绝后台登录')
  })

  test('租户老板档成员行（scope=tenant 且持 admin.login）→ 放行', async () => {
    const memberId = await mkMember(BUILTIN_ROLE_IDS.role_builtin_owner)
    assert.equal(await canAccessAdminConsole(memberId), true)
  })

  test('租户店员档成员行（scope=tenant 但无 admin.login）→ 拒绝后台登录', async () => {
    const memberId = await mkMember(BUILTIN_ROLE_IDS.role_builtin_staff)
    assert.equal(await canAccessAdminConsole(memberId), false, '租户域仍需 admin.login 权限点')
  })

  test('无角色 / 查无此人的成员 id → 拒绝（fail-closed）', async () => {
    assert.equal(await canAccessAdminConsole(0), false)
    assert.equal(await canAccessAdminConsole(99999999), false)
  })
})
