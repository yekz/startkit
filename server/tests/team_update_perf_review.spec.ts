// tests/team_update_perf_review.spec.ts — 业绩考核三列owner专属最小写入口（收尾 Q7／P2 L25 裁乙）
//
// 背景：团队产品面下线后，`teams.settings_perf_review_{enabled,min,reward}` 三列的宿主
// `team.update` 全仓零注册、`registry.ts` 无 `TeamsController` 引用 ⇒ 三列失去写入口，
// 而业绩考核口径仍在 task/perf 侧被读。裁乙＝恢复一枚**最小写入口**，不带回整个团队 CRUD。
//
// 本档钉四件（覆盖 ARCH-19 对该 action 的「Japa 真 dispatch」要求）：
//   ① owner 可写、落库真变化（version 自增）；
//   ② 非老板（staff）403——权限门在 handler 内 assertAnyTeamOwner，不是 RBAC 权限点；
//   ③ 乐观锁 version 不符 → 409；
//   ④ R20 阈值倒置（reward < min 且两值都 > 0）→ 400 拒写。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'
// 错误文案与错误码一律取单源（禁在 spec 里抄产品文案；守卫 test_assert_copy_triage ⑦ 桶只降不升）
import { COPY } from './fixtures/error-copy.js'
import { ERROR_CODES } from '../app/services/util.js'

const Teams = (await import('../app/models/Teams.js')).default
import { seedMember } from './fixtures/member-seed.js'

async function apiPost(action: string, data: Record<string, unknown> = {}, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action, data }),
  })
  const body = await res.json().catch(() => null) as any
  return { status: res.status, body }
}

async function login(code: string, nickname: string) {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname }),
  })
  const body = await res.json() as any
  return { userId: body.data?.user_id as number, token: body.data?.token as string }
}

test.group('team.updatePerfReview · 业绩考核三列最小写入口', (group) => {
  let ownerToken = ''
  let staffToken = ''
  let teamId = 0

  group.setup(async () => {
    const tag = `${process.pid}_${Date.now()}`
    const owner = await login(`perfrev_owner_${tag}`, '业绩老板')
    const staff = await login(`perfrev_staff_${tag}`, '业绩店员')
    ownerToken = owner.token
    staffToken = staff.token

    const s = await Teams.create({ name: `业绩店_${tag}`, status: 'active' } as any)
    teamId = s.id
    await seedMember({ teamId: s.id, userId: owner.userId, role: 'owner', status: 'active' })
    await seedMember({ teamId: s.id, userId: staff.userId, role: 'staff', status: 'active' })
  })

  test('① owner 可写、三列落库且 version 自增', async () => {
    const before = (await Teams.findOrFail(teamId)).toJSON() as any
    const { status, body } = await apiPost('team.updatePerfReview', {
      team_id: teamId,
      version: before.version,
      perf_review_enabled: true,
      perf_review_min: 3000,
      perf_review_reward: 5000,
    }, ownerToken)
    assert.equal(status, 200)
    assert.equal(body.code, 0, `owner 应可写：${JSON.stringify(body)}`)

    const after = (await Teams.findOrFail(teamId)).toJSON() as any
    assert.equal(after.settings_perf_review_enabled, true, '开关应落库')
    assert.equal(Number(after.settings_perf_review_min), 3000, '最低标准应落库')
    assert.equal(Number(after.settings_perf_review_reward), 5000, '奖励标准应落库')
    assert.equal(after.version, before.version + 1, `version 应自增：${before.version}→${after.version}`)
  })

  test('② 非老板（staff 成员）403 —— owner 护栏在 handler 内', async () => {
    const cur = (await Teams.findOrFail(teamId)).toJSON() as any
    const { status, body } = await apiPost('team.updatePerfReview', {
      team_id: teamId,
      version: cur.version,
      perf_review_enabled: false,
    }, staffToken)
    assert.equal(status, 200, '业务失败仍走 HTTP 200 包络')
    assert.equal(body.code, 403, `staff 非老板应 403：${JSON.stringify(body)}`)
  })

  test('③ version 不符 → 409（乐观锁）', async () => {
    const cur = (await Teams.findOrFail(teamId)).toJSON() as any
    const { body } = await apiPost('team.updatePerfReview', {
      team_id: teamId,
      version: cur.version + 100,
      perf_review_enabled: true,
    }, ownerToken)
    assert.equal(body.code, 409, `version 不符应 409：${JSON.stringify(body)}`)
  })

  test('④ R20 阈值倒置（reward < min 且均 > 0）→ 400 拒写', async () => {
    const cur = (await Teams.findOrFail(teamId)).toJSON() as any
    const { body } = await apiPost('team.updatePerfReview', {
      team_id: teamId,
      version: cur.version,
      perf_review_min: 5000,
      perf_review_reward: 3000,
    }, ownerToken)
    assert.equal(body.code, ERROR_CODES.badRequest, `阈值倒置应 400：${JSON.stringify(body)}`)
    assert.match(String(body.msg), COPY.team_perf_threshold_inverted, '文案须点名倒置原因（单源引用）')
  })
})
