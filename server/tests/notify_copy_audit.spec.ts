// tests/notify_copy_audit.spec.ts — 通知文案信息密度审计（方案一）验收
// 方案 docs/方案/-通知文案信息密度审计.md（P1 五项全量同批修）
//
// 覆盖：
//   ① approval_remind expense 版补「申请人 + 金额」（点名）
//   ③ approval_pending expense 补金额 / swap 补双方（与 ①② 共用 ctx 加载器）
//   ④ swap_result 补「和谁换 / 换成什么班」（员工下一步行动信息）
//   ⑤ task_escalate 群发版补责任人姓名 + 事件版补 deadline；schedule_remind 补上下班时刻 + 去「班」量词重复
//   ⑥⑦ 残余（批次）：leave_result / expense_result content 尾补「· 单号 #id」
// 方法：approval_pending_notify.spec.ts 同款基座（login/createTeam + Lucid 造数 + 直调 service/task）
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import { east8Today } from '@app/common'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'
import { TeamFactory } from '../database/factories/team_factory.js'
// 可控时钟统一入口（设施本体＝tests/time-freeze.js，判据＝tests/test_time_family.py §OD-12A）
import { freezeTime, restoreFrozenTime } from './helpers.js'

const Notifications = (await import('../app/models/Notifications.js')).default
const ApprovalTasks = (await import('../app/models/ApprovalTasks.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
import { seedMember, memberIdOf } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()
/** 本地时区 'YYYY-MM-DD HH:mm:ss'（cron 比较用 due_at 与 DB 格式一致） */
const localStamp = (d: Date) => {
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
}

async function login(code: string, nickname: string): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname }),
  })
  const body: any = await res.json()
  assert.equal(body.code, 0, `login 应成功: ${JSON.stringify(body)}`)
  return { token: body.data.token, userId: body.data.user_id }
}

/** 建店 + owner 成员（可追加其他角色成员） */
async function createTeam(ownerId: number, extra: Array<{ userId: number; role: string }> = []) {
  const team = await TeamFactory.merge({
    name: `通知文案审计店-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    address: '测试路1号',
    status: 'active',
    sort_order: 0,
    created_by: ownerId,
    version: 1,
    created_at: nowISO(),
    updated_at: nowISO(),
  }).create()
  const rows = [
    { team_id: team.id, user_id: ownerId, role: 'owner', status: 'active', joined_at: nowISO() },
    ...extra.map((e) => ({ team_id: team.id, user_id: e.userId, role: e.role, status: 'active', joined_at: nowISO() })),
  ]
  for (const r of rows) {
    await seedMember({
      teamId: r.team_id, userId: r.user_id, role: r.role, status: r.status, joinedAt: r.joined_at,
    })
  }
  return team.id
}

test.group('通知文案信息密度审计 · 方案一（P1 五项 + P3 残余）', (group) => {
  let ownerId: number
  /** 席位主键（members.id）——任务单人员列取值域；ownerId/staffId 是 users.id，禁混用 */
  let ownerSeat = 0
  let staffSeat = 0
  let staffId: number
  let teamId: number
  const NOTIFY_TYPES = ['approval_remind', 'approval_pending', 'swap_result', 'task_escalate', 'schedule_remind']

  // 时钟钉在「真实今天的 10:30」（FROZEN_AT 范式取自 task_remind.spec.ts）：
  //   ⑤ 的种子日走 `localStamp(new Date())`，任务侧「今日」走 `today()`／`east8Today()`
  //   （schedule_remind.task.ts:44、task_escalate.task.ts:58 全在 JS 侧）——本地 23:5x 跑批时
  //   种子日与任务日会分家，日窗判定必红。
  const FROZEN_AT = `${east8Today()}T10:30:00+08:00`
  group.each.setup(() => { freezeTime(FROZEN_AT) })
  group.each.teardown(() => { restoreFrozenTime() })

  group.setup(async () => {
    const owner = await login(`nca-owner-${process.pid}-${Date.now()}`, '审计老板')
    const staff = await login(`nca-staff-${process.pid}-${Date.now()}`, '审计店员')
    ownerId = owner.userId
    staffId = staff.userId
    teamId = await createTeam(ownerId, [{ userId: staffId, role: 'staff' }])
    // 【取值域】`task_instances.assignee_id` / `task_templates.created_by` 落 **members.id**。
    //   沿用 users.id 时，升级文案的「责任人姓名」会按**别人的席位号**查出别人的名字
    //   （本轮实测输出「责任人 测试离职员」——一个根本没参与本用例的人），文案断言随之恒红。
    ownerSeat = await memberIdOf(ownerId, teamId)
    staffSeat = await memberIdOf(staffId, teamId)
    // 展示名长在**成员行**上（生产侧建席位时从锚身份行复制 nickname/display_name）；
    //   `seedMember` 不给就留 null，升级文案的姓名腿只能回落到「用户#<id>」。
    const Members = (await import('../app/models/Members.js')).default
    await Members.query().where('id', staffSeat).update({ nickname: '审计店员', display_name: '审计店员' })
  })

  group.teardown(async () => {
    await Notifications.query().where('team_id', teamId).delete()
    await ApprovalTasks.query().where('team_id', teamId).delete()
    await TaskInstances.query().where('team_id', teamId).delete()
    await TaskTemplates.query().where('team_id', teamId).delete()
    const Teams = (await import('../app/models/Teams.js')).default
    const Members = (await import('../app/models/Members.js')).default
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
  })

  async function clearNotifs() {
    await Notifications.query().whereIn('notify_type', NOTIFY_TYPES).where('team_id', teamId).delete()
  }






  test('⑤b task_escalate 群发版补「责任人姓名」+ deadline（boss 知道该催谁）', async () => {
    await clearNotifs()
    // （方案 docs/方案/archive/-任务关闭态与升级停用方案.md §3.1，归档件仅溯源）：
    // cron 升级受 task.escalate_enabled 控制，默认 false = 只扣分不升级（D3）。
    // 本用例保护「开关开启时升级通知文案」的既有能力，故显式开启；关闭态（不产通知行）
    // 由 task_close.spec.ts ⑪ 覆盖。try/finally 保证断言失败也不残留全局配置。
    const { configSet, configDelete, clearConfigCache } = await import('../app/services/ConfigService.js')
    await configSet('task.escalate_enabled', 'true', ownerId)
    clearConfigCache()
    try {
      // 超时任务：due_at = 5h 前（deadline_hours=4 → isOverdue）
      const dueAt = localStamp(new Date(Date.now() - 5 * 3600 * 1000))
      const tpl = await TaskTemplates.create({
        team_id: teamId, name: '盘点货架', deadline_hours: 4, enabled: true,
        created_by: ownerSeat, created_at: nowISO(), updated_at: nowISO(),
      } as any)
      await TaskInstances.create({
        team_id: teamId, template_id: tpl.id, name: '盘点货架',
        assignee_id: staffSeat, assignee_ids: JSON.stringify([staffSeat]),
        due_at: dueAt, status: 'pending', notified: false, parent_id: null,
        origin: 'manual', escalated_at: null, created_at: nowISO(), updated_at: nowISO(),
      } as any)

      const TaskEscalateTask = (await import('../app/tasks/task_escalate.task.js')).default
      await new TaskEscalateTask().run()

      const rows = await Notifications.query().where('notify_type', 'task_escalate').where('team_id', teamId)
      assert.ok(rows.length >= 1, 'boss（owner）应收到升级通知')
      const ntf = rows[0]
      assert.ok(ntf!.content.includes('审计店员'), `content 应含责任人姓名: ${ntf!.content}`)
      assert.ok(ntf!.content.includes('盘点货架'), `content 应含任务名: ${ntf!.content}`)
      const data = JSON.parse(ntf!.data_json || '{}')
// 外发 time 槽位须为「YYYY-MM-DD HH:mm」整串（微信 time.DATA 硬约束），
      // 站内 content 仍是短形态 MM-DD HH:mm（钉在下面 content 断言）
      assert.ok(data.time3?.value && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(data.time3.value), `data_json.time3 应为完整截止时刻（YYYY-MM-DD HH:mm），实际: ${data.time3?.value}`)
    } finally {
      await configDelete('task.escalate_enabled', ownerId).catch(() => undefined)
      clearConfigCache()
    }
  })

  test('⑤c task_escalate 事件版（直发责任人）补 deadline 时刻', async () => {
    await clearNotifs()
    const dueAt = localStamp(new Date(Date.now() + 3600 * 1000))
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: '清洁冷柜', deadline_hours: 4, enabled: true,
      created_by: ownerSeat, created_at: nowISO(), updated_at: nowISO(),
    } as any)
    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tpl.id, name: '清洁冷柜',
      assignee_id: staffSeat, assignee_ids: JSON.stringify([staffSeat]),
      due_at: dueAt, status: 'pending', notified: false, parent_id: null,
      origin: 'manual', escalated_at: null, created_at: nowISO(), updated_at: nowISO(),
    } as any)

    const { registerNotifyListener } = await import('../app/listeners/NotifyListener.js')
    registerNotifyListener()
    const emitter = (await import('@adonisjs/core/services/emitter')).default
    await emitter.emit('task:escalated', {
      instanceId: inst.id, teamId, taskName: '清洁冷柜', assigneeId: staffSeat, reason: '超时未完成',
    })

    const rows = await Notifications.query().where('notify_type', 'task_escalate').where('team_id', teamId)
    assert.ok(rows.length >= 1, '责任人应收到升级通知')
    const ntf = rows[rows.length - 1]
    assert.ok(ntf!.content.includes('清洁冷柜'), `content 应含任务名: ${ntf!.content}`)
    const expectDeadline = dueAt.slice(5, 16)
    assert.ok(ntf!.content.includes(expectDeadline), `content 应含截止时刻 ${expectDeadline}: ${ntf!.content}`)
    const data = JSON.parse(ntf!.data_json || '{}')
    // （待办提醒模板接入）：content 保留短形态（站内可读性优先），
    // data.time3 改为「YYYY-MM-DD HH:mm」整串供微信 time.DATA 使用；
    // data.date3 = **提醒当日**（与定时扫描产生方 task_escalate.task.ts 同口径，禁投截止日期）
    assert.equal(data.time3?.value, dueAt.slice(0, 16), 'data_json.time3=完整截止时刻（微信 time 槽位口径）')
    assert.equal(data.date3?.value, localStamp(new Date()).slice(0, 10), `data_json.date3=提醒当日: ${data.date3?.value}`)
  })




})
