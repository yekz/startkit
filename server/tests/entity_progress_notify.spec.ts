// tests/entity_progress_notify.spec.ts — 评论 / 进度事实 → 「角色人 − 操作人」通知扇出（换靶档）
//
//   余下四组钉的**保留行为**不删档、断言力度不减，换靶收在本文件：
//     · 评论事实扇出 + 排除 actor（原 GROUP 2 第三例）
//     · 进度事实扇出 + 状态中文走 canon 同源（原 GROUP 3 第一例，去掉「操作人自动进关注列表」腿）
//     · 事务回滚纪律：emit 在 commit 之后，事务中途炸 ⇒ 零通知 + 状态回滚（原 GROUP 3 第二例）
//     · 收件人解析器：主单不存在 / 已软删 → null；存在 → 角色人（原 GROUP 4 前两例）
//
// 收件人口径：角色人（被动义务关系，无条件收）− 操作人本人。
//   services/lib/NotifyRecipients.ts 头注与 listeners/FollowNotifyListener.ts 头注。
//
// 反空转设计（5.5③）：T1/T2 用「收件集合的缺席者」构造边界——若某天收件人算法走旁路
//   （如把关注人之外的人也纳入、或漏掉 actor 排除），断言的条数与收件人身份必红。
// 基座说明：HTTP 走 bootstrap 独立 server（emit 在请求链内 await，响应返回时通知已落库，
//   approval_pending_notify.spec.ts 同口径）；回滚注入用 MySQL 触发器 SIGNAL——server 是独立进程，
//   进程内 monkeypatch 对请求链无效。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import mysql from 'mysql2/promise'
import { getTestDbConfig } from './helpers'
import { BASE_URL } from './bootstrap.js'
import { TeamFactory } from '../database/factories/team_factory.js'

const MYSQL_CFG = getTestDbConfig()

async function run(sql: string): Promise<void> {
  const conn = await mysql.createConnection(MYSQL_CFG)
  try { await conn.query(sql) } finally { await conn.end() }
}

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const Notifications = (await import('../app/models/Notifications.js')).default
const NotificationPointConfigs = (await import('../app/models/NotificationPointConfigs.js')).default
const Comments = (await import('../app/models/Comments.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const ApprovalTasks = (await import('../app/models/ApprovalTasks.js')).default
const SerialCounters = (await import('../app/models/SerialCounters.js')).default
const ErrorLog = (await import('../app/models/ErrorLog.js')).default
const { resetPointConfigCache } = await import('../app/services/notification.js')
const { resolveEntityAnchor, resolveNotifyRecipients } = await import('../app/services/lib/NotifyRecipients.js')
const { DESC } = await import('../app/canon-enums.generated.js')
import { seedMember } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()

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

async function api(token: string, action: string, data: Record<string, any> = {}): Promise<any> {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  return res.json()
}

/**
 * 建店 + 若干席位行。返回 `ownerSeatId`（老板的 **members.id**）。
 *
 * 业务人员列的取值域一律是 members.id：`task_instances.assignee_ids`、
 * `notifications.user_id` / `actor_user_id`、`resolveNotifyRecipients` 的 actor
 * 全部落这一域；`users.id` 只用于建店列与 seedMember 换算。
 */
async function createTeam(
  ownerUserId: number,
  extra: Array<{ userId: number; role: string }> = [],
): Promise<{ teamId: number; ownerSeatId: number; seatIds: number[] }> {
  const team = await TeamFactory.merge({
    name: `通知扇出测试店-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
    address: '测试路1号', status: 'active',
    sort_order: 0, created_by: ownerUserId, version: 1,
    created_at: nowISO(), updated_at: nowISO(),
  }).create()
  const rows = [
    { userId: ownerUserId, role: 'owner', status: 'active', joinedAt: nowISO() },
    ...extra.map((e) => ({ userId: e.userId, role: e.role, status: 'active', joinedAt: nowISO() })),
  ]
  // 展示名长在成员行上（生产侧建席位时从锚身份行复制昵称/头像），故造数也要带上，
  // 否则通知正文里的操作人名会回落成占位文案「同事」。
  const Users = (await import('../app/models/Users.js')).default
  const seatIds: number[] = []
  for (const r of rows) {
    const u = await Users.find(r.userId)
    const seat = await seedMember({
      teamId: team.id, userId: r.userId, role: r.role, status: r.status, joinedAt: r.joinedAt,
      nickname: u?.nickname ?? null, displayName: u?.display_name ?? null, avatarUrl: u?.avatar_url ?? null,
    })
    seatIds.push(Number(seat.id))
  }
  return { teamId: team.id, ownerSeatId: seatIds[0] ?? 0, seatIds }
}

/** 本店某通知点的全部站内行（按正文片段筛，避免同店多用例互扰） */
async function notifRows(teamId: number, notifyType: string, like?: string) {
  let qq = Notifications.query().where('team_id', teamId).where('notify_type', notifyType)
  if (like) qq = qq.where('content', 'like', `%${like}%`)
  return qq.orderBy('id', 'asc')
}

/** 域内公共清理（FK 顺序；entity_follows 已随关注域删除，无该表清理腿） */
async function purgeTeam(teamId: number) {
  if (!teamId) return
  await Notifications.query().where('team_id', teamId).delete()
  await Comments.query().where('team_id', teamId).delete()
  await TaskInstances.query().where('team_id', teamId).delete()
  await ApprovalTasks.query().where('team_id', teamId).delete()
  await SerialCounters.query().where('team_id', teamId).delete()
  // 5xx 注入组经 ApiController 兜底 catch 落 error_log 行（带 team_id），
  // error_log_team_id_foreign 会挡住 teams 硬删，按 FK 顺序先清
  await ErrorLog.query().where('team_id', teamId).delete()
  await Members.query().where('team_id', teamId).delete()
// 留痕是 fire-and-forget 落库（不 await），4 片合跑高负载下 INSERT 可能晚于上面那次
  // 清理 ⇒ 删店被 error_log_team_id_foreign 挡（Japa「全过却 rc=1」竞态）。删店前再清一次。
  await ErrorLog.query().where('team_id', teamId).delete()
  await Teams.query().where('id', teamId).delete()
}

test.group('评论 / 进度事实 → 角色人通知扇出（follow 域删除后收窄口径）', (group) => {
  let ownerToken = ''
  let staffToken = ''
  /** users.id：仅用于建店与造席位 */
  let ownerUserId = 0
  let staffUserId = 0
  /** members.id：业务人员列（assignee_ids／notifications.user_id／actor_user_id）的取值域 */
  let ownerId = 0
  let staffId = 0
  let teamId = 0

  group.setup(async () => {
    const owner = await login(`epn-owner-${process.pid}-${Date.now()}`, '扇出老板')
    const staff = await login(`epn-staff-${process.pid}-${Date.now()}`, '扇出店员')
    ownerToken = owner.token; ownerUserId = owner.userId
    staffToken = staff.token; staffUserId = staff.userId
    const seeded = await createTeam(ownerUserId, [{ userId: staffUserId, role: 'staff' }])
    teamId = seeded.teamId
    ownerId = seeded.ownerSeatId
    staffId = seeded.seatIds[1] ?? 0

    // 外发关：两枚通知点置 enabled=1 / external=0（与 157 迁移的预置同口径）
    for (const pt of ['comment_added', 'entity_progress']) {
      await api(ownerToken, 'notify_point.save', { notify_type: pt, enabled: true, external: false })
    }
  })

  group.teardown(async () => {
    await run('DROP TRIGGER IF EXISTS trg_epn_verify_inject')
    await NotificationPointConfigs.query().whereIn('notify_type', ['comment_added', 'entity_progress']).delete()
    resetPointConfigCache()
    await purgeTeam(teamId)
  })

  test('T1 评论扇出只发角色人且排除操作人：店员评论老板建的任务 → 老板收 1 条、店员 0 条', async () => {
    //   站点＝**任务评论**（`comment_added` 扇出、`resolveNotifyRecipients` 同一条腿）：
    //   任务创建人＝角色人、评论人＝操作人。判据——角色人 − actor，且**不并关注人**
    //   （关注人腿已随 entity_follows 删除，本条即该收窄的回归钉）。
    // ⚠️ 任务名做成常量并在断言里用**模板**回拼（`新评论 · ${taskName}`）：标题是
    //   `新评论 · ${r.subject}` 的渲染产物，subject 由主表行决定。写成硬编码整串会把「运行期数据」
    //   当常量断（中文文案分拣表的 F6 类就是这么来的：模板夹变量 ⇒ 不可单源）。扫描器按**形态**
    //   认模板（有 `${` 即夹变量），故这里必须保持模板形态，不能写死成普通字符串。
    const taskName = '扇出测试评论任务'
    const created = await api(ownerToken, 'task.create', {
      team_id: teamId, name: taskName, due_at: '2027-01-01 09:00:00', assignee_ids: [staffId],
    })
    assert.equal(created.code, 0, `建任务应成功: ${JSON.stringify(created)}`)
    const taskId = created.data.instance_id ?? created.data.instance?.id

    const add = await api(staffToken, 'task.comment.add', {
      team_id: teamId, instance_id: taskId, content: '扇出测试评论一',
    })
    assert.equal(add.code, 0, `评论应成功: ${JSON.stringify(add)}`)

    const rows = await notifRows(teamId, 'comment_added', '扇出测试评论一')
    // 角色人＝创建人（老板）＋负责人（店员）；减去 actor（店员）⇒ 只剩老板 1 条
    assert.equal(rows.length, 1, `角色人 − actor 应恰 1 条: ${rows.length}`)
    assert.equal(Number(rows[0]!.user_id), ownerId, '收件人须是角色人')
    assert.equal(rows[0]!.title, `新评论 · ${taskName}`, `标题须带单据摘要: ${rows[0]!.title}`)
    assert.ok(rows[0]!.content.includes('扇出店员'), `正文须带操作人名: ${rows[0]!.content}`)
    assert.equal(Number(rows[0]!.actor_user_id), staffId, '来源人须落库供头像')
    // 操作人自己不得收自己的通知（「我评论的单我自己收一条」＝抄送侧同型去重）
    assert.equal(rows.filter((r) => Number(r.user_id) === staffId).length, 0,
      '排除 actor 不可省：操作人自己不得收通知')

    // 微信模板 phrase1 槽＝单据状态中文（评论不改变状态，发的是主单当前态）
    const payload = JSON.parse(String(rows[0]!.data_json ?? '{}'))
    const inst = await TaskInstances.find(taskId)
    assert.equal(payload.status_phrase.value, DESC.task_instance_status![inst!.status],
      '评论事件的载荷须带 status_phrase（canon 枚举中文同源）')
    assert.equal(rows[0]!.channels, JSON.stringify([]), 'external=false ⇒ 不外发（channels 空数组）')
  })

  test('T2 进度扇出：老板人工核验 → 负责人（非操作人）收 1 条且状态翻成 canon 中文', async () => {
    const created = await api(ownerToken, 'task.create', {
      team_id: teamId, name: '扇出测试任务', due_at: '2027-01-01 09:00:00', assignee_ids: [staffId],
    })
    assert.equal(created.code, 0, `建任务应成功: ${JSON.stringify(created)}`)
    const taskId = created.data.instance_id ?? created.data.instance?.id

    const v = await api(ownerToken, 'task.manualVerify', {
      team_id: teamId, instance_id: taskId, passed: true, note: '现场已确认',
    })
    assert.equal(v.code, 0, `人工核验应成功: ${JSON.stringify(v)}`)

    const rows = await notifRows(teamId, 'entity_progress', '核验结果')
    assert.equal(rows.length, 1, `角色人 − 操作人（负责人＝店员）应收到 1 条: ${rows.length}`)
    assert.equal(Number(rows[0]!.user_id), staffId, '收件人应为角色人且非操作人')
    assert.ok(rows[0]!.content.includes('扇出老板'), `正文须带操作人名: ${rows[0]!.content}`)
    // 状态中文走 canon 同源（禁手抄「已核验」），与 phrase1 槽取的是同一张表
    assert.ok(rows[0]!.content.includes(`核验结果：${DESC.task_instance_status!.verified}`),
      `正文须翻成枚举中文名: ${rows[0]!.content}`)
    assert.equal(rows[0]!.title, '进度更新 · 扇出测试任务')
  })

  test('T3 事务回滚纪律（§5.2）：核验事务中途炸 → notifications 零新行且单据状态未变', async () => {
    const freshId = await api(ownerToken, 'task.create', {
      team_id: teamId, name: '回滚任务', due_at: '2027-01-01 09:00:00', assignee_ids: [staffId],
    }).then((r) => r.data.instance_id ?? r.data.instance?.id)
    const statusBefore = (await TaskInstances.find(freshId))!.status
    const before = (await notifRows(teamId, 'entity_progress')).length

    // 注入：主表 UPDATE 前置 SIGNAL ⇒ 事务在第一笔写就炸。
    // 判据强度说明：emit 设计在 commit 之后（FollowEvents 头注 ①），故任一处事务内失败都不该有通知；
    // 任何人把 emit 挪进事务、或改成「先发后写」，本条的「零新行」立即失效。
    await run(`CREATE TRIGGER trg_epn_verify_inject BEFORE UPDATE ON task_instances
               FOR EACH ROW
               BEGIN
                 SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'inject';
               END`)
    let resp: any = null
    try {
      resp = await api(ownerToken, 'task.manualVerify', {
        team_id: teamId, instance_id: freshId, passed: true, note: '注入故障',
      })
    } finally {
      await run('DROP TRIGGER IF EXISTS trg_epn_verify_inject')
    }
    assert.notEqual(resp?.code, 0, `注入故障后核验应失败: ${JSON.stringify(resp)}`)

    assert.equal((await notifRows(teamId, 'entity_progress')).length, before,
      '事务回滚后不得留下进度通知（emit 一旦挪进事务，本条即红）')
    const after = await TaskInstances.find(freshId)
    assert.equal(after!.status, statusBefore, '单据状态须随事务一并回滚')
  })

  test('T4 收件人解析器：主单已软删 / 不存在 → null（整条不发，不抛）；存在 → 角色人不含操作人', async () => {
    const created = await api(ownerToken, 'task.create', {
      team_id: teamId, name: '解析器测试任务', due_at: '2027-01-01 09:00:00', assignee_ids: [staffId],
    })
    const taskId = created.data.instance_id ?? created.data.instance?.id

    const r = await resolveNotifyRecipients('task', taskId, staffId)
    assert.ok(r, '存在的单应解析出锚点')
    assert.equal(Number(r!.teamId), teamId, '锚点须带归属店')
    assert.ok(r!.subject.includes('解析器测试任务'), `锚点须带单据摘要: ${r!.subject}`)
    // 角色人＝创建人（老板）＋负责人（店员）；排除 actor（店员）后只剩老板
    assert.deepEqual(r!.userIds.map(Number), [ownerId],
      `收件集＝角色人 − 操作人，不含关注人（关注腿已随域删除）: ${JSON.stringify(r!.userIds)}`)

    const gone = await resolveNotifyRecipients('task', 99999999, staffId)
    assert.equal(gone, null, '不存在的单 → null（调用方整条不发，禁抛）')

    // 软删：锚点解析须连同不可见（canViewInstance 之外的第二道「已软删不发」闸）
    const row = (await TaskInstances.find(taskId))!
    row.deleted_at = nowISO()
    await row.save()
    const soft = await resolveNotifyRecipients('task', taskId, staffId)
    assert.equal(soft, null, '已软删的单 → null（resolveEntityAnchor 内 task 分支显式判 deleted_at）')
    const anchor = await resolveEntityAnchor('task', taskId)
    assert.equal(anchor, null, '锚点解析器对已软删单同样返回 null')
  })
})
