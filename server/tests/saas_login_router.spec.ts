// tests/saas_login_router.spec.ts — SaaS 阶段 2 · 登录三入口分流（方案 §七）
//
// 钉住四条口径：
//   ① 平台身份优先（同一 openid 既属平台又属租户 → platform）；
//   ② members 1 条直进租户 / N>1 出选择器 / users 走 C 端（不发 admin_sessions）；
//   ③ 会话始终绑定单租户（user_id=选中 members 行，team_id 由该行决定）；
//   ④ 切租户重签 token 且旧会话失效。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
// Japa 引导由 ignitor-boot.ts 承担；成员/账号造数用 db.rawQuery 直接落库，
// 只有「造店」走集中源 TeamFactory（OD-12-B：本地造店桩只降不增）。

const {
  decideLoginRoute, routeLoginByOpenid, selectTenantMember,
  issueSessionForRoute, issueCEndSession, resolveCEndToken,
  switchTenant, resolveAdminSession, requirePlatformPerm,
  SESSION_SOURCE, tokenHashOf,
} = await import('../app/auth/login-router.js')
const { BUILTIN_ROLE_IDS } = await import('../app/auth/builtin-role-ids.js')
const { default: Members } = await import('../app/models/Members.js')
const { default: PlatformAdmins } = await import('../app/models/PlatformAdmins.js')
const { default: Users } = await import('../app/models/Users.js')
const { default: AdminSessions } = await import('../app/models/AdminSessions.js')
const { default: db } = await import('@adonisjs/lucid/services/db')

const uniq = () => `lr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

async function insertId(sql: string, params: unknown[]): Promise<number> {
  const [r] = await db.rawQuery(sql, params)
  return Number((r as { insertId: number }).insertId)
}

async function mkTeam(_name = '登录分流测试租户'): Promise<number> {
  // 只转调集中源（TeamFactory），本地不再直写 teams 表（OD-12-B：造店桩只降不增）。
  // 直连 factory 而非 factory_helper：本 spec 已由 ignitor-boot.ts boot 过 Ignitor，
  // 而 factory_helper 顶层仍引用一批已被删掉的成员工厂（历史遗留断链，见 docs/system/待办.md P0），不能走它。
  const { TeamFactory } = await import('../database/factories/team_factory.js')
  const team = await TeamFactory.create()
  return Number(team.id)
}
async function mkMember(openid: string, teamId: number, roleId: number = BUILTIN_ROLE_IDS.role_builtin_owner, status = 'active'): Promise<number> {
  return await insertId(
    `INSERT INTO members (team_id, openid, role_id, status, nickname, display_name, joined_at)
     VALUES (?, ?, ?, ?, '成员', '成员', NOW())`,
    [teamId, openid, roleId, status],
  )
}
async function mkPlatformAdmin(openid: string, roleId = BUILTIN_ROLE_IDS.role_builtin_platform_admin): Promise<number> {
  return await insertId(
    `INSERT INTO platform_admins (openid, role_id, status, nickname, display_name, created_at)
     VALUES (?, ?, 'active', '平台', '平台', NOW())`,
    [openid, roleId],
  )
}
async function mkUser(openid: string, roleId = BUILTIN_ROLE_IDS.role_builtin_end_user): Promise<number> {
  return await insertId(
    `INSERT INTO users (openid, nickname, display_name, status, role_id, created_at, updated_at)
     VALUES (?, 'C端', 'C端', 'active', ?, NOW(), NOW())`,
    [openid, roleId],
  )
}

test.group('login-router · 纯决策 decideLoginRoute', () => {
  test('平台优先：同时给平台账号、成员行、C 端用户 → kind=platform', async () => {
    const openid = uniq()
    const adminId = await mkPlatformAdmin(openid)
    await mkMember(openid, 1)
    await mkUser(openid + '_c')
    const admin = await PlatformAdmins.find(adminId)
    const member = await Members.query().where('openid', openid).first()
    const cUser = await Users.query().where('openid', openid + '_c').first()
    assert.ok(admin && member && cUser)
    const route = decideLoginRoute({ platformAdmin: admin, memberRows: [member], cEndUser: cUser })
    assert.equal(route.kind, 'platform', '平台身份优先于租户与 C 端')
  })

  test('members 1 条 → tenant_single；N>1 → tenant_select', async () => {
    const openid = uniq()
    const t2 = await mkTeam()
    await mkMember(openid, 1)
    await mkMember(openid, t2)
    const rows = await Members.query().where('openid', openid).orderBy('id', 'asc').exec()
    assert.equal(rows.length, 2)
    assert.equal(decideLoginRoute({ memberRows: rows }).kind, 'tenant_select')
    const first = rows[0]
    assert.ok(first)
    assert.equal(decideLoginRoute({ memberRows: [first] }).kind, 'tenant_single')
  })

  test('无平台/成员、有 C 端用户 → c_end；全无 → none', async () => {
    const openid = uniq()
    const userId = await mkUser(openid)
    const cUser = await Users.find(userId)
    assert.ok(cUser)
    assert.equal(decideLoginRoute({ memberRows: [], cEndUser: cUser }).kind, 'c_end')
    assert.equal(decideLoginRoute({ memberRows: [] }).kind, 'none')
  })
})

test.group('login-router · routeLoginByOpenid 三入口分流', () => {
  test('平台 openid（且同 openid 也有成员行）→ 平台身份优先', async () => {
    const openid = uniq()
    await mkPlatformAdmin(openid)
    await mkMember(openid, 1)
    const route = await routeLoginByOpenid(openid)
    assert.equal(route.kind, 'platform')
  })

  test('单租户成员 openid → tenant_single，team_id 即该行', async () => {
    const openid = uniq()
    const t2 = await mkTeam()
    const memberId = await mkMember(openid, t2)
    const route = await routeLoginByOpenid(openid)
    assert.equal(route.kind, 'tenant_single')
    if (route.kind === 'tenant_single') {
      assert.equal(Number(route.member.id), memberId)
      assert.equal(Number(route.member.team_id), t2)
    }
  })

  test('多租户成员 openid → tenant_select，candidates 按 id 升序', async () => {
    const openid = uniq()
    const t2 = await mkTeam()
    const m1 = await mkMember(openid, 1)
    const m2 = await mkMember(openid, t2)
    const route = await routeLoginByOpenid(openid)
    assert.equal(route.kind, 'tenant_select')
    if (route.kind === 'tenant_select') {
      assert.deepEqual(route.candidates.map((m) => Number(m.id)), [m1, m2])
    }
  })

  test('C 端 openid → c_end；未知 openid → none', async () => {
    const openid = uniq()
    await mkUser(openid)
    assert.equal((await routeLoginByOpenid(openid)).kind, 'c_end')
    assert.equal((await routeLoginByOpenid(uniq())).kind, 'none')
    assert.equal((await routeLoginByOpenid(null)).kind, 'none')
  })

  test('非 active 成员行不参与分流（停用/离职不进选择器）', async () => {
    const openid = uniq()
    await mkMember(openid, 1, BUILTIN_ROLE_IDS.role_builtin_staff!, 'removed')
    const route = await routeLoginByOpenid(openid)
    assert.equal(route.kind, 'none')
  })
})

test.group('login-router · 会话签发 / 解析（绑定单租户）', () => {
  test('平台会话：source=platform，scope=platform，无 team_id，非只读', async () => {
    const openid = uniq()
    const adminId = await mkPlatformAdmin(openid)
    const route = await routeLoginByOpenid(openid)
    assert.equal(route.kind, 'platform')
    const issued = await issueSessionForRoute(route)
    assert.ok(issued)
    assert.equal(issued.source, SESSION_SOURCE.platform)
    assert.equal(issued.team_id, null)
    assert.equal(issued.readonly, false)
    assert.equal(issued.scope, 'platform')

    const row = await AdminSessions.query().where('token_hash', tokenHashOf(issued.token)).first()
    assert.ok(row)
    assert.equal(row.source, 'platform')
    assert.equal(Number(row.user_id), adminId)

    const resolved = await resolveAdminSession(issued.token)
    assert.ok(resolved)
    assert.equal(resolved.identityKind, 'platform_admin')
    assert.equal(resolved.scope, 'platform')
    assert.equal(resolved.teamId, null)
    assert.equal(resolved.readonly, false)
  })

  test('租户会话：source=tenant，team_id=选中成员行，scope=tenant', async () => {
    const openid = uniq()
    const t2 = await mkTeam()
    const memberId = await mkMember(openid, t2)
    const route = await routeLoginByOpenid(openid)
    const issued = await issueSessionForRoute(route)
    assert.ok(issued)
    assert.equal(issued.source, SESSION_SOURCE.tenant)
    assert.equal(issued.team_id, t2)
    assert.equal(issued.readonly, false)

    const resolved = await resolveAdminSession(issued.token)
    assert.ok(resolved)
    assert.equal(resolved.identityKind, 'member')
    assert.equal(Number(resolved.userId), memberId)
    assert.equal(resolved.teamId, t2)
    assert.equal(resolved.scope, 'tenant')
  })

  test('选择器 / C 端 / 无身份：一律不发 admin_sessions', async () => {
    const before = await AdminSessions.query().count('* as total')
    const multiOpenid = uniq()
    const t2 = await mkTeam()
    await mkMember(multiOpenid, 1)
    await mkMember(multiOpenid, t2)
    const cOpenid = uniq()
    await mkUser(cOpenid)

    assert.equal(await issueSessionForRoute(await routeLoginByOpenid(multiOpenid)), null)
    assert.equal(await issueSessionForRoute(await routeLoginByOpenid(cOpenid)), null)
    assert.equal(await issueSessionForRoute(await routeLoginByOpenid(uniq())), null)

    const after = await AdminSessions.query().count('* as total')
    const b = Number((before[0] as unknown as { total: number | string }).total)
    const a = Number((after[0] as unknown as { total: number | string }).total)
    assert.equal(a, b, '三入口分流不得为选择器/C 端/无身份写 admin_sessions')
  })

  test('C 端独立 token：HMAC 自描述，不落 admin_sessions', async () => {
    const openid = uniq()
    const userId = await mkUser(openid)
    const user = await Users.find(userId)
    assert.ok(user)
    const cEnd = issueCEndSession(user)
    assert.ok(cEnd.token.startsWith('c_'))
    assert.equal(cEnd.scope, 'c')
    assert.equal(cEnd.user_id, userId)

    const row = await AdminSessions.query().where('token_hash', tokenHashOf(cEnd.token)).first()
    assert.equal(row, null, 'C 端会话不发 admin_sessions')

    assert.deepEqual(resolveCEndToken(cEnd.token), { userId })
    const last = cEnd.token.slice(-1)
    assert.equal(resolveCEndToken(cEnd.token.slice(0, -1) + (last === 'a' ? 'b' : 'a')), null, '篡改签名须拒绝')
    assert.equal(resolveCEndToken('c_bogus.body.sig'), null)
    assert.equal(resolveCEndToken('not-a-c-token'), null)
  })
})

test.group('login-router · 选择租户 / 切换租户', () => {
  test('selectTenantMember 只认指定租户的 active 成员行', async () => {
    const openid = uniq()
    const t2 = await mkTeam()
    const m2 = await mkMember(openid, t2)
    const got = await selectTenantMember(openid, t2)
    assert.ok(got)
    assert.equal(Number(got.id), m2)
    assert.equal(await selectTenantMember(openid, 99999999), null)
    assert.equal(await selectTenantMember(null, t2), null)
  })

  test('切租户：重签 token、旧会话立即失效、新会话绑定新租户', async () => {
    const openid = uniq()
    const t2 = await mkTeam()
    const m1 = await mkMember(openid, 1)
    await mkMember(openid, t2)
    const first = await Members.find(m1)
    assert.ok(first)
    const issued = await issueSessionForRoute({ kind: 'tenant_single', member: first })
    assert.ok(issued)
    assert.equal(issued.team_id, 1)

    const next = await switchTenant(issued.token, t2)
    assert.ok(next, '同一 openid 在目标租户有 active 成员行应可切换')
    assert.notEqual(next.token, issued.token, '切租户必须重签 token')
    assert.equal(next.team_id, t2)
    assert.equal(next.source, SESSION_SOURCE.tenant)

    assert.equal(await resolveAdminSession(issued.token), null, '旧会话必须失效')
    const resolved = await resolveAdminSession(next.token)
    assert.ok(resolved)
    assert.equal(resolved.teamId, t2)
  })

  test('切到无身份租户 → null 且原会话仍有效（不误删）', async () => {
    const openid = uniq()
    const m1 = await mkMember(openid, 1)
    const first = await Members.find(m1)
    assert.ok(first)
    const issued = await issueSessionForRoute({ kind: 'tenant_single', member: first })
    assert.ok(issued)
    assert.equal(await switchTenant(issued.token, 99999999), null)
    assert.ok(await resolveAdminSession(issued.token), '切换失败不得把原会话删掉')
  })

  test('平台会话不可切租户（不存在跨租户 token）', async () => {
    const openid = uniq()
    await mkPlatformAdmin(openid)
    const issued = await issueSessionForRoute(await routeLoginByOpenid(openid))
    assert.ok(issued)
    const t2 = await mkTeam()
    assert.equal(await switchTenant(issued.token, t2), null)
  })
})

test.group('login-router · 平台域权限鉴权（requirePlatformPerm）', () => {
  test('平台会话 + 持 platform.tenant.manage → 放行；无该点 → 拒绝', async () => {
    const openid = uniq()
    const adminId = await mkPlatformAdmin(openid)
    const issued = await issueSessionForRoute(await routeLoginByOpenid(openid))
    assert.ok(issued)
    const resolved = await resolveAdminSession(issued.token)
    assert.ok(resolved)
    assert.equal(Number(resolved.userId), adminId)
    const ctx = { admin_session: resolved }
    await requirePlatformPerm(ctx, 'platform.tenant.manage')
    await assert.rejects(
      () => requirePlatformPerm(ctx, 'platform.permission.that.does.not.exist'),
      (e: unknown) => (e as { code?: number }).code === 403,
    )
  })

  test('租户会话 / 空会话 → 一律拒绝平台操作', async () => {
    const openid = uniq()
    await mkMember(openid, 1)
    const issued = await issueSessionForRoute(await routeLoginByOpenid(openid))
    assert.ok(issued)
    const resolved = await resolveAdminSession(issued.token)
    await assert.rejects(
      () => requirePlatformPerm({ admin_session: resolved }, 'platform.tenant.manage'),
      (e: unknown) => (e as { code?: number }).code === 403,
    )
    await assert.rejects(
      () => requirePlatformPerm({}, 'platform.tenant.manage'),
      (e: unknown) => (e as { code?: number }).code === 403,
    )
  })
})
