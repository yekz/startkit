// tests/p2_audit_bypass_guards.spec.ts — 审计绕过与吞校验红线（审计批二 N-06）
// 缺陷全文、根因与裁定：docs/方案/-系统缺陷审计批二修复方案.md（主表见 -系统缺陷审计-新增缺陷批次）
//
//   N-06 提交时 attach 整段 catch 吞掉表单校验 400 → 用户看到「已提交」，记录根本没落库
//

import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './bootstrap.js'
import mysql from 'mysql2/promise'
import { getTestDbConfig } from './helpers'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const Users = (await import('../app/models/Users.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const FormSchemas = (await import('../app/models/FormSchemas.js')).default
const FormSchemaVersions = (await import('../app/models/FormSchemaVersions.js')).default
const FormMounts = (await import('../app/models/FormMounts.js')).default
const FormSubmissions = (await import('../app/models/FormSubmissions.js')).default

const { submitInstance } = await import('../app/services/TaskService.js')
import { seedMember } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()
const MYSQL_CFG = getTestDbConfig()

const RULES2 = JSON.stringify([{ field: 'foo', title: '字段Foo', type: 'text', required: true }])

test.group('N-06 submitInstance 校验错上抛 / 系统错放行（红线）', (group) => {
  let teamId = 0
  /** users.id（建店列 / 清理用） */
  let ownerUserId = 0
  let staffUserId = 0
  /** members.id（业务人员列 / actor 用）——与 users.id 不同源，禁混用 */
  let ownerSeatId = 0
  let staffSeatId = 0
  let tplMountedId = 0
  let schemaId = 0
  let mountId = 0
  const instIds: number[] = []

  function instBase(assigneeId: number, name: string) {
    return {
      team_id: teamId, name, status: 'pending', mode: 2, template_id: tplMountedId,
      assignee_id: assigneeId, assignee_ids: JSON.stringify([assigneeId]), origin: 'manual',
      priority: 'P2', reject_count: 0, early_completed: false, created_at: nowISO(), updated_at: nowISO(),
    } as any
  }

  group.setup(async () => {
    const owner = await Users.create({ openid: `n06o_${Date.now()}`, nickname: 'N06老板', display_name: 'N06老板' } as any)
    const staff = await Users.create({ openid: `n06s_${Date.now()}`, nickname: 'N06店员', display_name: 'N06店员' } as any)
    ownerUserId = owner.id; staffUserId = staff.id
    const team = await Teams.create({
      name: `N06店-${Date.now()}`, address: 'x', status: 'active', sort_order: 0, created_by: ownerUserId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    teamId = team.id
    ownerSeatId = Number((await seedMember({ teamId: teamId, userId: ownerUserId, role: 'owner', status: 'active', joinedAt: nowISO() })).id)
    // 店员席位主键即 actor 身份域：旧写法把 `staffId` 留在 users.id，`submitted_by` 写入时撞
    // `form_submissions_submitted_by_foreign`（→ members），异常又被 attach 的 catch 吞掉，
    // 表现为「提交成功但不落表单行」的假绿。
    staffSeatId = Number((await seedMember({ teamId: teamId, userId: staffUserId, role: 'staff', status: 'active', joinedAt: nowISO() })).id)

    const tpl = await TaskTemplates.create({
      team_id: teamId, name: 'N06挂表单模板', type: 'simple', cycle_type: 'daily', due_time: '17:00',
      target: 'fixed', scope: 'store', deadline_hours: 4, advance_days: 0, enabled: true, mode: 2,
      priority: 'P2', origin: 'template', created_by: ownerSeatId, created_at: nowISO(), updated_at: nowISO(),
    } as any)
    tplMountedId = tpl.id
    const now = nowISO()
    const schema = await FormSchemas.create({
      name: `n06-schema-${Date.now()}`, description: null, form_rules: RULES2,
      status: 'published', current_version: 1,
      created_by: ownerSeatId, updated_by: null, created_at: now, updated_at: now,
    } as any)
    schemaId = schema.id
    await FormSchemaVersions.create({
      schema_id: schema.id, version: 1, name: schema.name, form_rules: RULES2,
      created_by: ownerSeatId, created_at: now,
    } as any)
    const mount = await FormMounts.create({
      slot: 'task_complete', ref_type: 'task_template', ref_id: tplMountedId, ordinal: 0,
      schema_id: schema.id, version: 1, enabled: true,
      created_by: ownerSeatId, updated_by: null, created_at: now, updated_at: now,
    } as any)
    mountId = mount.id
  })

  group.teardown(async () => {
    if (instIds.length) {
      await FormSubmissions.query().where('ref_type', 'task_instance').whereIn('ref_id', instIds).delete()
      await TaskInstances.query().whereIn('id', instIds).delete()
    }
    await FormMounts.query().where('id', mountId).delete()
    await FormSchemaVersions.query().where('schema_id', schemaId).delete()
    await FormSchemas.query().where('id', schemaId).delete()
    await TaskTemplates.query().where('id', tplMountedId).delete()
    await Members.query().whereIn('id', [ownerSeatId, staffSeatId]).delete()
    await Teams.query().where('id', teamId).delete()
    await Users.query().whereIn('id', [ownerUserId, staffUserId]).delete()
  })

  const actor = () => ({ id: staffSeatId, openid: `n06-${staffSeatId}` }) as any

  test('必填缺失提交 → 400 上抛且任务不落「已提交」（吞异常即缺陷）', async () => {
    const inst = await TaskInstances.create(instBase(staffSeatId, 'N06缺必填'))
    instIds.push(inst.id)

    await assert.rejects(
      () => submitInstance(teamId, inst.id, { form_content: {} }, actor()),
      (e: any) => e.code === 400 && /字段Foo|必填/.test(e.message),
      '必填校验失败必须以 400 抛给调用方（携带字段文案）',
    )
    const after = await TaskInstances.find(inst.id)
    assert.equal(after!.status, 'pending', '校验失败不得把任务推进为 submitted')
    const sub = await FormSubmissions.query()
      .where('ref_type', 'task_instance').where('ref_id', inst.id).first()
    assert.ok(!sub, '校验失败不得留下表单行')
  })

  test('对照：内容合法 → 正常提交落表单行', async () => {
    const inst = await TaskInstances.create(instBase(staffSeatId, 'N06合法提交'))
    instIds.push(inst.id)
    const r: any = await submitInstance(teamId, inst.id, { form_content: { foo: '填好了' } }, actor())
    assert.ok(['submitted', 'verified', 'rejected'].includes(r.status), `提交应进入核验流，实际 ${r.status}`)
    const sub = await FormSubmissions.query()
      .where('ref_type', 'task_instance').where('ref_id', inst.id).first()
    assert.ok(sub, '合法提交必须落表单行')
  })

  test('对照：系统级异常（表单落库注入故障）仍宽松放行不误伤提交', async () => {
    const inst = await TaskInstances.create(instBase(staffSeatId, 'N06注入故障'))
    instIds.push(inst.id)
    const conn = await mysql.createConnection(MYSQL_CFG)
    try {
      await conn.query(`CREATE TRIGGER trg_n06_form_fail BEFORE INSERT ON form_submissions
        FOR EACH ROW BEGIN SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'inject'; END`)
      const r: any = await submitInstance(teamId, inst.id, { form_content: { foo: '照样提' } }, actor())
      assert.ok(r.status, '非校验类异常不得翻转成 400——维持落日志放行、提交可用的既有语义')
    } finally {
      await conn.query('DROP TRIGGER IF EXISTS trg_n06_form_fail').catch(() => {})
      await conn.end()
    }
  })
})
