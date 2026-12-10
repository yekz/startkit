// server/tests/task_template_upsert.spec.ts — 任务模板 upsert 编辑字段持久化
//
// 背景（老板报障「任务模板，编辑保存没效果」根因回归）：
//   updateTemplate 原先只更新 name/type/cycle/due/target/assignee 等列，
//   前端 upsert 发送的 mode/priority/role_id/task_list_id 被静默丢弃
//   → 编辑后这些字段永不生效。本用例锁定「create + update 全字段落库」。
//
//   （mode/priority/role_id/task_list_id）上；核验语义不再由模板列表达，改由
//   「挂载 task_complete 表单」决定（见 tests/task_complete_mount_guard.spec.ts）。
//   注：`TASKS_ACTIONS['task.template.upsert']` 只声明 team_id/id/template_id/name 四键，
//   但 TasksController 传的是**原始 body**（`upsertTemplate(getTeamOrNull(body), body, …)`），
//   故其余字段照样抵达 service——这是本用例「全字段落库」成立的前提，勿据 schema 声明反推。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const TaskLists = (await import('../app/models/TaskLists.js')).default
const Roles = (await import('../app/models/Roles.js')).default
import { seedMember, memberIdOf } from './fixtures/member-seed.js'

// OD-12-C 批 5-I C 类：改名用例的新名＝**本 spec 自己喂进 upsert 的入参**（服务端原样回显，非产品文案），
// 按批 1 体例收成文件内具名常量、入参位与期望位共用，不进单源。
const TEST_RENAMED_GLOBAL_TEMPLATE_NAME = '全局模板V2'

async function api(action: string, data: unknown, token: string) {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  return (await res.json()) as { code: number; msg: string; data: any }
}

async function login(code: string, nickname = '') {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname }),
  })
  return (await res.json()) as { data: { user_id: number; token: string } }
}

test.group('任务模板 upsert · 编辑字段持久化', (group) => {
  let teamId = 0
  let ownerToken = ''
  let ownerId = 0
  let listAId = 0
  let listBId = 0
  let roleIdA = 0
  let roleIdB = 0
  // roles.name ≤20 字且全局唯一：本 group 内固定一次，避免各用例重复建父行
  const tag = Date.now().toString(36)

  group.setup(async () => {
    const ownerLogin = await login(`tpl_upsert_owner_${process.pid}_${Date.now()}`, '模板老板')
    ownerToken = ownerLogin.data.token
    ownerId = ownerLogin.data.user_id

    const team = await Teams.create({
      name: `模板测试店_${Date.now()}`, status: 'active',
    } as any)
    teamId = team.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active' })
    ownerId = await memberIdOf(ownerId, teamId)

    // task_templates.task_list_id → task_lists.id、role_id → roles.id 均为外键：
    // 魔数造数在模板库补建 FK 后必炸 → 两类父行都实建取真 id（不赌 baseline 预置行，
    // 否则本 spec 无法用 JAPA_FILES 单文件跑）
    const now = new Date().toISOString().replace('T', ' ').slice(0, 19)
    const listA = await TaskLists.create({
      team_id: teamId, name: `upsert清单A_${process.pid}`, created_by: ownerId,
      created_at: now, updated_at: now,
    } as any)
    const listB = await TaskLists.create({
      team_id: teamId, name: `upsert清单B_${process.pid}`, created_by: ownerId,
      created_at: now, updated_at: now,
    } as any)
    listAId = listA.id
    listBId = listB.id

    const roleA = await Roles.create({
      name: `upsert角色A${tag}`, permissions: JSON.stringify(['task.manage']),
      builtin: false, version: 1, created_at: now, updated_at: now,
    } as any)
    const roleB = await Roles.create({
      name: `upsert角色B${tag}`, permissions: JSON.stringify(['task.manage']),
      builtin: false, version: 1, created_at: now, updated_at: now,
    } as any)
    roleIdA = roleA.id
    roleIdB = roleB.id
  })

  test('create → update：mode/priority/role_id/task_list_id 全字段落库', async () => {
    // ── create：mode=1 会签 + P1 + role_id + task_list_id ──
    const created = await api('task.template.upsert', {
      team_id: teamId,
      name: '保洁模板',
      type: 'simple',
      cycle_type: 'daily',
      due_time: '17:00',
      target: 'fixed',
      assignee_ids: [ownerId],
      mode: 1,
      priority: 'P1',
      role_id: roleIdA,
      task_list_id: listAId,
    }, ownerToken)
    assert.equal(created.code, 0, `create 应成功: ${created.msg}`)
    const tid = created.data.template_id
    assert.ok(tid > 0)
    assert.equal(created.data.template.mode, 1)
    assert.equal(created.data.template.priority, 'P1')
    assert.equal(created.data.template.role_id, roleIdA, 'create 亦须落 role_id（2026-09-14 修复项）')
    assert.equal(created.data.template.task_list_id, listAId, 'create 亦须落 task_list_id（2026-09-14 修复项）')

    // ── update：编辑以上全部字段（原 updateTemplate 会静默丢弃，造成「保存没效果」）──
    const updated = await api('task.template.upsert', {
      team_id: teamId,
      template_id: tid,
      name: '保洁模板V2',
      mode: 2,
      priority: 'P0',
      role_id: roleIdB,
      task_list_id: listBId,
    }, ownerToken)
    assert.equal(updated.code, 0, `update 应成功: ${updated.msg}`)
    const tpl = updated.data.template
    assert.equal(tpl.name, '保洁模板V2')
    assert.equal(tpl.mode, 2)
    assert.equal(tpl.priority, 'P0')
    assert.equal(tpl.role_id, roleIdB, '编辑后的 role_id 应落库')
    assert.equal(tpl.task_list_id, listBId, '编辑后的 task_list_id 应落库')
    assert.ok(!('checkpoints' in tpl), 'checkpoints 已随模板旧核验列退役')
    assert.ok(!('ai_check' in tpl), 'ai_check 已随模板旧核验列退役')
    assert.ok(!('threshold' in tpl), 'threshold 已随模板旧核验列退役')
  })

  test('update 不传模板 id → 走 create（另起新模板，不复写）', async () => {
    const base = await api('task.template.upsert', {
      team_id: teamId, name: '原文模板', type: 'simple', cycle_type: 'daily',
      target: 'fixed', assignee_ids: [ownerId], priority: 'P2',
    }, ownerToken)
    assert.equal(base.code, 0)

    const second = await api('task.template.upsert', {
      team_id: teamId, name: '原文模板', type: 'simple', cycle_type: 'daily',
      target: 'fixed', assignee_ids: [ownerId], priority: 'P0',
    }, ownerToken)
    assert.equal(second.code, 0)
    assert.notEqual(second.data.template_id, base.data.template_id, '不带 template_id 应新建而非复写')
    assert.equal(second.data.template.priority, 'P0')
  })

  // ──  回归：老板报障「保存任务模板：缺少店铺 id」──
  // 根因：registry 曾配 auth:['store','perm'] 在 dispatch 层强制 team_id，
  // 全店模式下前端不传 team_id → 命中「缺少店铺 ID」400。修复：auth 降为 ['user'] + scope 按 teamId 推导。
  test('全局模板：不传 team_id（全店模式）保存成功且 scope=global', async () => {
    const created = await api('task.template.upsert', {
      name: '全局保洁模板',
      type: 'simple',
      cycle_type: 'daily',
      due_time: '17:00',
      target: 'fixed',
      assignee_ids: [ownerId],
      priority: 'P1',
    }, ownerToken)
    assert.equal(created.code, 0, `全店模式保存不应报「缺少店铺 ID」: ${created.msg}`)
    assert.equal(created.data.template.scope, 'global', '无 team_id 应落全局模板')
    assert.equal(created.data.template.team_id, null, '全局模板 team_id 应为空')
    assert.equal(created.data.template.priority, 'P1')

    // 平台级视图（task.template.list 不带 team_id）应能看到该全局模板
    const listed = await api('task.template.list', {}, ownerToken)
    assert.equal(listed.code, 0)
    const tps: Array<{ id: number; scope: string }> = listed.data.templates || []
    assert.ok(tps.some((t) => t.id === created.data.template_id && t.scope === 'global'), '全局模板应出现在平台级列表')
  })

  test('全局模板：无 team_id 更新走 update 分支且不串店', async () => {
    const created = await api('task.template.upsert', {
      name: '全局模板V1', type: 'simple', cycle_type: 'daily',
      target: 'fixed', assignee_ids: [ownerId], priority: 'P2',
    }, ownerToken)
    assert.equal(created.code, 0)

    const updated = await api('task.template.upsert', {
      template_id: created.data.template_id,
      name: TEST_RENAMED_GLOBAL_TEMPLATE_NAME,
      priority: 'P0',
    }, ownerToken)
    assert.equal(updated.code, 0, `全局模板更新应成功: ${updated.msg}`)
    assert.equal(updated.data.template.name, TEST_RENAMED_GLOBAL_TEMPLATE_NAME)
    assert.equal(updated.data.template.priority, 'P0')
    assert.equal(updated.data.template.scope, 'global')

    const cross = await api('task.template.upsert', {
      team_id: teamId,
      template_id: created.data.template_id,
      name: '不许改全局模板',
    }, ownerToken)
    assert.equal(cross.code, 404, '店视角不应能改全局模板')
  })

  test('全局模板越权：非 role.manage 者创建被 403 拦', async () => {
    const staffLogin = await login(`tpl_upsert_staff_${process.pid}_${Date.now()}`, '模板店员')
    const staffToken = staffLogin.data.token
    await seedMember({ teamId: teamId, userId: staffLogin.data.user_id, role: 'staff', status: 'active' })

    const denied = await api('task.template.upsert', {
      name: '店员想建全局模板', type: 'simple', cycle_type: 'daily', target: 'fixed',
    }, staffToken)
    assert.equal(denied.code, 403, `店员创建全局模板应 403: ${denied.msg}`)
  })
})

test.group('任务模板 disable · 全局模板路径（2026-09-14 回归）', (group) => {
  let teamId = 0
  let ownerToken = ''
  let ownerId = 0

  group.setup(async () => {
    const ownerLogin = await login(`tpl_disable_owner_${process.pid}_${Date.now()}`, '停用老板')
    ownerToken = ownerLogin.data.token
    ownerId = ownerLogin.data.user_id

    const team = await Teams.create({
      name: `停用测试店_${Date.now()}`, status: 'active',
    } as any)
    teamId = team.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active' })
    ownerId = await memberIdOf(ownerId, teamId)
  })

  // ──  回归：老板报障「停用任务模板 提示 缺少店铺 id」──
  // 根因（upsert 同族二犯）：registry 曾配 auth:['store','perm'] 在 dispatch 层强制 team_id，
  // 且 service disableTemplate 硬校验 tpl.team_id === teamId —— 全局模板（team_id=null）
  // 两条路都走不通。修复：对齐 upsert 同构——auth 降 ['user'] + team_id 可空 +
  // service 分支权限（空 → requireAnyPerm role.manage 且只许碰 scope=global；非空 → schedule.manage + 店归属）。
  test('全局模板：全店模式（不传 team_id）停用与恢复启用成功', async () => {
    const created = await api('task.template.upsert', {
      name: '待停用全局模板', type: 'simple', cycle_type: 'daily',
      target: 'fixed', assignee_ids: [ownerId], priority: 'P2',
    }, ownerToken)
    assert.equal(created.code, 0)

    const disabled = await api('task.template.disable', {
      template_id: created.data.template_id, enabled: false,
    }, ownerToken)
    assert.equal(disabled.code, 0, `全店模式停用不应报「缺少店铺 ID」: ${disabled.msg}`)
    assert.equal(disabled.data.enabled, false)

    // 停用态在平台级列表可见且 enabled=false（管理员视图不过滤 enabled）
    const listed = await api('task.template.list', {}, ownerToken)
    assert.equal(listed.code, 0)
    const tps: Array<{ id: number; enabled: boolean }> = listed.data.templates || []
    assert.ok(tps.some((t) => t.id === created.data.template_id && t.enabled === false), '停用后列表应反映 enabled=false')

    const reenabled = await api('task.template.disable', {
      template_id: created.data.template_id, enabled: true,
    }, ownerToken)
    assert.equal(reenabled.code, 0, '恢复启用应成功')
    assert.equal(reenabled.data.enabled, true)
  })

  test('店级模板：带 team_id 停用成功（原路径回归）', async () => {
    const created = await api('task.template.upsert', {
      team_id: teamId, name: '店级停用模板', type: 'simple', cycle_type: 'daily',
      target: 'fixed', assignee_ids: [ownerId], priority: 'P2',
    }, ownerToken)
    assert.equal(created.code, 0)

    const disabled = await api('task.template.disable', {
      team_id: teamId, template_id: created.data.template_id, enabled: false,
    }, ownerToken)
    assert.equal(disabled.code, 0, `店级模板停用应成功: ${disabled.msg}`)
    assert.equal(disabled.data.enabled, false)
  })

  test('交叉保护：带 team_id 停用全局模板 → 404（店视角不可碰全局）', async () => {
    const created = await api('task.template.upsert', {
      name: '不许店级停用的全局模板', type: 'simple', cycle_type: 'daily',
      target: 'fixed', assignee_ids: [ownerId], priority: 'P2',
    }, ownerToken)
    assert.equal(created.code, 0)

    const cross = await api('task.template.disable', {
      team_id: teamId, template_id: created.data.template_id, enabled: false,
    }, ownerToken)
    assert.equal(cross.code, 404, '店视角停用全局模板应 404（归属不匹配）')
  })

  test('越权：非 role.manage 者停用全局模板被 403 拦', async () => {
    const created = await api('task.template.upsert', {
      name: '店员停不了的全局模板', type: 'simple', cycle_type: 'daily',
      target: 'fixed', assignee_ids: [ownerId], priority: 'P2',
    }, ownerToken)
    assert.equal(created.code, 0)

    const staffLogin = await login(`tpl_disable_staff_${process.pid}_${Date.now()}`, '停用店员')
    await seedMember({ teamId: teamId, userId: staffLogin.data.user_id, role: 'staff', status: 'active' })

    const denied = await api('task.template.disable', {
      template_id: created.data.template_id, enabled: false,
    }, staffLogin.data.token)
    assert.equal(denied.code, 403, `店员停用全局模板应 403: ${denied.msg}`)
  })
})
