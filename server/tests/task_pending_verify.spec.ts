// tests/task_pending_verify.spec.ts — 待核验（submitted）口径 × 会签签署 × 待核验通知
//
// 来源：生产实测 task_instances id=280「每周大扫除」（team 5，mode=1 会签，
//   assignee_ids=[9,8]）。两位负责人各自提交（表单无 AI 字段 → ai_status null → 「转人工核验」），
//   老板在后台人工核验通过 → status=verified、completed_at 落值，但 completed_by 恒 NULL
//   ⇒ 前端会签进度恒 0/2。根因两条腿：
//     ① 表单路径只在 AI 核验通过时才记签署（`if (status === 'verified')` 分支）；
//     ② manualVerifyInstance 通过时只写 status/completed_at，从不写 completed_by。
//
//
//   甲「提交即签署，核验不通过打回未签署」——提交被受理（转人工核验 submitted / AI 通过 verified）
//     即记提交人签署；AI 不通过（rejected/escalated）不记；人工驳回整单清空签署（全部负责人重交）。
//   乙 任务停在 submitted 时 emit task:pending_verify → 通知本店核验人（owner∪manager，排除提交人）。
//
// 加裁（无 aiCheck 字段免核验）：表单**没有** aiCheck 字段 ⇒ 提交直接 verified、
//   不走核验流程、不发待核验通知。故本 spec 的「待核验（submitted）+ 通知」语义现在只有
//   **挂载了 aiCheck 字段**才成立。本档用 task_complete 挂载一枚 image+aiCheck 字段，并以
//   installAiStub（外呼 400 → fallback）把核验确定性降级成 skipped ⇒ 任务落 submitted（转人工核验），
//   钉死以上语义。判据单源＝TaskService 里 hasAiFields 谓词（type==='image' && aiCheck.enabled）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './factory_helper.js'
import { borrowSlotMounts } from './form_mount_seed.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const Users = (await import('../app/models/Users.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const FormSchemas = (await import('../app/models/FormSchemas.js')).default
const FormSchemaVersions = (await import('../app/models/FormSchemaVersions.js')).default
const FormMounts = (await import('../app/models/FormMounts.js')).default
const FormSubmissions = (await import('../app/models/FormSubmissions.js')).default
const Notifications = (await import('../app/models/Notifications.js')).default
const ErrorLog = (await import('../app/models/ErrorLog.js')).default
const { submitInstance, manualVerifyInstance } = await import('../app/services/TaskService.js')
const { saveUploadBuffer } = await import('../app/services/upload.js')
import { seedMember, memberIdOf } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()

/** 1×1 baseline JPEG：核验出口读得到字节才会真发请求（假路径在出口收口＝探针永不触发＝用例假绿）。 */
const JPEG_BYTES = Buffer.from(
  '/9j/4AAQSkZJRgABAQEAYABgAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==',
  'base64',
)

/** 外呼桩：命中 /chat/completions 即回 400 ⇒ inspectImages fallback ⇒ aiStatus='skipped' ⇒ 转人工核验（submitted），且不出真网。 */
function installAiStub400(): () => void {
  const orig = globalThis.fetch
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input)
    if (!url.includes('/chat/completions')) return orig(input as any, init)
    return new Response('{"error":{"message":"InvalidParameter"}}', { status: 400 })
  }) as any
  return () => {
    globalThis.fetch = orig
  }
}

// 表单挂一枚 image + aiCheck 字段：有 aiCheck ⇒ hasAiFields=true ⇒ 走核验流程；
// 外呼降级（installAiStub400）⇒ ai_status='skipped' ⇒ 任务停 submitted（转人工核验）。
const RULES = JSON.stringify([
  {
    field: 'scene', title: '现场照片', type: 'image', required: false, maxCount: 3,
    aiCheck: { enabled: true, ruleText: '照片须为团队现场', threshold: 0.5 },
  },
])

test.group('待核验口径 × 会签签署 × 待核验通知', (group) => {
  let teamId = 0
  let ownerId = 0
  let mgrId = 0
  let staffAId = 0
  let staffBId = 0
  let tplId = 0
  let schemaId = 0
  const instIds: number[] = []
  let giveBackMounts: () => Promise<void> = async () => {}
  let sceneRel = ''
  let restoreFetch: () => void = () => {}

  // 每次提交带同一枚现场照片（外呼被桩打回 400 ⇒ 降级 skipped ⇒ 停 submitted）
  const content = () => ({ form_content: { scene: [`/uploads/${sceneRel}`] } })

  const actor = (id: number) => ({ id, openid: `pv_${id}` }) as any

  function instBase(assigneeIds: number[], name: string) {
    return {
      team_id: teamId, name, status: 'pending', mode: 1, template_id: tplId,
      assignee_id: assigneeIds[0], assignee_ids: JSON.stringify(assigneeIds), origin: 'manual',
      priority: 'P2', reject_count: 0, early_completed: false, notified: false,
      completed_by: JSON.stringify([]), verify_history: JSON.stringify([]), creator_id: ownerId,
      deleted_at: null, created_at: nowISO(), updated_at: nowISO(),
    } as any
  }

  async function makeInstance(assigneeIds: number[], name: string): Promise<number> {
    const inst = await TaskInstances.create(instBase(assigneeIds, name))
    instIds.push(Number(inst.id))
    return Number(inst.id)
  }

  const signed = async (instId: number) =>
    JSON.parse((await TaskInstances.find(instId))?.completed_by ?? '[]').map(Number)

  group.setup(async () => {
    process.env.QWEN_API_KEY = process.env.QWEN_API_KEY || 'spec-pv-key'
    sceneRel = await saveUploadBuffer(JPEG_BYTES, 'photos', '.jpg')
    const mk = async (nick: string) =>
      (await Users.create({ openid: `pv_${nick}_${Date.now()}_${Math.random()}`, nickname: nick, display_name: nick } as any)).id
    ownerId = await mk('核验老板')
    mgrId = await mk('核验店长')
    staffAId = await mk('提交甲')
    staffBId = await mk('提交乙')

    const team = await Teams.create({
      name: `待核验测试店-${process.pid}-${Date.now()}`, address: '待核验路1号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    teamId = team.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = await memberIdOf(ownerId, teamId)
    await seedMember({ teamId: teamId, userId: mgrId, role: 'manager', status: 'active', joinedAt: nowISO() })
    await seedMember({ teamId: teamId, userId: staffAId, role: 'staff', status: 'active', joinedAt: nowISO() })
    await seedMember({ teamId: teamId, userId: staffBId, role: 'staff', status: 'active', joinedAt: nowISO() })
    // 人员列（assignee_ids / approver_id / created_by）取值域＝members.id；token 已在 mk() 里取好
    mgrId = await memberIdOf(mgrId, teamId)
    staffAId = await memberIdOf(staffAId, teamId)
    staffBId = await memberIdOf(staffBId, teamId)

    // 借干净 task_complete 槽：保证 resolved[0] 唯一（其余 spec 会整槽清挂载，归还时原样放回）
    giveBackMounts = await borrowSlotMounts('task_complete')

    const tpl = await TaskTemplates.create({
      team_id: teamId, name: `待核验模板-${Date.now()}`, type: 'simple', cycle_type: 'daily',
      due_time: '17:00', target: 'fixed', scope: 'store', deadline_hours: 4, advance_days: 0,
      enabled: true, mode: 1, priority: 'P2', origin: 'template', created_by: ownerId,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    tplId = Number(tpl.id)

    const now = nowISO()
    const schema = await FormSchemas.create({
      name: `pv-schema-${Date.now()}`, description: null, form_rules: RULES,
      status: 'published', current_version: 1,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    } as any)
    schemaId = Number(schema.id)
    await FormSchemaVersions.create({
      schema_id: schemaId, version: 1, name: schema.name, form_rules: RULES,
      created_by: ownerId, created_at: now,
    } as any)
    await FormMounts.create({
      slot: 'task_complete', ref_type: 'task_template', ref_id: tplId, ordinal: 0,
      schema_id: schemaId, version: 1, enabled: true,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    } as any)
  })

  // 每例前置装外呼桩（400 降级）⇒ 提交确定性落 submitted（转人工核验），且不出真网
  group.each.setup(() => {
    restoreFetch = installAiStub400()
  })
  group.each.teardown(() => restoreFetch())

  group.teardown(async () => {
    await giveBackMounts()
    await ErrorLog.query().where('action', 'ai.check.scene').delete()
    if (instIds.length) {
      await FormSubmissions.query().where('ref_type', 'task_instance').whereIn('ref_id', instIds).delete()
      await TaskInstances.query().whereIn('id', instIds).delete()
    }
    await FormMounts.query().where('ref_id', tplId).delete()
    await FormSchemaVersions.query().where('schema_id', schemaId).delete()
    await FormSchemas.query().where('id', schemaId).delete()
    await TaskTemplates.query().where('id', tplId).delete()
    await Notifications.query().whereIn('user_id', [ownerId, mgrId, staffAId, staffBId]).delete()
    await Members.query().where('team_id', teamId).delete()
// error_log 留痕走 fire-and-forget 落库（recordServerException 不 await），4 片合跑高负载下
    // 那笔 INSERT 可能晚于上面那次清理 ⇒ 删店被 error_log_team_id_foreign 挡（Japa「全过却 rc=1」竞态）。删店前再清一次。
    await ErrorLog.query().where('action', 'ai.check.scene').delete()
    await Teams.query().where('id', teamId).delete()
    await Users.query().whereIn('id', [ownerId, mgrId, staffAId, staffBId]).delete()
  })

  test('① 会签 + 表单：提交被受理即记签署，任务停 submitted（不再恒空）', async () => {
    const instId = await makeInstance([staffAId, staffBId], '会签-提交即签署')
    const r: any = await submitInstance(teamId, instId, content(), actor(staffAId))
    assert.equal(r.status, 'submitted', 'AI 降级 ⇒ 停待核验（转人工核验）')
    const after = await TaskInstances.find(instId)
    assert.equal(after!.completed_at, null, '待核验期间不得写 completed_at')
    assert.deepEqual(await signed(instId), [staffAId], '提交即签署：completed_by 必须含提交人（曾经恒空）')
    // D4 换锚后的降级留痕判据字段：外呼桩回 400 ⇒ 本份提交行 ai_status='skipped'（转人工，不是 failed）
    const sub1 = await FormSubmissions.query()
      .where('ref_type', 'task_instance').where('ref_id', instId).where('submitted_by', staffAId).first()
    assert.equal(sub1!.ai_status, 'skipped', "AI 故障须落 ai_status='skipped'，不得静默判失败")
  })

  test('② 会签 + 表单：待核验期间本人重交放行，签署不重复计', async () => {
    const instId = await makeInstance([staffAId, staffBId], '会签-待核验重交')
    await submitInstance(teamId, instId, content(), actor(staffAId))
    const r: any = await submitInstance(teamId, instId, content(), actor(staffAId))
    assert.equal(r.status, 'submitted', '待核验期间重交不得被 409 挡死')
    assert.deepEqual(await signed(instId), [staffAId], '签署按人去重，重交不重复计')
    // upsert 语义（team, slot, ref_type, ref_id, schema_id, submitted_by）：同人恒一行
    const subs = await FormSubmissions.query()
      .where('ref_type', 'task_instance').where('ref_id', instId).where('submitted_by', staffAId)
    assert.ok(subs.length <= 1, '同人重复提交应覆盖本人那一行，不堆多行')
  })

  test('③ 会签 + 表单：全员提交后仍停 submitted，人工核验通过才 verified', async () => {
    const instId = await makeInstance([staffAId, staffBId], '会签-全员提交后核验')
    await submitInstance(teamId, instId, content(), actor(staffAId))
    const r: any = await submitInstance(teamId, instId, content(), actor(staffBId))
    assert.equal(r.status, 'submitted', '表单挂载下签署齐 ≠ 完成，仍须人工核验')
    assert.deepEqual((await signed(instId)).sort(), [staffAId, staffBId].sort(), 'completed_by 应含两位提交人')
    // 会签两位各一份提交行，ai_status 各自降级留痕（aiCheck.enabled 字段挂载 ⇒ 必走外呼）
    const sub3 = await FormSubmissions.query()
      .where('ref_type', 'task_instance').where('ref_id', instId).where('submitted_by', staffBId).first()
    assert.equal(sub3!.ai_status, 'skipped', "核验路径下 AI 降级须逐份留痕 ai_status='skipped'")

    await manualVerifyInstance(teamId, instId, true, '人工核验通过', actor(ownerId))
    const after = await TaskInstances.find(instId)
    assert.equal(after!.status, 'verified', '人工核验通过 → verified')
    assert.ok(after!.completed_at, '人工核验通过应落 completed_at')
    assert.deepEqual((await signed(instId)).sort(), [staffAId, staffBId].sort(), '通过不清签署（会签进度须显示已完成）')
  })

  test('④ 会签 + 表单：人工驳回整单清空签署（打回未签署），负责人可重交', async () => {
    const instId = await makeInstance([staffAId, staffBId], '会签-驳回清签署')
    await submitInstance(teamId, instId, content(), actor(staffAId))
    await submitInstance(teamId, instId, content(), actor(staffBId))
    assert.deepEqual((await signed(instId)).sort(), [staffAId, staffBId].sort(), '前置：两人均已签署')

    const r: any = await manualVerifyInstance(teamId, instId, false, '人工核验驳回', actor(ownerId))
    assert.equal(r.status, 'rejected', '驳回 → rejected')
    const after = await TaskInstances.find(instId)
    assert.equal(after!.completed_at, null, '驳回须清 completed_at')
    assert.deepEqual(await signed(instId), [], '驳回 = 整单打回未签署，completed_by 必须清空')

    // 清空同时解除重复签署拦截，否则重交恒 409（打回了却没法重做）
    const again: any = await submitInstance(teamId, instId, content(), actor(staffAId))
    assert.equal(again.status, 'submitted', '驳回后本人可重交')
    assert.deepEqual(await signed(instId), [staffAId], '重交重新记签署')
  })

  test('⑤ 提交停 submitted → 落 task_pending_verify 通知给核验人（排除提交人）', async () => {
    const instId = await makeInstance([mgrId, staffBId], '待核验通知-店长提交')
    await submitInstance(teamId, instId, content(), actor(mgrId))

    // 只认本实例的通知（同组前几条用例也会给 owner/mgr 落同类通知，按 page 里的 instance_id 收窄）
    const all = await Notifications.query()
      .where('notify_type', 'task_pending_verify').whereIn('user_id', [ownerId, mgrId, staffAId, staffBId]).exec()
    const rows = all.filter((r) => String(r.page || '').includes(`instance_id=${instId}`))
    const byUser = new Set(rows.map((r) => Number(r.user_id)))
    assert.ok(byUser.has(ownerId), 'owner（核验人）必须收到待核验通知')
    assert.ok(!byUser.has(mgrId), '提交人本人（manager）不得收到自己那份的核验通知')
    assert.ok(!byUser.has(staffBId), '非核验人（staff）不得收到待核验通知')
    const row = rows.find((r) => Number(r.user_id) === ownerId)
    assert.equal(String(row!.page), `pages/task-detail/index?instance_id=${instId}&team_id=${teamId}`,
      '通知落地页须指向该任务详情（带 team_id）')
  })

  test('⑥ 会签未签满：本份提交只记本人签署，任务不置 verified', async () => {
    const instId = await makeInstance([staffAId, staffBId], '会签-单人提交')
    const r: any = await submitInstance(teamId, instId, content(), actor(staffAId))
    assert.equal(r.status, 'submitted', '会签未签满不得置 verified')
    const after = await TaskInstances.find(instId)
    assert.equal(after!.status, 'submitted')
    assert.equal(after!.completed_at, null, '会签未签满 completed_at 必须为 null')
    assert.deepEqual(await signed(instId), [staffAId], '只记本人签署')
  })
})
