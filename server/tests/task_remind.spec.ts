// server/tests/task_remind.spec.ts — P0 回归：task_remind 定时任务主路径
// 缺陷本尊（定案）：cron 在推送成功后把 now() 时间戳写进 bool 列 notified
//   （it.merge({ notified: notifiedAt as unknown as boolean })）→ ER_WARN_DATA_OUT_OF_RANGE
//   (errno 1264) → 未捕获异常打断 Node 进程 → PM2 反复拉起，线上 /api 每 30min 不可用。
// 修复（已上线 20260913-214018）：写入侧改布尔 it.merge({ notified: true })，
//   发送时刻由 cronAudit 以 after={ notified: true, at: notifiedAt } 留痕（零信息损失）。
//
//   1. 主路径：近 30min 到期 + pending + 未通知 + 有收件人 → 置 notified=true、
//      通知中心落库（notify_type=task_remind）、cronAudit 留痕含 at 时间戳
//   2. 幂等：notified=true 后重跑不再新建通知（不重复提醒）
//      保留重试机会（防静默漏推）
//   5. 通道配置：channels=[] 时仍落站内通知（「能发全发」语义）
//      「到期前 30 分钟」整体落在打不了卡的区间（R-SCHD-19）；已到时刻照常提醒
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { east8Today } from '@app/common'
import { ensureStubUsers } from './factory_helper.js'
// 可控时钟（建设施，批 G1b 收进统一入口）：本组用例的 due_at 由真实墙钟构造，本地 23:42~24:00 时
// dueInMinutes(N) 跨零点 → 与 task_remind.task.ts:74 的 `due_at.startsWith(today())` 日窗失配
// → 期望 notified=true 的 ①②④⑥⑧ 五条必红（业务行为正确——cron 每 30min 一跑，日窗连续，
// 生产不会漏推；红在用例侧墙钟构造）。设施本体在 tests/time-freeze.js，TS 侧入口只有
// helpers.freezeTime／restoreFrozenTime 一枚（判据见 tests/test_time_family.py §OD-12A）。
import { freezeTime, restoreFrozenTime } from './helpers.js'
// OD-12-C 批 5-I：通知文案首词取自单源（本枚不经错误契约、无 code 面可断，见 fixtures 那枚键的行内注）
import { COPY } from './fixtures/error-copy.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const Notifications = (await import('../app/models/Notifications.js')).default
const AuditLogs = (await import('../app/models/AuditLogs.js')).default
const TaskRemindTask = (await import('../app/tasks/task_remind.task.js')).default

function nowISO() { return new Date().toISOString() }

/**
 * 东八区 now + N 分钟，格式 YYYY-MM-DDTHH:mm:ss+08:00（对齐 util.now() 口径）。
 * 注意：本组用例执行期时钟被冻结（见下方 `group.each.setup`），故此处的 now 恒为 `TODAY 10:30`。
 */
function dueInMinutes(min: number): string {
  const due = new Date(Date.now() + min * 60_000)
  const shifted = new Date(due.getTime() + 8 * 3600_000)
  return shifted.toISOString().replace('Z', '+08:00')
}

/** 最小合法 TaskInstances.create payload（所有 NOT NULL 字段）。 */
function minimalTask({
  teamId, templateId, name, target, assigneeId, dueAt, availableAt = null,
  businessType = 'todo', origin = 'manual',
}: {
  teamId: number; templateId: number; name: string; target: string; assigneeId: number | null; dueAt: string
  availableAt?: string | null; businessType?: string; origin?: string
}) {
  return {
    team_id: teamId, template_id: templateId, name, rule_text: null, threshold: null,
    description: null, assignee_id: assigneeId, assignee_ids: JSON.stringify(assigneeId != null ? [assigneeId] : []),
    available_at: availableAt, due_at: dueAt, status: 'pending', priority: '3',
    reject_count: 0, notified: false, completed_at: null, completed_by: JSON.stringify([]),
    task_list_id: null, parent_id: null, mode: 1, business_type: businessType, business_id: null,
    origin, target, role_id: null, checkpoint_photos: null, client_token: null,
    photo_file_id: null, image_url: null, ai_result: null, verify_history: null,
    escalated_at: null, note: null, creator_id: null,
    allow_early: null, early_completed: false, early_reason: null,
    created_at: nowISO(), updated_at: nowISO(),
  }
}

test.group('P0 回归：task_remind 定时任务主路径', (group) => {
  let teamId = 0
  const ownerId = 92001
  const staffAId = 92002
  const staffBId = 92003
  const TODAY = east8Today()
  // 冻结时刻锚在 TODAY 自身（而非另取真实 now）——保证与 TODAY / Leaves / Schedules 的日期口径同源，
  // 连「采集期跨零点」的残余窗口一并消除。10:30 落在营业时段内，且全部相对偏移（-12~+20min）不跨日界。
  const FROZEN_AT = `${TODAY}T10:30:00+08:00`
  let tplId = 0
  let tplOffId = 0
  // 仅删本组自建的模板；测试库预置（BaselineSeeder）的系统模板禁删（task_instances 有 FK 引用）
  const createdTplIds: number[] = []

  group.setup(async () => {
    // FK 补建后固定用户 ID 须有真实 users 行
    await ensureStubUsers([ownerId, staffAId, staffBId])
    const s = await Teams.create({
      name: `提醒店-${process.pid}`, address: '测试路3号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = s.id

    const join = (uid: number, role: string, status = 'active') =>
      seedMember({ teamId: teamId, userId: uid, role, status, joinedAt: nowISO() })
    await join(ownerId, 'owner')
    await join(staffAId, 'staff')
    await join(staffBId, 'staff')

    // 系统模板锚（task_remind 走 template_id 直查，不挑 code；仅需物理外键存在）。
    // 测试库可能预置（BaselineSeeder），存在即复用。
    const tplFound = await TaskTemplates.query().where('code', 'PUNCH_ON').first()
    const tpl = tplFound || await TaskTemplates.create({
      team_id: null, code: 'PUNCH_ON', name: '上班打卡',
      scope: 'global', enabled: false, is_system: true, mode: 1, target: 'store',
      priority: '3', allow_early: false, created_by: ownerId, created_at: nowISO(), updated_at: nowISO(),
    })
    if (!tplFound) createdTplIds.push(tpl.id)
    tplId = tpl.id
    const tplOffFound = await TaskTemplates.query().where('code', 'PUNCH_OFF').first()
    const tplOff = tplOffFound || await TaskTemplates.create({
      team_id: null, code: 'PUNCH_OFF', name: '下班打卡',
      scope: 'global', enabled: false, is_system: true, mode: 1, target: 'store',
      priority: '3', allow_early: true, created_by: ownerId, created_at: nowISO(), updated_at: nowISO(),
    })
    if (!tplOffFound) createdTplIds.push(tplOff.id)
    tplOffId = tplOff.id
  })

  // 每条用例执行期冻结时钟到营业时段内固定时刻（还原走 each.teardown，Japa 单进程跑全部 spec，
  // 不还原会污染后续 spec）。冻结后 dueInMinutes(N) 恒落在同一天、且距 now ≤30min → 与运行时刻无关。
  group.each.setup(() => { freezeTime(FROZEN_AT) })
  group.each.teardown(() => { restoreFrozenTime() })

  group.teardown(async () => {
    await Notifications.query().where('team_id', teamId).delete()
    await AuditLogs.query().where('team_id', teamId).delete()
    await TaskInstances.query().where('team_id', teamId).delete()
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
    if (createdTplIds.length) await TaskTemplates.query().whereIn('id', createdTplIds).delete()
  })

  test('① 主路径：近 30min 到期有收件人 → notified=true + 通知落库 + cronAudit 留痕', async () => {
    const dueAt = dueInMinutes(15)
    const task = await TaskInstances.create(minimalTask({
      teamId, templateId: tplId, name: '提醒-主路径', target: 'assignee', assigneeId: staffAId, dueAt,
    }))

    await new TaskRemindTask().run()

    const refreshed = await TaskInstances.find(task.id)
    assert.equal(refreshed!.notified, true, '主路径应置 notified=true（bool 语义，非时间戳）')

    const notif = await Notifications.query()
      .where('team_id', teamId).where('notify_type', 'task_remind').first()
    assert.ok(notif, '通知中心应落库一条 task_remind')
    assert.equal(Number(notif!.user_id), staffAId, '收件人应为 staffA')
    assert.match(notif!.content ?? '', COPY.task_remind_pending_word, '通知内容应为待完成提醒')
    assert.match(notif!.page ?? '', new RegExp(`instance_id=${task.id}`), '通知 page 应指向该任务实例')

    // cronAudit 留痕：after 应含 notified:true + at 时间戳（修复的零信息损失点）
    const audit = await AuditLogs.query()
      .where('team_id', teamId).where('action', 'cron.task_remind')
      .where('target_type', 'task_instances').where('target_id', task.id).first()
    assert.ok(audit, 'cronAudit 应留痕')
    const after = JSON.parse(audit!.after || '{}')
    assert.equal(after.notified, true, 'audit after.notified 应为 true')
    assert.ok(after.at, 'audit after.at 应记录发送时刻（时间戳语义不丢）')
    assert.match(String(after.at), /\+08:00$/, `at 应为东八区时间串，实际 ${after.at}`)
  })

  test('② 幂等：notified=true 后重跑不重复发提醒', async () => {
    // remind_log 去重另一半：notified 置位后二次运行不重发
    const dueAt = dueInMinutes(10)
    const task = await TaskInstances.create(minimalTask({
      teamId, templateId: tplId, name: '提醒-幂等', target: 'assignee', assigneeId: staffAId, dueAt,
    }))

    await new TaskRemindTask().run()
    await new TaskRemindTask().run()

    const dupNotifs = await Notifications.query()
      .where('team_id', teamId).where('notify_type', 'task_remind')
      .where('page', 'like', `%instance_id=${task.id}%`).select('id')
    assert.equal(dupNotifs.length, 1, '重跑不应重复建通知（notified=true 已过滤）')
  })

  test('③ 无收件人 → notified 保持 false（保留重试，防静默漏推）', async () => {
    const dueAt = dueInMinutes(20)
    const task = await TaskInstances.create(minimalTask({
      teamId, templateId: tplOffId, name: '提醒-无收件人', target: 'store', assigneeId: null, dueAt,
    }))

    await new TaskRemindTask().run()

    const refreshed = await TaskInstances.find(task.id)
    assert.equal(refreshed!.notified, false, '无收件人不应置 notified（留重试机会）')
    const notif = await Notifications.query()
      .where('team_id', teamId).where('page', 'like', `%instance_id=${task.id}%`).first()
    assert.ok(!notif, '不该落通知')
  })



  test('⑥ 通道配置缺失不阻塞：channels=[] 仍落站内通知（2026-09-12 语义）', async () => {
    const dueAt = dueInMinutes(12)
    const task = await TaskInstances.create(minimalTask({
      teamId, templateId: tplId, name: '提醒-站内', target: 'assignee', assigneeId: staffBId, dueAt,
    }))

    await new TaskRemindTask().run()

    const notif = await Notifications.query()
      .where('team_id', teamId).where('page', 'like', `%instance_id=${task.id}%`).first()
    assert.ok(notif, '应落站内通知')
    const channels = JSON.parse(notif!.channels || '[]')
    assert.ok(Array.isArray(channels), `channels 应为数组，实际 ${notif!.channels}`)

    // （待办提醒模板接入）：微信 time 槽位口径钉死——time3 必须是「日期＋时刻」整串
    //（旧形态只有 HH:mm，通道出口 formatTimeValue 不匹配即原样透传，微信判 time.DATA 非法 → 整条 failed）
    const data = JSON.parse(notif!.data_json || '{}')
    assert.ok(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(String(data.time3?.value ?? '')), `time3 应为 YYYY-MM-DD HH:mm，实际: ${data.time3?.value}`)
    assert.ok(/^\d{4}-\d{2}-\d{2}$/.test(String(data.date3?.value ?? '')), `date3 应为提醒当日，实际: ${data.date3?.value}`)
    assert.equal(String(data.time3?.value).slice(0, 10), String(data.date3?.value), '任务提醒当日到期：time3 的日期部分与 date3 同源')
  })


  test('⑧ 打卡任务已过可完成时刻（提前窗 >0）→ 照常提醒，证明非按类型一刀切', async () => {
    const dueAt = dueInMinutes(18)
    const task = await TaskInstances.create(minimalTask({
      teamId, templateId: tplOffId, name: '下班打卡（可打窗内）', target: 'assignee', assigneeId: staffBId,
      dueAt, availableAt: dueInMinutes(-12), businessType: 'punch', origin: 'punch',
    }))

    await new TaskRemindTask().run()

    const refreshed = await TaskInstances.find(task.id)
    assert.equal(refreshed!.notified, true, '已到可完成时刻应正常提醒')
    const notif = await Notifications.query()
      .where('team_id', teamId).where('page', 'like', `%instance_id=${task.id}%`).first()
    assert.ok(notif, '应落通知（新口径只按时间窗过滤，不按 business_type 排除）')
  })
})
