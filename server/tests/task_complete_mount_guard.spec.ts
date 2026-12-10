// tests/task_complete_mount_guard.spec.ts — task_complete 挂载守卫（D4 改写）
//
// 前身 tests/task_ai_check_guard.spec.ts：判据挂在 `task_templates.ai_check` 列——
//   ① 详情页读实例字段恒 undefined → getInstanceDetail 需从模板补 ai_check 进实例响应；
//   ② completeInstance 对 ai_check 模板拒绝，拍照核验唯一入口 = task.submit。
//
//   判据换锚为「模板是否存在 `task_complete` 挂载」——核验与否由挂载决定，不再读模板列：
//   ② 有 task_complete 挂载 → completeInstance 拒绝，表单核验唯一入口仍是 task.submit；
//   ③ 无挂载 → simple 直通 verified（complete 与 submit 双通路，守卫不误伤）。
//
// 注：`task_instances.rule_text` / `threshold` 是**实例快照列**（上游方案 §3.5 明确保留），
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './bootstrap.js'
import './factory_helper.js'
// OD-12-C 批 5-I：文案面取自单源（app 侧那句全串更长，原判据只认「表单」二字），code 面改断 `ERROR_CODES`（禁写数字字面量）
import { COPY } from './fixtures/error-copy.js'
import { ERROR_CODES } from '../app/services/util.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const Users = (await import('../app/models/Users.js')).default
const FormSchemas = (await import('../app/models/FormSchemas.js')).default
const FormSchemaVersions = (await import('../app/models/FormSchemaVersions.js')).default
const FormMounts = (await import('../app/models/FormMounts.js')).default
const { borrowSlotMounts } = await import('./form_mount_seed.js')
const { getInstanceDetail, completeInstance, submitInstance } = await import('../app/services/TaskService.js')
import { seedMember, memberIdOf } from './fixtures/member-seed.js'

const TS = () => new Date().toISOString()

/** 模板基座： D4 起 checkpoints/ai_check/rule_text/threshold 四列已退役，不再落库。 */
function tplBase(teamId: number, createdBy: number, name: string) {
  return {
    team_id: teamId, name, type: 'simple', cycle_type: 'daily', due_time: '17:00',
    target: 'fixed', scope: 'store',
    deadline_hours: 4, advance_days: 0, enabled: true, mode: 2,
    priority: 'P2', origin: 'template', created_by: createdBy, created_at: TS(), updated_at: TS(),
  } as any
}

function instBase(teamId: number, templateId: number | null, assigneeId: number, name: string) {
  return {
    team_id: teamId, name, status: 'pending', mode: 2, template_id: templateId,
    assignee_id: assigneeId, assignee_ids: JSON.stringify([assigneeId]), origin: 'manual',
    priority: 'P2', reject_count: 0, early_completed: false, created_at: TS(), updated_at: TS(),
  } as any
}

const RULES = JSON.stringify([
  { field: 'note', title: '备注', type: 'text', required: false },
  { field: 'foo', title: 'Foo', type: 'text', required: true },
])

test.group('task_complete 挂载守卫（挂载决定核验 + complete 入口唯一）', (group) => {
  let teamId = 0
  let ownerId = 0
  let staffId = 0
  let instMountedId = 0
  let instPlainCompleteId = 0
  let instPlainSubmitId = 0
  // 借占 task_complete 的种子挂载（migration 112/131 系灌入）；teardown 原样归还
  let giveBackMounts: () => Promise<void> = async () => {}

  group.setup(async () => {
    const { TeamFactory, UserFactory } = await import('./factory_helper.js')
    const team = await TeamFactory.create()
    teamId = team.id
    const owner = await UserFactory.create()
    ownerId = owner.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active' })
    ownerId = await memberIdOf(ownerId, teamId)
    const staff = await UserFactory.create()
    staffId = staff.id
    await seedMember({ teamId: teamId, userId: staffId, role: 'staff', status: 'active' })

    // 隔离：其他 spec（form_mount / form_submission）会整表清挂载或留下 global 默认，
    // 本组只关心 task_complete，先借干净再自建（归还时把 seed 行放回，不连坐后面的 spec）。
    giveBackMounts = await borrowSlotMounts('task_complete')
    const tplMounted = await TaskTemplates.create(tplBase(teamId, ownerId, '挂表单巡店模板'))
    const tplPlain = await TaskTemplates.create(tplBase(teamId, ownerId, '普通巡店模板'))

    // 模板级 task_complete 挂载（与生产 inspection 模板同构）
    const now = TS()
    const schema = await FormSchemas.create({
      name: `task_complete-guard-${Date.now()}`, description: null, form_rules: RULES,
      status: 'published', current_version: 1,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    } as any)
    await FormSchemaVersions.create({
      schema_id: schema.id, version: 1, name: schema.name, form_rules: RULES,
      created_by: ownerId, created_at: now,
    } as any)
    await FormMounts.create({
      slot: 'task_complete', ref_type: 'task_template', ref_id: tplMounted.id, ordinal: 0,
      schema_id: schema.id, version: 1, enabled: true,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    } as any)

    instMountedId = Number((await TaskInstances.create(
      instBase(teamId, Number(tplMounted.id), staffId, '需表单核验任务'),
    )).id)
    instPlainCompleteId = Number((await TaskInstances.create(
      instBase(teamId, Number(tplPlain.id), staffId, '普通任务-走 complete'),
    )).id)
    instPlainSubmitId = Number((await TaskInstances.create(
      instBase(teamId, Number(tplPlain.id), staffId, '普通任务-走 submit'),
    )).id)
  })

  group.teardown(async () => {
    // FK 顺序：task_instances 引用 task_templates，先删实例
    await giveBackMounts()
    // form_schema_versions.created_by / form_schemas.created_by → users：删用户前须先清本组建的 schema 与版本
    await FormSchemaVersions.query().whereIn('created_by', [ownerId, staffId]).delete()
    await FormSchemas.query().whereIn('created_by', [ownerId, staffId]).delete()
    await TaskInstances.query().where('team_id', teamId).delete()
    await TaskTemplates.query().where('team_id', teamId).delete()
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
    await Users.query().whereIn('id', [ownerId, staffId]).delete()
  })

  const actor = () => ({ id: staffId, openid: `mount-guard-${staffId}` }) as any

  test('① detail 响应不再下发 ai_check/checkpoints，改带 handovers 键', async () => {
    const r: any = await getInstanceDetail(teamId, instMountedId, actor())
    assert.ok(r.instance, '响应应在 instance 键下')
    assert.ok(!('ai_check' in r.instance), 'ai_check 已随模板列退役，实例详情不得再下发（核验区改由挂载 resolve）')
    assert.ok(!('checkpoints' in r), 'detail 响应顶层不得再有 checkpoints 键')
    assert.ok('handovers' in r, 'detail 响应应带 handovers 键（交接班会签逐份回显位）')
    assert.deepEqual(r.handovers, [], '本实例无交接回链行 → handovers 为空数组（前端整块不渲染）')
  })

  test('② 有 task_complete 挂载 → task.complete 拒绝 400 且状态不变（入口唯一）', async () => {
    await assert.rejects(
      () => completeInstance(teamId, instMountedId, actor()),
      (e: any) => e.code === ERROR_CODES.badRequest && COPY.task_complete_need_form.test(e.message),
      '应 400 并提示改走表单提交入口',
    )
    const after = await TaskInstances.find(instMountedId)
    assert.equal(after!.status, 'pending', '状态不得被 complete 改写')
    assert.equal(after!.completed_at, null, 'completed_at 不得被写')
  })

  test('③ 无挂载任务 complete 通路不受影响（守卫不误伤）', async () => {
    const r: any = await completeInstance(teamId, instPlainCompleteId, actor())
    assert.equal(r.status, 'verified', '无挂载普通任务正常完成')
    assert.ok(r.completed_at, 'completed_at 落库')
    const after = await TaskInstances.find(instPlainCompleteId)
    assert.equal(after!.status, 'verified')
  })

  test('④ 无挂载任务经 task.submit → simple 直通 verified，响应不含 ai_check', async () => {
    const r: any = await submitInstance(teamId, instPlainSubmitId, {}, actor())
    assert.equal(r.status, 'verified', '无 task_complete 挂载 → 跳过核验直接 verified')
    assert.ok(!('ai_check' in r), 'submit 响应不得再回 ai_check（旧列已退役）')
    const after = await TaskInstances.find(instPlainSubmitId)
    assert.equal(after!.status, 'verified')
    assert.ok(after!.completed_at, 'verified 应落 completed_at')
  })
})
