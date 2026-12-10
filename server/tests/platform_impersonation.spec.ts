// tests/platform_impersonation.spec.ts — SaaS 阶段 2 · 只读 impersonation（Q5 裁定，方案 §四 §八）
//
// 钉住：
//   ① 服务层强制 readonly 标记（resolveAdminSession 依 source=impersonation 派生）；
//   ② 写类 handler 一律拒绝（白名单外 fail-closed），不依赖前端隐藏按钮；
//   ③ impersonation_sessions 留痕（impersonator 平台账号 / 目标成员 / 租户 / 可撤销）；
//   ④ 退出后会话立即失效；
//   ⑤ 端到端：带只读 token 调写类 action 被 403 拦在鉴权链，读类放行。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
// Japa 引导由 ignitor-boot.ts 承担；成员/平台账号造数用 db.rawQuery 直接落库，
// 只有「造店」走集中源 TeamFactory（OD-12-B：本地造店桩只降不增，勿再写第二份 INSERT INTO teams）。

const {
  PLATFORM_IMPERSONATION_ALLOWED_ACTIONS,
  assertActionAllowedUnderImpersonation,
  startPlatformImpersonation, stopPlatformImpersonation,
} = await import('../app/auth/impersonate.js')
const { resolveAdminSession, tokenHashOf, SESSION_SOURCE } = await import('../app/auth/login-router.js')
const { BUILTIN_ROLE_IDS } = await import('../app/auth/builtin-role-ids.js')
const { default: ImpersonationSessions } = await import('../app/models/ImpersonationSessions.js')
const { default: AdminSessions } = await import('../app/models/AdminSessions.js')
const { default: db } = await import('@adonisjs/lucid/services/db')

const uniq = () => `imp_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

async function insertId(sql: string, params: unknown[]): Promise<number> {
  const [r] = await db.rawQuery(sql, params)
  return Number((r as { insertId: number }).insertId)
}
async function mkTeam(_name = 'impersonation 测试租户'): Promise<number> {
  // 只转调集中源（TeamFactory），本地不再直写 teams 表。
  // 直连 factory 而非 factory_helper：本 spec 已由 ignitor-boot.ts boot 过 Ignitor，
  // 而 factory_helper 顶层仍引用一批已被删掉的成员工厂（历史遗留断链，见 docs/system/待办.md P0），不能走它。
  const { TeamFactory } = await import('../database/factories/team_factory.js')
  const team = await TeamFactory.create()
  return Number(team.id)
}
async function mkMember(teamId: number, roleId = BUILTIN_ROLE_IDS.role_builtin_owner, status = 'active'): Promise<number> {
  return await insertId(
    `INSERT INTO members (team_id, openid, role_id, status, nickname, display_name, joined_at)
     VALUES (?, ?, ?, ?, '成员', '成员', NOW())`,
    [teamId, uniq(), roleId, status],
  )
}
async function mkPlatformAdmin(roleId: number = BUILTIN_ROLE_IDS.role_builtin_platform_admin): Promise<number> {
  return await insertId(
    `INSERT INTO platform_admins (openid, role_id, status, nickname, display_name, created_at)
     VALUES (?, ?, 'active', '平台', '平台', NOW())`,
    [uniq(), roleId],
  )
}

/** 造齐「平台管理员 + 租户 + 该租户 active 成员」三件 */
async function fixture(adminRoleId: number = BUILTIN_ROLE_IDS.role_builtin_platform_admin) {
  const adminId = await mkPlatformAdmin(adminRoleId)
  const teamId = await mkTeam()
  const memberId = await mkMember(teamId)
  return { adminId, teamId, memberId }
}

const readonlySession = (overrides: Record<string, unknown> = {}) => ({
  source: SESSION_SOURCE.impersonation,
  identityKind: 'member' as const,
  userId: 1,
  teamId: 1,
  readonly: true,
  scope: 'tenant' as const,
  adminSessionId: 1,
  ...overrides,
})

test.group('只读 impersonation · 白名单与写类拒绝（服务层强制）', () => {
  test('白名单只收录读类：平台管理/写类 action 一律不在册', () => {
    for (const read of ['admin.me', 'team.list', 'audit.list', 'task.list', 'approval.center']) {
      assert.ok(PLATFORM_IMPERSONATION_ALLOWED_ACTIONS.has(read), `${read} 应属只读白名单`)
    }
    for (const write of [
      'task.create', 'member.invite', 'admin.configUpdate', 'role.create',
      'form_schema.save', 'platform.impersonate.start', 'admin.switchTenant',
      'totally.fake.action',
    ]) {
      assert.ok(!PLATFORM_IMPERSONATION_ALLOWED_ACTIONS.has(write), `${write} 不得在只读白名单`)
    }
  })

  test('非只读会话（平台/租户/C 端/空）→ 门禁不干预', () => {
    for (const s of [
      readonlySession({ readonly: false }),
      { ...readonlySession(), source: SESSION_SOURCE.tenant, readonly: false },
      null, undefined,
    ]) {
      assert.doesNotThrow(() => assertActionAllowedUnderImpersonation(s as never, 'task.create'))
    }
  })

  test('只读会话 + 白名单内读类 → 放行', () => {
    for (const read of ['admin.me', 'task.list', 'audit.list']) {
      assert.doesNotThrow(() => assertActionAllowedUnderImpersonation(readonlySession(), read))
    }
  })

  test('只读会话 + 写类/管理类/伪造 action → 一律 403（不依赖前端隐藏按钮）', () => {
    for (const write of [
      'task.create', 'member.invite', 'admin.configUpdate', 'role.create',
      'platform.impersonate.start', 'admin.switchTenant', 'totally.fake.action',
    ]) {
      assert.throws(
        () => assertActionAllowedUnderImpersonation(readonlySession(), write),
        (e: unknown) => (e as { code?: number }).code === 403,
        `${write} 必须被服务层拒绝`,
      )
    }
  })
})

test.group('只读 impersonation · 会话签发与留痕', () => {
  test('startPlatformImpersonation → 留痕行 + readonly 会话（source=impersonation）', async () => {
    const { adminId, teamId, memberId } = await fixture()
    const result = await startPlatformImpersonation({ adminId, teamId, memberId })
    assert.equal(result.readonly, true)
    assert.equal(result.team_id, teamId)
    assert.equal(result.member_id, memberId)
    assert.ok(result.token)

    const imp = await ImpersonationSessions.query().where('token', result.token).first()
    assert.ok(imp, 'impersonation_sessions 必须留痕')
    assert.equal(Number(imp.impersonator_id), adminId)
    assert.equal(Number(imp.user_id), memberId)
    assert.equal(Number(imp.team_id), teamId)
    assert.equal(imp.revoked, false)

    const row = await AdminSessions.query().where('token_hash', tokenHashOf(result.token)).first()
    assert.ok(row)
    assert.equal(row.source, SESSION_SOURCE.impersonation)

    const resolved = await resolveAdminSession(result.token)
    assert.ok(resolved, '只读会话应可解析')
    assert.equal(resolved.readonly, true)
    assert.equal(resolved.identityKind, 'member')
    assert.equal(resolved.teamId, teamId)
  })

  test('非平台角色（C 端档）发起 → 403', async () => {
    const { adminId, teamId, memberId } = await fixture(BUILTIN_ROLE_IDS.role_builtin_end_user!)
    await assert.rejects(
      () => startPlatformImpersonation({ adminId, teamId, memberId }),
      (e: unknown) => (e as { code?: number }).code === 403,
    )
  })

  test('平台账号不存在 / 租户不存在 / 成员不属于该租户 → 拒绝', async () => {
    const { teamId, memberId } = await fixture()
    await assert.rejects(
      () => startPlatformImpersonation({ adminId: 99999999, teamId, memberId }),
      (e: unknown) => (e as { code?: number }).code === 403,
    )
    const { adminId } = await fixture()
    await assert.rejects(
      () => startPlatformImpersonation({ adminId, teamId: 99999999, memberId }),
      (e: unknown) => (e as { code?: number }).code === 404,
    )
    await assert.rejects(
      () => startPlatformImpersonation({ adminId, teamId, memberId: 99999999 }),
      (e: unknown) => (e as { code?: number }).code === 404,
    )
  })

  test('stopPlatformImpersonation：留痕撤销 + 会话立即失效', async () => {
    const { adminId, teamId, memberId } = await fixture()
    const result = await startPlatformImpersonation({ adminId, teamId, memberId })
    assert.ok(await resolveAdminSession(result.token))

    assert.equal(await stopPlatformImpersonation(result.token), true)
    const imp = await ImpersonationSessions.query().where('token', result.token).first()
    assert.ok(imp)
    assert.equal(imp.revoked, true, '退出后留痕行须置 revoked')
    assert.equal(
      await AdminSessions.query().where('token_hash', tokenHashOf(result.token)).first(),
      null,
      '退出后 admin_sessions 行须删除',
    )
    assert.equal(await resolveAdminSession(result.token), null, '退出后 token 不得再解析')
    assert.equal(await stopPlatformImpersonation('no-such-token'), false)
  })
})

test.group('只读 impersonation · 端到端写类 handler 拒绝（鉴权链强制）', () => {
  test('带只读 token 调 task.create → 403；调读类 task.list 不被门禁拦', async () => {
    const { BASE_URL } = await import('./bootstrap.js')
    const { adminId, teamId, memberId } = await fixture()
    const result = await startPlatformImpersonation({ adminId, teamId, memberId })

    const call = async (action: string) => {
      const res = await fetch(`${BASE_URL}/api`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${result.token}` },
        body: JSON.stringify({ action, data: { team_id: teamId } }),
      })
      return (await res.json()) as { code: number; msg: string }
    }

    const write = await call('task.create')
    assert.equal(write.code, 403, '写类 handler 必须在服务层被拒，不能落到业务层')

    const read = await call('task.list')
    assert.notEqual(read.code, 403, '读类 action 不得被只读门禁误拦')
  })
})
