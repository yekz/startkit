// tests/task_list_cross_team.spec.ts — 老板「全部店铺」跨店聚合回归
//
// 真实故障（老板实证）：老板持有 5 家店、单店任务近千条，任务页选「全部店铺」时
// 「我负责的/我创建的/我关注的」全部空白；选具体店则正常。
//
// 根因：listInstances 先按 due_at DESC 取前 1000 行进内存，再做角色/可见性过滤。
// 跨店总量 >1000 后，自己负责/创建的老任务排在 1000 行窗口外，分页与三视角全部失真。
// 修复：可见性/relation/completed 全部下推 SQL，total 不再受 1000 行截断。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const nowISO = () => new Date().toISOString()

async function login(code: string): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname: `XS-${code}` }),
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

test.group('老板「全部店铺」跨店聚合（SQL 下推，无 1000 行截断）', (group) => {
  let ownerToken = ''
  let ownerId = 0
  let clerkId = 0
  let s1 = 0
  let s2 = 0
  /** 席位主键（members.id）——任务单人员列取值域；ownerId/clerkId 是 users.id，禁混用 */
  let ownerSeat1 = 0
  let ownerSeat2 = 0
  let clerkSeat1 = 0
  const TARGET = '跨店-我负责的老任务'

  group.setup(async () => {
    const owner = await login(`xs-owner-${process.pid}-${Date.now()}`)
    const clerk = await login(`xs-clerk-${process.pid}-${Date.now()}`)
    ownerToken = owner.token
    ownerId = owner.userId
    clerkId = clerk.userId

    const tag = `${process.pid}-${Date.now()}`
    for (const nm of ['A', 'B']) {
      const st = await Teams.create({
        name: `跨店聚合-${nm}-${tag}`, address: '测试路1号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
        created_at: nowISO(), updated_at: nowISO(),
      })
      await seedMember({ teamId: st.id, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
      await seedMember({ teamId: st.id, userId: clerkId, role: 'staff', status: 'active', joinedAt: nowISO() })
      if (nm === 'A') s1 = st.id; else s2 = st.id
    }
    // 【取值域】`creator_id` / `assignee_ids` 落 **members.id**；两店各一枚席位，各取各的。
    //   原先两店都没给店员落席位、且直接用 users.id，`task.create` 的「本店成员校验」必 400。
    ownerSeat1 = await memberIdOf(ownerId, s1)
    ownerSeat2 = await memberIdOf(ownerId, s2)
    clerkSeat1 = await memberIdOf(clerkId, s1)

    // S1 灌 1000 条未来到期的单（挂店员），恰好占满旧实现的 1000 行窗口
    const fillers = Array.from({ length: 1000 }, (_, i) => ({
      team_id: s1,
      name: `填充任务-${String(i + 1).padStart(4, '0')}`,
      status: 'pending',
      reject_count: 0,
      priority: 'P2',
      mode: 2,
      origin: 'manual',
      notified: false,
      creator_id: ownerSeat1,
      assignee_ids: [clerkSeat1],
      completed_by: [],
      due_at: '2027-06-01 18:00:00',
    }))
    await TaskInstances.createMany(fillers as any)

    // S2 一条老板负责、到期时间很早的单（due 排序必在 1000 行窗口之外）
    const created = await api(ownerToken, 'task.create', {
      team_id: s2, name: TARGET, due_at: '2026-01-01 09:00:00', assignee_ids: [ownerSeat2],
    })
    assert.equal(created.code, 0, `目标单创建应成功: ${JSON.stringify(created)}`)
  })

  group.teardown(async () => {
    await TaskInstances.query().whereIn('team_id', [s1, s2]).delete()
  })

  test('全部店铺 + 我负责的 → 命中窗口外的跨店任务（旧实现 total=0）', async () => {
    const r = await api(ownerToken, 'task.list', { relation: 'mine', page_size: 100 })
    assert.equal(r.code, 0)
    assert.ok(r.data.instances.some((i: any) => i.name === TARGET), JSON.stringify(r.data))
  })

  test('全部店铺 + 我创建的 → total=1001，计数不受 1000 行截断（旧实现恒为 1000）', async () => {
    const r = await api(ownerToken, 'task.list', { relation: 'created', page_size: 1 })
    assert.equal(r.code, 0)
    assert.equal(r.data.total, 1001, `跨店总量应为 1001，实际 ${r.data.total}`)
  })

  test('全部店铺默认视角 → 老板全量可见 1001 条', async () => {
    const r = await api(ownerToken, 'task.list', { page_size: 1 })
    assert.equal(r.code, 0)
    assert.equal(r.data.total, 1001, `管理态跨店应见全部，实际 ${r.data.total}`)
  })
})
