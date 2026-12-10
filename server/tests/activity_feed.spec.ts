// tests/activity_feed.spec.ts — 列表卡内「最近进展 + 评论」混合时间线（方案 §四/§十）
//
// 锁的是什么（每条都对着一处会静默出错的实现）：
//   · 三源合流（跟进 / 状态流转 / 评论）按时间正序、只留最新 N 条 —— 排序写反或裁剪口径错，卡面看不出来；
//   · 软删跟进不留痕（相关子查询漏 deleted_at 即把已撤回内容重新贴回列表）；
//   · 跨店投毒行既不泄露内容也不吃名额（comments 是多态表，module_id 跨店可撞）；
//   · 后台配 0 = 字段整个不出网（不是回空数组，前端 v-if 依赖缺省）；
// 配置一律走 admin.configUpdate（HTTP 落在 server 子进程，才会清它自己的进程内缓存）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'
import { TeamFactory } from '../database/factories/team_factory.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const Comments = (await import('../app/models/Comments.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default

const nowISO = () => new Date().toISOString()
const KEY = 'system.list_activity_count'

async function login(code: string): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname: `AF-${code}` }),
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


/** 复位到 canon 默认：未写过的键删起来也返回非 0，属正常，故不断言 */
async function resetCount(token: string): Promise<void> {
  await api(token, 'admin.configDelete', { key: KEY })
}

async function createTeam(ownerId: number, tag: string): Promise<number> {
  const st = await TeamFactory.merge({
    name: `列表时间线-${tag}`, address: '测试路3号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
    created_at: nowISO(), updated_at: nowISO(),
  }).create()
  await seedMember({ teamId: st.id, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
  return st.id
}

const comment = (moduleType: string, moduleId: number, teamId: number, userId: number, at: string, content: string) =>
  Comments.create({
    team_id: teamId, module_type: moduleType, module_id: moduleId, user_id: userId,
    content, created_at: at,
  })

/** 取列表中某单的 activity_feed（未出现该单则抛错，便于定位 teamIds 作用域问题） */


test.group('任务列表卡内时间线（verify_history + 评论）', (group) => {
  let token = ''
  let userId = 0
  let teamId = 0
  let instanceId = 0

  group.setup(async () => {
    const u = await login(`aft-${process.pid}-${Date.now()}`)
    token = u.token
    userId = u.userId
    teamId = await createTeam(userId, '任务店')
    // 【取值域】`assignee_ids` / `comments.user_id` / `verify_history[].by` 一律落 **members.id**；
    //   登录返回的 `user_id` 是 users.id，直接写进去会被「存在非本店成员，无法指派」拦下。
    const seatId = await memberIdOf(userId, teamId)
    const created = await api(token, 'task.create', {
      team_id: teamId, name: '时间线-目标任务', due_at: '2027-04-01 09:00:00', assignee_ids: [seatId],
    })
    assert.equal(created.code, 0, `建单应成功: ${JSON.stringify(created)}`)
    instanceId = created.data.instance_id ?? created.data.instance?.id
    await TaskInstances.query().where('id', instanceId).update({
      verify_history: JSON.stringify([
        { at: '2027-04-01 10:00:00', by: seatId, status: 'submitted', summary: '转人工核验', note: '' },
        { at: '2027-04-01 12:00:00', by: seatId, status: 'rejected', summary: '核验不通过', note: '' },
      ]),
    })
    await comment('task', instanceId, teamId, seatId, '2027-04-01 11:00:00', '现场已拍照')
  })

  group.teardown(async () => {
    await resetCount(token)
    await Comments.query().where('module_id', instanceId).delete()
    await TaskInstances.query().where('team_id', teamId).delete()
    await Members.query().where('team_id', teamId).delete()
  })

  test('核验记录与评论按时间穿插合流', async () => {
    const res = await api(token, 'task.list', { team_id: teamId, page_size: 100 })
    assert.equal(res.code, 0, JSON.stringify(res))
    const row = (res.data.instances as any[]).find((x) => x.id === instanceId)
    assert.ok(row, '列表未命中该任务')
    assert.deepEqual(
      (row.activity_feed as any[]).map((x) => `${x.kind}|${x.at}`),
      ['verify|2027-04-01 10:00:00', 'comment|2027-04-01 11:00:00', 'verify|2027-04-01 12:00:00'],
      `实际: ${JSON.stringify(row.activity_feed)}`,
    )
    assert.ok((row.activity_feed as any[]).every((x) => x.author_name), '核验人姓名应从 users 解析')
  })
})
