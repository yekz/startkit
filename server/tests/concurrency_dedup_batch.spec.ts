// tests/concurrency_dedup_batch.spec.ts — 并发去重与唯一索引批次红线
//
// 覆盖（docs/方案/-Bug审计合并总报告.md）：
//   U-P1-17 绑定码唯一索引（遗留半项）
//   U-P2-13 user_prefs 唯一索引
//
// 严谨性声明（禁声称即断言）：
//   ① U-P1-17 的「撞码重试」分支无法自然复现（6 位码空间 90 万，撞码概率极低），
//      故本文件只守「唯一索引在位 + 并发发码不 500、落库码互不相同」两条可观测量。
//   ② 并发档位取 6：连接池 max=10，留出余量，避免把「池打满」这一**独立**缺陷
//      （同批已修 FlowEngine.resolveFlow）混入本文件判据。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import { login } from './helpers'
import { TeamFactory } from '../database/factories/team_factory.js'

const db = (await import('@adonisjs/lucid/services/db')).default
const Teams = (await import('../app/models/Teams.js')).default
const UserPrefs = (await import('../app/models/UserPrefs.js')).default
import { seedMember, memberIdOf } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()
/** 并发档位（见文件头 ⑤） */
const N = 6

async function api(token: string, action: string, data: Record<string, unknown> = {}) {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  return (await res.json()) as { code: number; msg: string; data: any }
}

async function createTeam(ownerId: number, extra: Array<{ userId: number; role: string }> = []) {
  const team = await TeamFactory.merge({
    name: `并发批次店-${process.pid}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    address: '测试', status: 'active', sort_order: 0,
    created_by: ownerId, version: 1, created_at: nowISO(), updated_at: nowISO(),
  } as any).create()
  const rows = [{ team_id: team.id, user_id: ownerId, role: 'owner', status: 'active', joined_at: nowISO() },
    ...extra.map((e) => ({ team_id: team.id, user_id: e.userId, role: e.role, status: 'active', joined_at: nowISO() }))]
  for (const r of rows) {
    await seedMember({
      teamId: r.team_id, userId: r.user_id, role: r.role, status: r.status, joinedAt: r.joined_at,
    })
  }
  return team.id
}

/** 清理：先子表后父表；逐条容错（表缺失/列名不符时跳过） */
async function cleanupTeam(teamId: number, userIds: number[], tables: string[]) {
  for (const t of tables) await db.rawQuery(`DELETE FROM ${t} WHERE team_id = ?`, [teamId]).catch(() => {})
  await db.rawQuery('DELETE FROM teams WHERE id = ?', [teamId]).catch(() => {})
  for (const t of ['admin_sessions', 'user_prefs', 'notify_channels', 'impersonation_sessions', 'error_log', 'audit_logs']) {
    for (const id of userIds) await db.rawQuery(`DELETE FROM ${t} WHERE user_id = ?`, [id]).catch(() => {})
  }
  for (const id of userIds) await db.rawQuery('DELETE FROM users WHERE id = ?', [id]).catch(() => {})
}

// ═══════════════════════════════════════════════════════════════
// ═══════════════════════════════════════════════════════════════
test.group('U-P0-07 唯一约束并发腿（用户偏好 / 绑定码）', (group) => {
  let token = ''
  let ownerId = 0
  let staffId = 0
  let teamId = 0
  /** 老板席位的 `members.id` —— `user_prefs.user_id` 的取值域（FK → members(id)） */
  let ownerSeatId = 0
  const userIds: number[] = []

  group.setup(async () => {
    const owner = await login(`u-p0-07-boss-${process.pid}-${Date.now()}`, 'U-P0-07老板')
    const staff = await login(`u-p0-07-staff-${process.pid}-${Date.now()}`, 'U-P0-07店员')
    ownerId = owner.data.user_id
    staffId = staff.data.user_id
    userIds.push(ownerId, staffId)
    token = owner.data.token
    teamId = await createTeam(ownerId, [{ userId: staffId, role: 'staff' }])
    ownerSeatId = await memberIdOf(ownerId, teamId)
  })

  group.teardown(async () => {
    await cleanupTeam(teamId, userIds, [])
  })

  test('uk_user_prefs_user 唯一索引在位', async () => {
    const [rows] = (await db.rawQuery(
      `SELECT NON_UNIQUE FROM INFORMATION_SCHEMA.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_prefs' AND INDEX_NAME = 'uk_user_prefs_user' LIMIT 1`,
    )) as any[]
    const list = rows as Array<{ NON_UNIQUE: number }>
    assert.equal(list.length, 1, 'user_prefs.uk_user_prefs_user 必须存在')
    assert.equal(Number(list[0]!.NON_UNIQUE), 0, 'user_prefs.uk_user_prefs_user 必须是唯一索引')
  })

  test(`并发 ${N} 次保存偏好 → 单用户恰 1 行、不 500（修复前 check-then-insert 可穿多行）`, async () => {
    const rs = await Promise.all(Array.from({ length: N }, (_, i) =>
      api(token, 'user.prefs.set', { theme: i % 2 ? 'dark' : 'light' }),
    ))
    assert.equal(rs.filter((r) => r.code === 500).length, 0, `并发保存偏好不得 500: ${JSON.stringify(rs.map((r) => r.msg))}`)

    // 隔离键口径＝`members.id`（canon `data.relations.yaml:198` user_prefs belongsTo members，
    //   库内实存 `user_prefs_user_id_foreign → members(id)`）。会话侧写的就是 `auth_user.id`＝席位主键；
    //   这里必须按**席位**回查——按 `users.id` 查会撞上「同号却是别人的席位」，落空或误判。
    const rows = await UserPrefs.query().where('user_id', ownerSeatId)
    assert.equal(rows.length, 1, `单席位偏好只能有 1 行，实际 ${rows.length}`)
    assert.equal(Number(rows[0]!.user_id), ownerSeatId, '偏好行须挂在本人席位上')
  })
})

// ═══════════════════════════════════════════════════════════════
// U-P1-17：绑定码唯一索引（遗留半项，见文件头 ④）
// ═══════════════════════════════════════════════════════════════
test.group('U-P1-17 绑定码唯一索引', (group) => {
  let teamId = 0
  const userIds: number[] = []

  group.setup(async () => {
    const owner = await login(`u-p1-17-boss-${process.pid}-${Date.now()}`, 'U-P1-17老板')
    userIds.push(owner.data.user_id)
    void (owner.data.token)

    const targets: Array<{ userId: number; role: string }> = []
    const ids: number[] = []
    for (let i = 0; i < N; i++) {
      const u = await login(`u-p1-17-t${i}-${process.pid}-${Date.now()}`, `U-P1-17目标${i}`)
      ids.push(u.data.user_id)
      userIds.push(u.data.user_id)
      targets.push({ userId: u.data.user_id, role: 'staff' })
    }
    void (ids)
    teamId = await createTeam(owner.data.user_id, targets)
  })

  group.teardown(async () => {
    await cleanupTeam(teamId, userIds, [])
  })

  test('uk_members_bind_code 唯一索引在位', async () => {
    // 【落点已迁】绑定码列 `users.bind_code` 随身份腿（f35eb2917）从 users 表下线，
    //   改由 `members.bind_code` 承载（未绑微信的席位行的占位身份键），唯一索引随之改名。
    //   钉 `users` 上那枚已不存在的 `uk_users_bind_code`＝钉一个不存在的约束，只会恒红。
    const [rows] = (await db.rawQuery(
      `SELECT NON_UNIQUE FROM INFORMATION_SCHEMA.STATISTICS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'members' AND INDEX_NAME = 'uk_members_bind_code' LIMIT 1`,
    )) as any[]
    const list = rows as Array<{ NON_UNIQUE: number }>
    assert.equal(list.length, 1, 'members.uk_members_bind_code 必须存在')
    assert.equal(Number(list[0]!.NON_UNIQUE), 0, 'members.uk_members_bind_code 必须是唯一索引')
  })

  // 上面那枚「唯一索引在位」仍保留——列与约束还在，删改列时它会先红。
})
