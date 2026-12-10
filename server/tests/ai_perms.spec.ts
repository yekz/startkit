// tests/ai_perms.spec.ts — AI 上下文权限解析（U-P1-13 红线）
//
// 【缺陷】AiController.ask 曾写 `perms: (ctx.auth_user as any).perms || []`。
//   `ctx.auth_user` 是 **Users 模型实例**，其上根本没有 perms 字段（权限由 team-access
//   注入 `ctx.state.perms`）；`as any` 把这一类型错误吞掉 → 运行时恒 undefined → 恒空集 →
//   ask-context.isAdminRole() 恒 false → AI 永远按「非管理员」口径组织上下文。
//
// 【修复】解析逻辑抽到 app/auth/ai-perms.ts（可测 + 不给 controller 加导出面）：
//   - 显式单店 → rbac.effectivePermsForTeam（owner = ALL_PERMS）
//   - 全局模式 → 所有可见店权限**交集**（fail-closed）
//
// 【红线】回退为 `(auth_user as any).perms || []`：用例 ① 立即变红（空集 ≠ ALL_PERMS）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const { UserFactory } = await import('../database/factories/user_factory.js')
const { resolveAiPerms } = await import('../app/auth/ai-perms.js')
const { ALL_PERMS } = await import('../app/utils/canon-rbac.js')

const nowISO = () => new Date().toISOString()

test.group('AI 权限解析 · U-P1-13 红线', () => {
  test('① owner 单店：解析出全量权限（旧实现恒空集）', async () => {
    const owner = await UserFactory.merge({ nickname: 'ai-perms-owner' }).create()
    const team = await Teams.create({
      name: 'ai-perms-A店', address: '测试', status: 'active',
      sort_order: 0, created_by: owner.id, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    await seedMember({
      teamId: team.id, userId: owner.id, role: 'owner',
      status: 'active', joinedAt: nowISO(),
    })

    const perms = await resolveAiPerms({ auth_user: { id: owner.id, openid: owner.openid } }, team.id, [])
    assert.ok(perms.length > 0, `owner 应解析出权限，实际空集（= 旧缺陷复现）`)
    assert.ok(
      perms.includes('task.manage'),
      `owner 权限应含 task.manage（管理员视角开关；2026-11-04 schedule.manage 更名 task.manage），实际 ${JSON.stringify(perms)}`,
    )
    assert.deepEqual(
      [...perms].sort(),
      [...ALL_PERMS].sort(),
      `owner 应持有与 ALL_PERMS 逐字相等的全量权限（旧实现恒空集），实际 ${JSON.stringify(perms)}`,
    )
  })

  test('② 非成员且无授权：解析为空集（不得凭空造权限）', async () => {
    const stranger = await UserFactory.merge({ nickname: 'ai-perms-stranger' }).create()
    const other = await UserFactory.merge({ nickname: 'ai-perms-other' }).create()
    const team = await Teams.create({
      name: 'ai-perms-B店', address: '测试', status: 'active',
      sort_order: 0, created_by: other.id, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })

    const perms = await resolveAiPerms({ auth_user: { id: stranger.id } }, team.id, [])
    assert.deepEqual(perms, [], '非本店成员且无角色授权 → 空集')
  })

  test('③ 全局模式取交集：仅部分店有权限的点不成立（fail-closed）', async () => {
    const owner = await UserFactory.merge({ nickname: 'ai-perms-multi' }).create()
    const other = await UserFactory.merge({ nickname: 'ai-perms-multi2' }).create()
    const teamA = await Teams.create({
      name: 'ai-perms-C店', address: '测试', status: 'active',
      sort_order: 0, created_by: owner.id, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    const teamB = await Teams.create({
      name: 'ai-perms-D店', address: '测试', status: 'active',
      sort_order: 0, created_by: other.id, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    // 只在 A 店是 owner；B 店与本用户无任何关系
    await seedMember({
      teamId: teamA.id, userId: owner.id, role: 'owner',
      status: 'active', joinedAt: nowISO(),
    })

    const onlyA = await resolveAiPerms({ auth_user: { id: owner.id, openid: owner.openid } }, teamA.id, [])
    assert.ok(onlyA.length > 0, '单看 A 店应有权限')

    const both = await resolveAiPerms({ auth_user: { id: owner.id, openid: owner.openid } }, null, [teamA.id, teamB.id])
    assert.deepEqual(
      both, [],
      '全局模式取交集：B 店无任何权限 → 交集为空（不得拿 A 店权限渲染 B 店数据）',
    )
  })

  test('④ 复用同店 ctx.state.perms；异店则重新解析（不串店）', async () => {
    const owner = await UserFactory.merge({ nickname: 'ai-perms-state' }).create()
    const team = await Teams.create({
      name: 'ai-perms-E店', address: '测试', status: 'active',
      sort_order: 0, created_by: owner.id, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    await seedMember({
      teamId: team.id, userId: owner.id, role: 'owner',
      status: 'active', joinedAt: nowISO(),
    })

    // 同店注入 → 原样复用（零额外查询）
    const reused = await resolveAiPerms(
      { auth_user: { id: owner.id, openid: owner.openid }, state: { teamId: team.id, perms: ['item.manage'] } },
      team.id,
      [],
    )
    assert.deepEqual(reused, ['item.manage'], '同店已有注入应直接复用')

    // 异店注入 → 不得复用（防拿错店权限）
    const notReused = await resolveAiPerms(
      { auth_user: { id: owner.id, openid: owner.openid }, state: { teamId: team.id + 1, perms: ['item.manage'] } },
      team.id,
      [],
    )
    assert.ok(notReused.length > 1, `异店注入不得复用，应重新解析，实际 ${JSON.stringify(notReused)}`)
  })

  test('⑤ 无 auth_user → 空集且不抛错（AI 前置鉴权失败时不得炸）', async () => {
    assert.deepEqual(await resolveAiPerms({} as any, 1, [1]), [], '无 auth_user → 空集')
    assert.deepEqual(await resolveAiPerms({ auth_user: { id: 1 } }, 1, []), await resolveAiPerms({ auth_user: { id: 1 } }, 1, []))
  })
})
