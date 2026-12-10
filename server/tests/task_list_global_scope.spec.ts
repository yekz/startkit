// server/tests/task_list_global_scope.spec.ts — 任务清单全局档 + 模板→实例清单继承
// （五口裁定 + 逐字「全量落地」；判据见
//   docs/方案/-任务清单全局作用域与小程序分组方案.md）
//
// 钉两件事：
//  ① 批0 全局清单：`team_id` 空 + `scope='global'` 的清单**对所有店可见可挑**（裁 1 甲），
//     但写侧只有后台老板档能动（裁 3 甲）；且**任务可见性一律不变**（裁 2）——清单是组织维度，
//     不是跨店授权通道。这条红线由 A6 钉死：全局清单下的 B 店任务，A 店永远看不见。
//     另钉「全店模式不带 team_id 不得再 400 缺少店铺 ID」——本批 auth 由 ['store'] 降到
//     ['user']，正是  全局模板「缺少店铺 id」报障的同族修复（照其口径写用例）。
//  ② 批1 继承：模板挂了清单 ⇒ 由它生成的实例自动进该清单；没挂就没有（裁 4）。
//     原断链在 task_gen 的 `typeof tpl.task_list_id === 'string'`——MySQL 整型列恒非 string，
//     定时生成的任务全部落 null。该面此前零覆盖，故本组把三条生成路径都钉住。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'

import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'
import { TeamFactory } from '../database/factories/team_factory.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const TaskLists = (await import('../app/models/TaskLists.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default

const { createInstance, createInstanceFromTemplate } = await import('../app/services/TaskService.js')
const TaskGenTask = (await import('../app/tasks/task_gen.task.js')).default
import { seedMember } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()

async function login(code: string, nickname = ''): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname }),
  })
  const body = await res.json() as { code: number; data?: { token: string; user_id: number } }
  assert.equal(body.code, 0, `login 应成功: ${JSON.stringify(body)}`)
  return { token: body.data!.token, userId: body.data!.user_id }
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
 * 建店 + 老板席位行（老板判据单源＝`members` 里 role_id=内置老板档 ∧ status=active）。
 *
 * 返回 `seatId` 的取值域是 **members.id**：`task_instances.creator_id` /
 * `assignee_ids` / `task_lists.members[].user_id` / `created_by` 与 service 层 actor
 * 全部落这一域（`users.id` 只用于建店列与清理，混用会撞外键或判给错人）。
 */
async function makeTeam(name: string, ownerUserId: number) {
  const team = await TeamFactory.merge({
    name: `${name}-${process.pid}-${Date.now()}`, address: '测试路1号', status: 'active', sort_order: 0, created_by: ownerUserId, version: 1,
    created_at: nowISO(), updated_at: nowISO(),
  } as any).create()
  const seat = await seedMember({ teamId: team.id, userId: ownerUserId, role: 'owner', status: 'active', joinedAt: nowISO() })
  return { team, seatId: Number(seat.id) }
}

// ── 批0：全局清单建档 / 目录合并 / 写闸 / 任务可见性红线 ──────────────────
test.group('任务清单全局档（2026-10-02 批0）', (group) => {
  /** users.id：仅用于建店与清理 */
  let ownerId = 0
  let ownerToken = ''
  let staffId = 0
  let staffToken = ''
  let teamA = 0
  let teamB = 0
  /** members.id：A／B 两店里老板各自的席位（同一人两店 = 两枚不同主键） */
  let ownerSeatB = 0

  group.setup(async () => {
    const owner = await login(`tlg-owner-${process.pid}-${Date.now()}`, '清单老板')
    const staff = await login(`tlg-staff-${process.pid}-${Date.now()}`, '清单店员')
    ownerId = owner.userId
    ownerToken = owner.token
    staffId = staff.userId
    staffToken = staff.token

    const a = await makeTeam('全局清单测试店A', ownerId)
    const b = await makeTeam('全局清单测试店B', ownerId)
    teamA = a.team.id
    teamB = b.team.id
    void (a.seatId)
    ownerSeatB = b.seatId
    await seedMember({ teamId: teamA, userId: staffId, role: 'staff', status: 'active', joinedAt: nowISO() })
  })

  group.teardown(async () => {
    for (const sid of [teamA, teamB]) {
      const insts = await TaskInstances.query().where('team_id', sid)
      if (insts.length) {
      }
      await TaskInstances.query().where('team_id', sid).delete()
      await TaskTemplates.query().where('team_id', sid).delete()
      await TaskLists.query().where('team_id', sid).delete()
      await Members.query().where('team_id', sid).delete()
      await Teams.query().where('id', sid).delete()
    }
  })

  test('A1 全店模式（不带 team_id）建全局清单成功且落 scope=global／team_id 空', async () => {
    const r = await api(ownerToken, 'task.list.create', { name: '每日通用检查', icon: 'star' })
    assert.equal(r.code, 0, `全店模式建全局清单不应报「缺少店铺 ID」: ${r.msg}`)
    const created = await TaskLists.find(r.data.list_id)
    assert.equal(created?.scope, 'global', '无 team_id 应落全局档')
    assert.equal(created?.team_id, null, '全局清单的 team_id 须为空')
  })

  test('A2 全局清单对所有店进目录（裁 1 甲）：A 店与 B 店都看得见，各自店级清单不丢', async () => {
    const gl = await api(ownerToken, 'task.list.create', { name: '两店共用清单' })
    assert.equal(gl.code, 0, gl.msg)
    for (const sid of [teamA, teamB]) {
      const r = await api(ownerToken, 'task.list.list', { team_id: sid })
      assert.equal(r.code, 0, `team_id=${sid} 读目录应成功: ${r.msg}`)
      const ids = (r.data.lists as Array<{ id: number }>).map((l) => l.id)
      assert.ok(ids.includes(gl.data.list_id), `第 ${sid} 店目录应含全局清单（对所有店生效）`)
    }
  })

  test('A3 店员（无 role.manage）在全店模式建全局清单 → 403', async () => {
    const r = await api(staffToken, 'task.list.create', { name: '店员想建全局清单' })
    assert.equal(r.code, 403, `店员建全局清单应 403: ${r.msg}`)
  })

  test('A4 店视角（带 team_id）改/删全局清单 → 404（不留跨范围写口子，同全局模板交叉保护口径）', async () => {
    const gl = await api(ownerToken, 'task.list.create', { name: '不许店视角改的全局清单' })
    assert.equal(gl.code, 0, gl.msg)
    const upd = await api(ownerToken, 'task.list.update', { team_id: teamA, list_id: gl.data.list_id, name: '改名试试' })
    assert.equal(upd.code, 404, `店视角改全局清单应 404: ${upd.msg}`)
    const del = await api(ownerToken, 'task.list.delete', { team_id: teamA, list_id: gl.data.list_id })
    assert.equal(del.code, 404, `店视角删全局清单应 404: ${del.msg}`)
    const row = await TaskLists.find(gl.data.list_id)
    assert.equal(row?.name, '不许店视角改的全局清单', '404 之后全局清单须原样未动')
  })

  test('A5 全局清单改名走全店模式：老板成功／店员 403', async () => {
    const gl = await api(ownerToken, 'task.list.create', { name: '待改名全局清单' })
    assert.equal(gl.code, 0, gl.msg)
    const upd = await api(ownerToken, 'task.list.update', { list_id: gl.data.list_id, name: '已改名' })
    assert.equal(upd.code, 0, `全店模式改全局清单应成功: ${upd.msg}`)
    assert.equal((await TaskLists.find(gl.data.list_id))?.name, '已改名')
    const denied = await api(staffToken, 'task.list.update', { list_id: gl.data.list_id, name: '店员改一下' })
    assert.equal(denied.code, 403, `店员改全局清单应 403: ${denied.msg}`)
    const delDenied = await api(staffToken, 'task.list.delete', { list_id: gl.data.list_id })
    assert.equal(delDenied.code, 403, `店员删全局清单应 403: ${delDenied.msg}`)
  })

  test('A6 裁 2 红线：全局清单下的 B 店任务，A 店调 task.list.tasks 看不见', async () => {
    const gl = await api(ownerToken, 'task.list.create', { name: '共用但任务不互通' })
    assert.equal(gl.code, 0, gl.msg)
    const listId = gl.data.list_id

    // B 店在全局清单下建一条任务（清单可挑＝组织维度；任务仍属 B 店）
    const instB = await createInstance(teamB, { name: 'B 店的全局清单任务', task_list_id: listId, assignee_ids: [] }, { id: ownerSeatB, openid: '' } as any)
    // 断言取**落库行**而非 create 回显：回显里的 task_list_id 是 String(...) 防御写法产物（SQLite 期遗留，
    // 源码已标「可清理项」），字符串与数字比较会把真实继承判成红。
    assert.equal((await TaskInstances.find(instB.instance_id))?.task_list_id, listId, 'B 店任务应挂在全局清单上')

    const inB = await api(ownerToken, 'task.list.tasks', { team_id: teamB, list_id: listId })
    assert.equal(inB.code, 0, inB.msg)
    assert.ok(inB.data.instances.some((i: any) => i.id === instB.instance_id), 'B 店自己应看得见')

    const inA = await api(ownerToken, 'task.list.tasks', { team_id: teamA, list_id: listId })
    assert.equal(inA.code, 0, `A 店读同一全局清单的任务列表不应报错（清单可见）: ${inA.msg}`)
    assert.ok(!inA.data.instances.some((i: any) => i.id === instB.instance_id),
      'A 店不得看见 B 店的任务——清单放开的是清单本身的可见性，不是跨店任务授权')
  })

  test('A7 店级路径权限面不变：店员读本店内目录仍见本店全部清单（成员过滤未被激活）', async () => {
    const mine = await api(ownerToken, 'task.list.create', { team_id: teamA, name: 'A 店清单（店员未入 members）' })
    assert.equal(mine.code, 0, mine.msg)
    const r = await api(staffToken, 'task.list.list', { team_id: teamA })
    assert.equal(r.code, 0, `店员读本店目录应成功: ${r.msg}`)
    const ids = (r.data.lists as Array<{ id: number }>).map((l) => l.id)
    assert.ok(ids.includes(mine.data.list_id),
      '店员须仍能看见本店全部清单——本批把 auth 降到 [user] 时若顺手激活 listRole 成员过滤即算越权收窄（裁 2）')
  })

  test('A8 他店店级清单不在本店目录里（租户围栏未被全局档削弱）', async () => {
    const bList = await api(ownerToken, 'task.list.create', { team_id: teamB, name: 'B 店专属清单' })
    assert.equal(bList.code, 0, bList.msg)
    const r = await api(ownerToken, 'task.list.list', { team_id: teamA })
    assert.equal(r.code, 0, r.msg)
    const ids = (r.data.lists as Array<{ id: number }>).map((l) => l.id)
    assert.ok(!ids.includes(bList.data.list_id), 'A 店目录不得混入 B 店的店级清单')
  })

  test('A9 全店模式目录（不带 team_id）只回全局清单，仅老板可读', async () => {
    const gl = await api(ownerToken, 'task.list.create', { name: '平台视图专属清单' })
    assert.equal(gl.code, 0, gl.msg)
    const r = await api(ownerToken, 'task.list.list', {})
    assert.equal(r.code, 0, `老板全店模式读目录应成功: ${r.msg}`)
    const lists = r.data.lists as Array<{ id: number; scope: string; team_id: number | null }>
    assert.ok(lists.some((l) => l.id === gl.data.list_id), '平台视图应含全局清单')
    assert.ok(lists.every((l) => l.scope === 'global' && l.team_id === null),
      '平台视图只收全局档——店级清单不属平台视图')
    const denied = await api(staffToken, 'task.list.list', {})
    assert.equal(denied.code, 403, `店员全店模式读目录应 403: ${denied.msg}`)
  })
})

// ── 批1：模板挂清单 ⇒ 生成的实例进清单（三条生成路径） ──────────────────
test.group('模板→实例清单继承（2026-10-02 批1）', (group) => {
  /** users.id：仅用于建店 */
  let ownerUserId = 0
  /** members.id：业务人员列与 service actor 的取值域 */
  let ownerSeatId = 0
  let teamId = 0
  let listId = 0
  const createdTplIds: number[] = []
  const createdInstIds: number[] = []

  const actor = () => ({ id: ownerSeatId, openid: '' }) as any

  group.setup(async () => {
    const owner = await login(`tli-owner-${process.pid}-${Date.now()}`, '继承老板')
    ownerUserId = owner.userId
    const team = await makeTeam('清单继承测试店', ownerUserId)
    teamId = team.team.id
    ownerSeatId = team.seatId
    const list = await TaskLists.create({
      team_id: teamId, scope: 'store', name: `继承目标清单-${process.pid}`,
      members: JSON.stringify([{ user_id: ownerSeatId, role: 'owner' }]),
      created_by: ownerSeatId, created_at: nowISO(), updated_at: nowISO(),
    } as any)
    listId = list.id
  })

  group.teardown(async () => {
    if (createdInstIds.length) {
      await TaskInstances.query().whereIn('id', createdInstIds).delete()
    }
    await TaskInstances.query().where('team_id', teamId).delete()
    if (createdTplIds.length) await TaskTemplates.query().whereIn('id', createdTplIds).delete()
    await TaskLists.query().where('id', listId).delete()
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
  })

  async function makeTpl(fields: Record<string, any>): Promise<number> {
    const tpl = await TaskTemplates.create({
      team_id: teamId, scope: 'store', enabled: true, is_system: false,
      name: `继承模板-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      type: 'simple', cycle_type: 'daily', cycle_days: null, due_time: '17:00',
      available_time: null, allow_early: false, deadline_hours: 0, advance_days: 0,
      mode: 2, priority: 'P2', origin: 'template', target: 'fixed',
      assignee_ids: JSON.stringify([ownerSeatId]), role_id: null, task_list_id: null,
      created_by: ownerSeatId, created_at: nowISO(), updated_at: nowISO(),
      ...fields,
    } as any)
    createdTplIds.push(tpl.id)
    return tpl.id
  }

  test('B1 task_gen 定时生成 → 实例继承模板的 task_list_id（原 typeof 断链本尊）', async () => {
    const tid = await makeTpl({ task_list_id: listId })
    await TaskInstances.query().where('team_id', teamId).delete()

    await new TaskGenTask().run()

    const insts = await TaskInstances.query().where('team_id', teamId).where('template_id', tid)
    assert.ok(insts.length >= 1, 'task_gen 应按 daily 模板生成实例')
    for (const it of insts) {
      createdInstIds.push(it.id)
      assert.equal(it.task_list_id, listId,
        `定时生成的实例须归入模板所属清单（原写法 typeof==='string' 在 MySQL 整型列上恒假 → 恒 null）`)
    }
  })

  test('B2 createInstance 走模板且不传清单 → 继承；显式传别的清单 → 以显式为准', async () => {
    const tid = await makeTpl({ task_list_id: listId })
    const other = await TaskLists.create({
      team_id: teamId, scope: 'store', name: `显式目标清单-${process.pid}`,
      created_by: ownerSeatId, created_at: nowISO(), updated_at: nowISO(),
    } as any)

    const inherited = await createInstance(teamId, { name: '继承单', template_id: tid }, actor())
    createdInstIds.push(inherited.instance_id)
    assert.equal((await TaskInstances.find(inherited.instance_id))?.task_list_id, listId,
      '不传清单时应继承模板清单（老板预期②）')

    const explicit = await createInstance(teamId, { name: '显式单', template_id: tid, task_list_id: other.id }, actor())
    createdInstIds.push(explicit.instance_id)
    assert.equal((await TaskInstances.find(explicit.instance_id))?.task_list_id, other.id, '显式清单优先于模板继承')

    const noTpl = await createInstance(teamId, { name: '无模板单' }, actor())
    createdInstIds.push(noTpl.instance_id)
    assert.equal((await TaskInstances.find(noTpl.instance_id))?.task_list_id, null, '既不传清单也不走模板 → 保持 null（裁 4）')
  })

  test('B3 模板挂的清单已删除 → 继承不写脏值，实例回落无清单', async () => {
    const gone = await TaskLists.create({
      team_id: teamId, scope: 'store', name: `将消失的清单-${process.pid}`,
      created_by: ownerSeatId, created_at: nowISO(), updated_at: nowISO(), deleted_at: null,
    } as any)
    const tid = await makeTpl({ task_list_id: gone.id })
    gone.deleted_at = nowISO()
    await gone.save()

    const r = await createInstance(teamId, { name: '消失清单的单', template_id: tid }, actor())
    createdInstIds.push(r.instance_id)
    assert.equal(r.instance.task_list_id, null, '软删清单不应被继承进实例（宁可无清单，不写看不见的新脏值）')
  })

  test('B4 createInstanceFromTemplate（业务按 code 建单）同样继承模板清单', async () => {
    const code = `TEST_TLI_${process.pid}_${Date.now()}`
    await makeTpl({ code, task_list_id: listId })

    // creatorId 必传：缺省走 SYSTEM_ACTOR（id=0），而 task_instances.creator_id 有 FK→users，
    const inst = await createInstanceFromTemplate(teamId, code, { businessType: 'test_tli', businessId: 1, creatorId: ownerSeatId })
    createdInstIds.push(inst.id)
    assert.equal(inst.task_list_id, listId, '按 code 生成路径（交接班/保修等系统建单）也须归入模板清单')
  })
})

// ── 疑点③（收口）：模板挂靠清单须过校验，不再原样落任意数值 ────
// 收口前形态：`createTemplate` 用 `Number.isFinite(...)&&>0 ? Number(...) : null`、
// `updateTemplate` 用 `Number(x) || null` 直接把调用方给的 `task_list_id` 落库——既不查清单在不在、
// 也不查归属。危害不是报错而是**静默消失**：小程序分组与「清单内任务」都按 `task_list_id` 归堆，
// 修法＝两条路径同走 `resolveTemplateListRef`，尺子复用 `getList`（同店 ∪ 全局未软删），
// 非整数 → 400，空值语义（不挂清单）逐字不变。
test.group('模板挂靠清单校验（2026-10-03 疑点③）', (group) => {
  let ownerToken = ''
  /** users.id：仅用于建店 */
  let ownerUserId = 0
  /** members.id：业务人员列（task_lists.created_by）的取值域 */
  let ownerSeatId = 0
  let teamA = 0
  let teamB = 0
  let listA = 0
  let listB = 0
  let globalList = 0
  const createdTplIds: number[] = []

  const mkList = async (teamId: number, name: string) => {
    const l = await TaskLists.create({
      team_id: teamId, scope: 'store', name, members: JSON.stringify([]),
      // created_by 是人员列 ⇒ 席位主键，不是 users.id
      created_by: ownerSeatId, created_at: nowISO(), updated_at: nowISO(),
    } as any)
    return l.id
  }

  group.setup(async () => {
    const owner = await login(`tlv-owner-${process.pid}-${Date.now()}`, '挂靠老板')
    ownerUserId = owner.userId
    ownerToken = owner.token
    const a = await makeTeam('挂靠测试店A', ownerUserId)
    const b = await makeTeam('挂靠测试店B', ownerUserId)
    teamA = a.team.id
    teamB = b.team.id
    ownerSeatId = a.seatId
    listA = await mkList(teamA, `A 店清单-${process.pid}`)
    listB = await mkList(teamB, `B 店清单-${process.pid}`)
    const gl = await api(ownerToken, 'task.list.create', { name: `两店共用清单-${process.pid}` })
    assert.equal(gl.code, 0, `setup 建全局清单应成功: ${gl.msg}`)
    globalList = gl.data.list_id
  })

  group.teardown(async () => {
    if (createdTplIds.length) await TaskTemplates.query().whereIn('id', createdTplIds).delete()
    for (const sid of [teamA, teamB]) {
      await TaskInstances.query().where('team_id', sid).delete()
      await TaskTemplates.query().where('team_id', sid).delete()
      await TaskLists.query().where('team_id', sid).delete()
      await Members.query().where('team_id', sid).delete()
      await Teams.query().where('id', sid).delete()
    }
    await TaskLists.query().where('id', globalList).delete()
  })

  async function upsert(data: Record<string, any>) {
    const r = await api(ownerToken, 'task.template.upsert', data)
    if (r.code === 0 && r.data?.template_id) createdTplIds.push(r.data.template_id)
    return r
  }

  test('C1 店视角挂他店清单 → 404，且被拒的模板不留半行', async () => {
    const r = await upsert({ team_id: teamA, name: '挂他店清单的模板', task_list_id: listB })
    assert.equal(r.code, 404, `店视角挂他店清单应 404: ${r.msg}`)
    const half = await TaskTemplates.query().where('team_id', teamA).where('name', '挂他店清单的模板').first()
    assert.equal(half, null, '校验须在插入之前——不能先落一行脏 task_list_id 再报错')
  })

  test('C2 挂本店清单成功（正向面：收口不等于一律拒）', async () => {
    const r = await upsert({ team_id: teamA, name: '挂本店清单的模板', task_list_id: listA })
    assert.equal(r.code, 0, `挂本店清单应成功: ${r.msg}`)
    assert.equal((await TaskTemplates.find(r.data.template_id))?.task_list_id, listA)
  })

  test('C3 挂已软删清单 → 404（旧形态会把死清单原样落库）', async () => {
    const gone = await mkList(teamA, `将消失的清单-${process.pid}`)
    const row = await TaskLists.find(gone)
    row!.deleted_at = nowISO()
    await row!.save()
    const r = await upsert({ team_id: teamA, name: '挂死清单的模板', task_list_id: gone })
    assert.equal(r.code, 404, `挂软删清单应 404: ${r.msg}`)
  })

  test('C4 非整数清单 id → 400；空值形态（不传／0／null／空串）一律保持「不挂清单」', async () => {
    const bad = await upsert({ team_id: teamA, name: '非整数清单 id', task_list_id: 'abc' })
    assert.equal(bad.code, 400, `task_list_id='abc' 应 400 而非静默落 null: ${bad.msg}`)
    for (const [label, value] of [['不传', undefined], ['0', 0], ['null', null], ['空串', '']] as const) {
      const r = await upsert({ team_id: teamA, name: `空值-${label}`, ...(value === undefined ? {} : { task_list_id: value }) })
      assert.equal(r.code, 0, `task_list_id=${label} 应视为「不挂清单」并建单成功: ${r.msg}`)
      assert.equal((await TaskTemplates.find(r.data.template_id))?.task_list_id, null, `${label} 须落 null`)
    }
  })

  test('C5 更新路径同样受校验：改成他店清单 → 404 且原挂靠不动', async () => {
    const created = await upsert({ team_id: teamA, name: '先挂本店再改挂他店', task_list_id: listA })
    assert.equal(created.code, 0, created.msg)
    const denied = await upsert({
      team_id: teamA, template_id: created.data.template_id, name: '先挂本店再改挂他店', task_list_id: listB,
    })
    assert.equal(denied.code, 404, `update 路径挂他店清单应 404: ${denied.msg}`)
    assert.equal((await TaskTemplates.find(created.data.template_id))?.task_list_id, listA,
      '被拒的更新不得改动已生效的挂靠（update 与 create 用同一把尺子）')
  })

  test('C6 全局模板（不带 team_id）只可挂全局清单：挂店级 → 404／挂全局 → 成功', async () => {
    const denied = await upsert({ name: '全局模板挂店清单', task_list_id: listA })
    assert.equal(denied.code, 404, `全店模式挂店级清单应 404（不留跨范围挂靠）: ${denied.msg}`)
    const ok = await upsert({ name: '全局模板挂全局清单', task_list_id: globalList })
    assert.equal(ok.code, 0, `全店模式挂全局清单应成功: ${ok.msg}`)
    const row = await TaskTemplates.find(ok.data.template_id)
    assert.equal(row?.scope, 'global', '无 team_id 应落全局模板')
    assert.equal(row?.task_list_id, globalList)
  })
})
