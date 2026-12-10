// server/tests/p3_server_consistency_guards.spec.ts
//  缺陷审计批三·批H 服务端卫生红线（N-27 / N-28 / N-39）
// 方案：docs/方案/-系统缺陷审计批三修复方案.md §一批H
//
//   N-27 成员 remove 后重新邀请 join → 撞 uk_sm_team_user 唯一键裸 500（提示语承诺的路走不通）
//   N-28 task.list.tasks handler 不透传分页 → 「清单任务」弹窗恒回第 1 页
//   N-39 emitTaskOverdue 两处调用漏 await → catch 形同虚设，消费失败变 unhandledRejection
//
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import emitter from '@adonisjs/core/services/emitter'
import { BASE_URL } from './bootstrap.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const TaskLists = (await import('../app/models/TaskLists.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const Notifications = (await import('../app/models/Notifications.js')).default
const AuditLogs = (await import('../app/models/AuditLogs.js')).default

const nowISO = () => new Date().toISOString()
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

async function api(token: string, action: string, data: Record<string, any> = {}): Promise<any> {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  return res.json()
}

/** HTTP login 派生行（admin_sessions 等 FK→users）先清，再删用户 */
async function cleanupUsers(ids: number[]) {
  const tables = ['admin_sessions', 'user_prefs', 'notify_channels', 'impersonation_sessions', 'error_log', 'audit_logs']
  for (const t of tables) {
    const db = (await import('@adonisjs/lucid/services/db')).default
    await db.query().from(t).whereIn('user_id', ids).delete().catch(() => {})
  }
  const Users = (await import('../app/models/Users.js')).default
  await Users.query().whereIn('id', ids).delete()
}

test.group('批H·成员复活与任务分页/升级 await（N-27/28/39）', (group) => {
  let ownerToken = ''
  let ownerId = 0
  let teamId = 0
  const userIds: number[] = []

  async function mkUser(code: string, nickname: string) {
    const u = await login(code, nickname)
    userIds.push(u.userId)
    return u
  }

  group.setup(async () => {
    const tag = `${process.pid}-${Date.now()}`
    const owner = await mkUser(`h3b-owner-${tag}`, '批H老板B')
    ownerToken = owner.token
    ownerId = owner.userId
    const st = await Teams.create({
      name: `批H成员任务店-${tag}`, address: '测试路32号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = st.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
  })

  group.teardown(async () => {
    await TaskInstances.query().where('team_id', teamId).delete()
    await TaskLists.query().where('team_id', teamId).delete()
    await TaskTemplates.query().where('team_id', teamId).delete()
    await Notifications.query().where('team_id', teamId).delete()
    await AuditLogs.query().where('team_id', teamId).delete()
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
    await cleanupUsers(userIds)
  })



  test('N-28 清单任务分页透传：page=2 返回不同批次且 total 全量', async () => {
    const list = await TaskLists.create({
      team_id: teamId, name: '分页清单', icon: null, members: null, custom_fields: null,
      created_by: ownerId, created_at: nowISO(), updated_at: nowISO(), deleted_at: null,
    } as any)
    for (let i = 1; i <= 25; i++) {
      await TaskInstances.create({
        team_id: teamId, template_id: null, name: `清单项${String(i).padStart(2, '0')}`,
        assignee_id: ownerId, assignee_ids: JSON.stringify([ownerId]),
        completed_by: JSON.stringify([]),
        due_at: null, status: 'pending', reject_count: 0, priority: 'P2', mode: 2,
        origin: 'manual', target: 'fixed', role_id: null, notified: false, parent_id: null,
        escalated_at: null, creator_id: ownerId, task_list_id: list.id,
        created_at: nowISO(), updated_at: nowISO(),
      } as any)
    }
    const p1 = await api(ownerToken, 'task.list.tasks', { team_id: teamId, list_id: list.id, page: 1, page_size: 10 })
    assert.equal(p1.code, 0, `第 1 页应成功: ${JSON.stringify(p1)}`)
    const p2 = await api(ownerToken, 'task.list.tasks', { team_id: teamId, list_id: list.id, page: 2, page_size: 10 })
    assert.equal(p2.code, 0)
    assert.equal(p1.data.total, 25, `total 全量: ${p1.data.total}`)
    const n1 = p1.data.instances.map((x: any) => x.name)
    const n2 = p2.data.instances.map((x: any) => x.name)
    assert.equal(n1.length, 10)
    assert.equal(n2.length, 10, `第 2 页应 10 条（恒回第 1 页即本缺陷）: ${JSON.stringify(n2.slice(0, 3))}`)
    assert.equal(new Set([...n1, ...n2]).size, 20, '两页不得重叠（透传失效则同一批）')
  })

  test('N-28 对照：缺省参数走 Service 默认页大小 20', async () => {
    const list = await TaskLists.query().where('team_id', teamId).where('name', '分页清单').first()
    const r = await api(ownerToken, 'task.list.tasks', { team_id: teamId, list_id: list!.id })
    assert.equal(r.code, 0)
    assert.equal(r.data.instances.length, 20, `缺省 page_size=20: ${r.data.instances.length}`)
    assert.equal(r.data.total, 25)
  })

  test('N-39 emitTaskOverdue 补 await：rejecting listener 下 run() 不产生 unhandledRejection', async () => {
    const marker = new Error(`p3-emit-unhandled-marker-${Date.now()}`)
    const rejecting = async () => { throw marker }
    emitter.on('task:overdue' as any, rejecting as any)
    const seen: unknown[] = []
    const collector = (reason: unknown) => { if (reason === marker) seen.push(reason) }
    process.on('unhandledRejection', collector)
    try {
      const tpl = await TaskTemplates.create({
        team_id: teamId, name: '升级await模板', deadline_hours: 4, enabled: true,
        created_by: ownerId, created_at: nowISO(), updated_at: nowISO(),
      } as any)
      await TaskInstances.create({
        team_id: teamId, template_id: tpl.id, name: '逾期需升级',
        assignee_id: ownerId, assignee_ids: JSON.stringify([ownerId]),
        completed_by: JSON.stringify([]),
        due_at: localStamp(new Date(Date.now() - 5 * 3600 * 1000)),
        status: 'pending', reject_count: 0, priority: 'P2', mode: 2, origin: 'manual',
        target: 'fixed', role_id: null, notified: false, parent_id: null, escalated_at: null,
        creator_id: ownerId, created_at: nowISO(), updated_at: nowISO(),
      } as any)
      const { configSet, clearConfigCache, configDelete } = await import('../app/services/ConfigService.js')
      await configSet('task.escalate_enabled', 'true', null)
      clearConfigCache()
      try {
        const TaskEscalateTask = (await import('../app/tasks/task_escalate.task.js')).default
        await new TaskEscalateTask().run()
        await new Promise((r) => setTimeout(r, 50))
        assert.equal(seen.length, 0, 'emit 失败应被 catch 吞掉只记 warn（漏 await 则拒绝逃逸为 unhandledRejection）')
        const inst = await TaskInstances.query().where('team_id', teamId).where('name', '逾期需升级').first()
        assert.ok(inst!.escalated_at, '升级主链路照常推进（catch 不吞业务）')
      } finally {
        await configDelete('task.escalate_enabled', ownerId).catch(() => undefined)
        clearConfigCache()
      }
    } finally {
      process.off('unhandledRejection', collector)
      emitter.off('task:overdue' as any, rejecting as any)
    }
  })
})
