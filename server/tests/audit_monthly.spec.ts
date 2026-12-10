//
// 覆盖（对齐方案 §3 口径，逐条断言）：
//   1. 任务归属月 = due_at 所在月；due_at IS NULL 单列 no_due_at 桶，不进完成率
//   2. 会签（mode=1）需 completed_by 覆盖全员才计完成
//   3. 个人维度：assignee_ids 展开多责任人 → 每人各计一次分配
//   4. 超时率分母 = 完成数（非分配数）
//   5. 越权：无 report.view 的 staff → 403
//   6. 参数校验：month 格式错 → 400
//   7. all=true 多店聚合：team_scope=all／team_id=0／operations 成员数含主店成员
//
//
// 说明：本文件只测「聚合口径」，不测 HTTP 渲染；数据用 Lucid 直接构造（精确边界），
// 走真实 HTTP POST /api 触发（对齐其它域 spec 的 HTTP 先例）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'
import { TeamFactory } from '../database/factories/team_factory.js'
import { login } from './helpers'

const Users = (await import('../app/models/Users.js')).default
const Teams = (await import('../app/models/Teams.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const { monthlyReport } = await import('../app/services/AuditMonthlyService.js')
import { seedMember, memberIdOf } from './fixtures/member-seed.js'

async function api(action: string, data: unknown, token: string) {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  return (await res.json()) as { code: number; msg: string; data: any }
}

test.group('月度审计看板 · 聚合口径', (group) => {
  let teamId = 0
  let ownerToken = ''
  let ownerId = 0
  /** 老板的 **users.id**（只用于建店/seedMember；`ownerId` 是席位主键） */
  let ownerUserId = 0
  let staffToken = ''
  let staffId = 0
  const MONTH = '2026-08'

  group.setup(async () => {
    // 先登录（code 即 openid，登录即建号）→ 用返回的 user_id 建店/成员
    const ownerLogin = await login(`audit_owner_${process.pid}_${Date.now()}`, '审计老板')
    const staffLogin = await login(`audit_staff_${process.pid}_${Date.now()}`, '审计店员')
    ownerToken = ownerLogin.data.token
    staffToken = staffLogin.data.token
    ownerId = ownerLogin.data.user_id
    ownerUserId = ownerId
    staffId = staffLogin.data.user_id

    const team = await Teams.create({
      name: `审计测试店_${Date.now()}`, status: 'active',
    } as any)
    teamId = team.id

    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active' })
    // 【取值域】`ownerId` 之后一律按 **members.id** 用（人员列/审批人列取值域）；
    //   建店与 seedMember 仍需 users.id，故另存一份——原写法覆写后又在别处按 users.id 用，
    //   全量跑里两侧序列一拉开就 `users 表无 id=N`。
    ownerId = await memberIdOf(ownerUserId, teamId)
    await seedMember({ teamId: teamId, userId: staffId, role: 'staff', status: 'active' })

  })




  // ── 4~6. 任务口径（同组共用店铺与月份，故一律按「唯一任务名」定位，不依赖总量）──

  /** 在独立店铺上跑任务聚合——隔离同组其他用例的数据，断言可精确到个位数 */
  async function tasksOnFreshTeam(builder: (sid: number) => Promise<void>) {
    const s = await TeamFactory.merge({ name: `审计任务店_${Date.now()}`, status: 'active' } as any).create()
    await builder(s.id)
    return await monthlyReport([s.id], MONTH, ['tasks'])
  }

  test('任务：归属月 = due_at 所在月；due_at 为空单列 no_due_at 桶', async () => {
    const r = await tasksOnFreshTeam(async (sid) => {
      await TaskInstances.create({
        team_id: sid, name: '月内任务', status: 'verified', mode: 2,
        assignee_ids: JSON.stringify([staffId]), due_at: '2026-08-20 18:00:00',
        completed_at: '2026-08-20 17:00:00', completion_nature: 'normal',
        priority: 'P2', origin: 'manual', reject_count: 0, early_completed: false,
      } as any)
      await TaskInstances.create({
        team_id: sid, name: '跨月任务', status: 'verified', mode: 2,
        assignee_ids: JSON.stringify([staffId]), due_at: '2026-07-31 18:00:00',
        completed_at: '2026-08-01 09:00:00', completion_nature: 'overdue',
        priority: 'P2', origin: 'manual', reject_count: 0, early_completed: false,
      } as any)
      await TaskInstances.create({
        team_id: sid, name: '无截止任务', status: 'pending', mode: 2,
        assignee_ids: JSON.stringify([staffId]), due_at: null,
        priority: 'P3', origin: 'manual', reject_count: 0, early_completed: false,
      } as any).then((t) =>
        // no_due_at 桶按 created_at 归属月：create 后显式回写时间戳锚定审计月
        // （Lucid 引擎差异下 create 入参的 created_at 不保证落库，UPDATE 是唯一可靠路径）
        TaskInstances.query().where('id', t.id).update({ created_at: '2026-08-11 09:00:00', updated_at: '2026-08-11 09:00:00' })
      )
    })

    // 月内任务进当月；跨月任务 due_at 在 7 月 → 不计入 8 月
    assert.equal(r.tasks!.team.total, 1)
    assert.equal(r.tasks!.team.completed, 1)
    // 无截止时间桶按 created_at 归属月统计，单列不进完成率
    assert.equal(r.tasks!.team.no_due_at, 1)
  })

  test('任务：会签（mode=1）需 completed_by 覆盖全员才计完成', async () => {
    const u2 = await Users.create({ openid: `audit_u2_${Date.now()}`, nickname: '会签乙', display_name: '会签乙' })
    const r = await tasksOnFreshTeam(async (sid) => {
      // 会签未完成：仅 1 人签署
      await TaskInstances.create({
        team_id: sid, name: '会签未完成', status: 'pending', mode: 1,
        assignee_ids: JSON.stringify([staffId, u2.id]), completed_by: JSON.stringify([staffId]),
        due_at: '2026-08-21 18:00:00', priority: 'P1', origin: 'manual',
        reject_count: 0, early_completed: false,
      } as any)
      // 会签完成：2 人全签
      await TaskInstances.create({
        team_id: sid, name: '会签已完成', status: 'verified', mode: 1,
        assignee_ids: JSON.stringify([staffId, u2.id]), completed_by: JSON.stringify([staffId, u2.id]),
        due_at: '2026-08-22 18:00:00', completed_at: '2026-08-22 17:00:00',
        completion_nature: 'normal', priority: 'P1', origin: 'manual',
        reject_count: 0, early_completed: false,
      } as any)
    })

    const countersign = r.tasks!.team.by_mode.find((m) => m.mode === 1)!
    assert.equal(countersign.total, 2)
    assert.equal(countersign.completed, 1, '仅 1 人签署的会签任务不计完成')
    assert.equal(countersign.completion_rate, 50)
  })

  test('任务：assignee_ids 多责任人 → 每人各计一次分配；超时率分母 = 完成数', async () => {
    const u3 = await Users.create({ openid: `audit_u3_${Date.now()}`, nickname: '协作丙', display_name: '协作丙' })
    const u4 = await Users.create({ openid: `audit_u4_${Date.now()}`, nickname: '协作丁', display_name: '协作丁' })
    const r = await tasksOnFreshTeam(async (sid) => {
      await TaskInstances.create({
        team_id: sid, name: '双人超时任务', status: 'verified', mode: 2,
        assignee_ids: JSON.stringify([u3.id, u4.id]), due_at: '2026-08-25 18:00:00',
        completed_at: '2026-08-25 19:00:00', completion_nature: 'overdue',
        priority: 'P1', origin: 'manual', reject_count: 2, early_completed: false,
      } as any)
    })

    const a = r.tasks!.by_user.find((u) => u.user_id === u3.id)!
    const b = r.tasks!.by_user.find((u) => u.user_id === u4.id)!
    assert.equal(a.assigned, 1)
    assert.equal(b.assigned, 1)
    assert.equal(a.completed, 1)
    assert.equal(a.overdue_completed, 1)
    // 超时率分母 = 完成数（1）而非分配数
    assert.equal(a.overdue_rate, 100)
    assert.equal(a.rejected_times, 2)
    // 平均超时时长 = (19:00 - 18:00) = 1 小时
    assert.equal(r.tasks!.team.avg_overdue_hours, 1)
  })

  // ── 7. HTTP 层：权限与校验 ──
  //  收尾 Q2 丙＋audit 挂点甲：`report.view` 权限点摘除，本 action 改
  // auth:['user'] ＋ handler 内 assertAnyTeamOwner。断言从「无 report.view → 403」
  // 演进为「非老板（staff 成员）→ 403」，语义收紧（原口径任一可见店持 report.view 即通）。
  test('audit.monthly：staff 非老板 → 403（owner 护栏）', async () => {
    const r = await api('audit.monthly', { team_id: teamId, month: MONTH }, staffToken)
    assert.equal(r.code, 403)
  })

  test('audit.monthly：month 格式错 → 400', async () => {
    const r = await api('audit.monthly', { team_id: teamId, month: '2026-8' }, ownerToken)
    assert.equal(r.code, 400)
  })


  test('audit.monthly：all=true → 可见店聚合 + team_scope=all（2026-09-14）', async () => {
    // 追加第二家可见店（owner 为 active 成员）→ 可见店集合 ≥ 2 才能触发 all 聚合
    const teamB = await Teams.create({
      name: `审计全店店B_${Date.now()}`, status: 'active',
    } as any)
    await seedMember({ teamId: teamB.id, userId: ownerUserId, role: 'owner', status: 'active' })

    const r = await api('audit.monthly', { all: true, month: MONTH }, ownerToken)
    assert.equal(r.code, 0, `all=true 应成功: ${r.msg}`)
    assert.equal(r.data.team_scope, 'all')
    assert.equal(r.data.team_id, 0, '多店聚合时 team_id=0')
    assert.equal(r.data.month, MONTH)
    assert.ok(r.data.operations, 'operations 段恒返回')
    assert.ok(r.data.tasks, 'tasks 段恒返回')
    assert.ok(!('attendance' in r.data), 'attendance 分块已退役，不得回潮')
    // 聚合口径＝**成员行**（`AuditMonthlyService.operationsSection`：`whereIn('team_id', teamIds)`
    //   后按 `members.id` 去重）。SaaS 身份腿后一个微信在 N 家店就有 N 行席位，
    //   故 A 店 2 行（老板＋店员）＋ B 店 1 行（同一老板的另一席位）＝3。
    //   〔旧期望 2〕那是「一人一行」旧模型的数字；按人去重复会与实现口径不符（实现数的是席位）。
    assert.equal(r.data.operations.member_count, 3, '聚合结果须覆盖可见店的全部 active 席位行')

    // 单店口径回归：显式 team_id → team_scope=single
    const single = await api('audit.monthly', { team_id: teamId, month: MONTH }, ownerToken)
    assert.equal(single.code, 0)
    assert.equal(single.data.team_scope, 'single')
    assert.equal(single.data.team_id, teamId)
    assert.ok(single.data.tasks && single.data.operations, '单店口径两分块恒返回')
    assert.equal(typeof single.data.generated_at, 'string')
    assert.ok(Array.isArray(single.data.warnings))
  })

  test('audit.monthly：all=true 与缺 team_id 且缺 all → 400', async () => {
    const r = await api('audit.monthly', { month: MONTH }, ownerToken)
    assert.equal(r.code, 400)
  })
})
