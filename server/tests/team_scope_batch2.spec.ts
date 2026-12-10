// tests/team_scope_batch2.spec.ts — 批次二红线：越权族（审计读可见店围栏 + 绑定码目标归属）
//
// 背景（docs/方案/-必然触发缺陷批次二方案）：
//   U-P0-16 audit.list/export 无可见店围栏 → 省略 team_id 读全平台、显式他店亦不校验；
//   U-P0-18 audit.monthly 单店分支吞任意 team_id → 他店整份月报越权可读；
//   U-P1-17 user.bindCode 仅判「任一店老板」→ 任意老板可给任意占位用户重发绑定码。
// 红线：移除任一守卫即红。
//
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { login, q } from './helpers'
import { BASE_URL } from './bootstrap.js'
import { TeamFactory } from '../database/factories/team_factory.js'

const nowISO = () => new Date().toISOString()

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')

async function api(token: string, data: Record<string, unknown>) {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify(data),
  })
  return res.json() as Promise<{ code: number; msg: string; data: any }>
}

/** 建店：owner 成员行 + 额外成员（role 可指定 staff/manager） */
async function seedTeam(
  name: string,
  ownerUserId: number,
  extra: { userId: number; role: string }[] = []
) {
  const team = await TeamFactory.merge({
    name, address: '测试', status: 'active',
    sort_order: 0, created_by: ownerUserId, version: 1,
    created_at: nowISO(), updated_at: nowISO(),
  }).create()
  await seedMember({
    teamId: team.id, userId: ownerUserId, role: 'owner',
    status: 'active', joinedAt: nowISO(),
  })
  for (const m of extra) {
    await seedMember({
      teamId: team.id, userId: m.userId, role: m.role as any,
      status: 'active', joinedAt: nowISO(),
    })
  }
  return team
}

test.group('U-P0-16/18 审计读可见店围栏', () => {
  async function seedAuditPair(tag: string) {
    const bossA = await login(`b2-audit-bossA-${tag}`, 'B2AuditBossA')
    const bossB = await login(`b2-audit-bossB-${tag}`, 'B2AuditBossB')
    const teamA = await seedTeam(`B2审计A店${tag}`, bossA.data.user_id)
    const teamB = await seedTeam(`B2审计B店${tag}`, bossB.data.user_id)
    const ts = '2026-09-17 08:00:00'
    await q(
      `INSERT INTO audit_logs (team_id, user_id, action, target_type, target_id, created_at)
       VALUES (?, ?, 'b2_scope_a', 'store', 0, ?), (?, ?, 'b2_scope_b', 'store', 0, ?), (NULL, ?, 'b2_scope_null', 'store', 0, ?)`,
      teamA.id, bossA.data.user_id, ts, teamB.id, bossB.data.user_id, ts, bossA.data.user_id, ts,
    )
    return { bossA, bossB, teamA, teamB }
  }

  test('缺省查询收敛到可见店：不见他店行（修复前读全平台）', async () => {
    const { bossA, teamA, teamB } = await seedAuditPair('def')
    const j = await api(bossA.data.token, { action: 'audit.list', data: {} })
    assert.equal(j.code, 0, `msg=${j.msg}`)
    const teamIds = new Set((j.data.logs as any[]).map((l) => Number(l.team_id)).filter((n) => n > 0))
    assert.ok(!teamIds.has(teamB.id), '缺省结果不得含他店日志')
    assert.ok(teamIds.has(teamA.id), '本店日志应在')
    assert.ok((j.data.logs as any[]).some((l) => l.action === 'b2_scope_null'), '老板可见 NULL 店平台级留痕')
  })

  test('显式传他店 team_id → 403；本店 → 200', async () => {
    const { bossA, teamA, teamB } = await seedAuditPair('exp')
    const denied = await api(bossA.data.token, { action: 'audit.list', data: { team_id: teamB.id } })
    assert.equal(denied.code, 403, `查他店应 403，实际 code=${denied.code} msg=${denied.msg}`)
    const ok = await api(bossA.data.token, { action: 'audit.list', data: { team_id: teamA.id } })
    assert.equal(ok.code, 0)
  })

  test('audit.export 同口径：他店 403 / 缺省不含他店行', async () => {
    const { bossA, teamB } = await seedAuditPair('csv')
    const denied = await api(bossA.data.token, { action: 'audit.export', data: { team_id: teamB.id } })
    assert.equal(denied.code, 403, `导出他店应 403，实际 code=${denied.code}`)
    const ok = await api(bossA.data.token, { action: 'audit.export', data: {} })
    assert.equal(ok.code, 0)
    assert.ok(!String(ok.data.csv).includes('b2_scope_b'), 'CSV 不得含他店行')
  })

  test('audit.monthly 单店分支吞他店 team_id → 403（all=true 正常）', async () => {
    const { bossA, teamA, teamB } = await seedAuditPair('mon')
    const denied = await api(bossA.data.token, {
      action: 'audit.monthly', data: { team_id: teamB.id, month: '2026-09' },
    })
    assert.equal(denied.code, 403, `他店月报应 403，实际 code=${denied.code} msg=${denied.msg}`)
    const ok = await api(bossA.data.token, {
      action: 'audit.monthly', data: { team_id: teamA.id, month: '2026-09' },
    })
    assert.equal(ok.code, 0, `本店月报应放行，msg=${ok.msg}`)
    const all = await api(bossA.data.token, {
      action: 'audit.monthly', data: { all: true, month: '2026-09' },
    })
    assert.equal(all.code, 0, `all=true 不应回归，msg=${all.msg}`)
  })
})

test.group('U-P1-17 绑定码目标归属', () => {


})
