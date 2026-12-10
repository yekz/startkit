// tests/task_admin_names.spec.ts — 后台任务中心：实例列表/详情派生姓名
//
// 真实故障（老板报障）：admin-web 任务中心列表负责人显示数字 ID。
// 根因：task.list / task.detail 只下发裸 user_id，姓名解析压在前端单店 member.list 上，
// 「全部店铺」跨店视图下成员表为空 → 全部退化为数字。
// 修复：服务端按当页 id 集批查 users，出网补 _creator_name / _assignee_names /
// _completed_by_names / _follower_names；detail 的 comments 补 user_name。
//   该表与派生腿同批删除）⇒ 本档改为**反向钉该键缺席**；其余三枚派生名照旧是正向断言。
// 展示名口径：display_name（后台维护的正式姓名）优先于 nickname（微信昵称）——owner/clerk
// 两列钉成不同值，断言才真正证明优先序（登录链路两列同值，翻转优先序在断言上不可见）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import { q } from './helpers'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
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

test.group('任务列表/详情派生姓名（task_admin_names）', (group) => {
  let ownerToken = ''
  let clerkToken = ''
  let ownerId = 0
  let clerkId = 0
  /** 席位主键（members.id）——人员列取值域；`ownerId`/`clerkId` 是 users.id，两者禁混用 */
  let clerkSeatId = 0
  const OWNER_NICK = `见名测试老板-${process.pid}`
  const CLERK_NICK = `见名测试店员-${process.pid}`
  // 正式姓名与微信昵称不同值：展示名一律取 display_name
  const OWNER_FORMAL = `见名正式老板-${process.pid}`
  const CLERK_FORMAL = `见名正式店员-${process.pid}`
  const TARGET = '派生姓名-巡查单'
  let teamId = 0
  let instanceId = 0

  group.setup(async () => {
    const owner = await login(`nm-owner-${process.pid}-${Date.now()}`, OWNER_NICK)
    const clerk = await login(`nm-clerk-${process.pid}-${Date.now()}`, CLERK_NICK)
    ownerToken = owner.token
    ownerId = owner.userId
    clerkToken = clerk.token
    clerkId = clerk.userId

    // 登录链路会把 display_name 与 nickname 写成同值，此处显式改成不同值
    await q('UPDATE users SET display_name = ? WHERE id = ?', OWNER_FORMAL, ownerId)
    await q('UPDATE users SET display_name = ? WHERE id = ?', CLERK_FORMAL, clerkId)
    const st = await Teams.create({
      name: `派生姓名店-${process.pid}-${Date.now()}`, address: '测试路1号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = st.id
    // 展示名长在**成员行**上：生产侧建席位时从锚身份行复制 nickname/display_name
    //   （见 TeamsController 老板身份行播种），读侧（task 派生姓名 / TeamMemberTransformer）
    //   只读成员行。造数不给就恒回落成数字 ID——这正是本档三条派生名断言的取材面。
    await seedMember({
      teamId: st.id, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO(),
      nickname: OWNER_NICK, displayName: OWNER_FORMAL,
    })
    await seedMember({
      teamId: st.id, userId: clerkId, role: 'staff', status: 'active', joinedAt: nowISO(),
      nickname: CLERK_NICK, displayName: CLERK_FORMAL,
    })
    // 【取值域】`assignee_ids` 落 **members.id**；登录返回的是 users.id，
    //   直接写进去会被「存在非本店成员，无法指派」拦下（单跑靠同号碰巧才绿）。
    //   注意：不覆写 ownerId/clerkId 本体——本组后续仍要按 users.id 造数。
    await memberIdOf(ownerId, st.id)
    clerkSeatId = await memberIdOf(clerkId, st.id)

    const created = await api(ownerToken, 'task.create', {
      team_id: st.id,
      name: TARGET,
      due_at: '2027-01-01 09:00:00',
      // 会签（mode=1）：completed_by 会累积签署人；或签不写 completed_by，无法验证完成人派生名
      mode: 1,
      assignee_ids: [clerkSeatId],
      //   （关注面下线，入参留着只会让下个读者以为关注人还能建单时指定）。
    })
    assert.equal(created.code, 0, `建单应成功: ${JSON.stringify(created)}`)
    instanceId = created.data.instance_id
    // 评论一条（详情 comments.user_name 断言用）
    const c = await api(ownerToken, 'task.comment.add', { team_id: st.id, instance_id: instanceId, content: '收到，我去看看' })
    assert.equal(c.code, 0, `评论应成功: ${JSON.stringify(c)}`)
  })

  group.teardown(async () => {
    await TaskInstances.query().where('team_id', teamId).delete()
  })

  test('task.list 实例行带派生姓名（创建人/负责人），非数字 ID；关注人姓名键已随域下线', async () => {
    const r = await api(ownerToken, 'task.list', { team_id: teamId, page_size: 100 })
    assert.equal(r.code, 0)
    const row = r.data.instances.find((i: any) => i.name === TARGET)
    assert.ok(row, `当页应含目标单: ${JSON.stringify(r.data.instances?.map((x: any) => x.name))}`)
    assert.equal(row._creator_name, OWNER_FORMAL, `创建人应为正式姓名（display_name 优先），实际 ${row._creator_name}`)
    assert.deepEqual(row._assignee_names, [CLERK_FORMAL], '负责人姓名数组取 display_name')
    //   出网不再携带）。这里由「正向断言字段值」改成**反向钉**：键必须缺席——否则下一个删域批
    assert.ok(!('_follower_names' in row), `关注人姓名键须缺席（已完成删域），实际出网键: ${Object.keys(row).join(',')}`)
    assert.ok(/^\D/.test(String(row._creator_name)), '派生名不得为纯数字 ID')
  })

  test('task.detail instance 带派生姓名 + comments 带 user_name', async () => {
    const r = await api(ownerToken, 'task.detail', { team_id: teamId, instance_id: instanceId })
    assert.equal(r.code, 0)
    const inst = r.data.instance
    assert.equal(inst._creator_name, OWNER_FORMAL)
    assert.deepEqual(inst._assignee_names, [CLERK_FORMAL])
    const comments = r.data.comments || []
    assert.ok(comments.length >= 1, '应至少一条评论')
    const mine = comments.find((c: any) => c.content === '收到，我去看看')
    assert.ok(mine, '创建的评论应在列表中')
    assert.equal(mine.user_name, OWNER_FORMAL, `评论人姓名应取 display_name，实际 ${mine.user_name}`)
  })

  test('完成态：completed_by 派生姓名随签署回显', async () => {
    // 店员（负责人）完成 → completed_by=[clerk]，列表派生 _completed_by_names=[店员名]
    const res = await api(clerkToken, 'task.complete', { team_id: teamId, instance_id: instanceId })
    assert.equal(res.code, 0, `完成应成功: ${JSON.stringify(res)}`)
    const r = await api(ownerToken, 'task.list', { team_id: teamId, page_size: 100 })
    const row = r.data.instances.find((i: any) => i.name === TARGET)
    assert.ok(row)
    assert.deepEqual(row._completed_by_names, [CLERK_FORMAL], '完成人姓名数组取 display_name')
  })
})
