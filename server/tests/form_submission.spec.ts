// tests/form_submission.spec.ts — 表单引擎·填写存储集成验收
// 覆盖：attach 幂等（同 ref+slot+schema → updateOrCreate 不增行）；
//       attach 缺挂载 slot → 400；attach trx 回滚；listForRef 多 ref 批量查询。
// 隔离口径：只借本 spec 用到的槽位挂载（borrowSlotMounts 快照-归还）+ 自建行按 id 精确回收，
//       禁对 form_* 做无谓词全表 delete（连坐其它 spec 的种子挂载＝顺序耦合源）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './factory_helper.js'
import { login } from './helpers'
import { COPY_RE } from './fixtures/error-copy.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const FormSchemas = (await import('../app/models/FormSchemas.js')).default
const FormSchemaVersions = (await import('../app/models/FormSchemaVersions.js')).default
const FormMounts = (await import('../app/models/FormMounts.js')).default
const FormSubmissions = (await import('../app/models/FormSubmissions.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const TaskInstances = (await import('../app/models/TaskInstances.js')).default


const nowISO = () => new Date().toISOString()
const RULES = JSON.stringify([
  { field: 'note', title: '备注', type: 'text', required: false },
  { field: 'foo', title: 'Foo', type: 'text', required: true },
])

const { borrowSlotMounts } = await import('./form_mount_seed.js')

/** 本 spec 占用的挂载槽位：setup 按槽位快照-归还，不碰其它槽位的种子挂载。 */
const OWNED_SLOTS = ['handover_content', 'handover_checklist', 'task_complete']

test.group('表单引擎·填写存储', (group) => {
  let teamId = 0
  let ownerId = 0
  /** 本 spec 自建的 schema id（teardown 精确回收，禁全表 delete 连坐种子挂载） */
  const createdSchemaIds: number[] = []
  let giveBackMounts: Array<() => Promise<void>> = []

  group.setup(async () => {
    const owner = await login(`fs-owner-${process.pid}-${Date.now()}`, '表单测试老板')
    void (owner.data.token)
    const ownerUserId = owner.data.user_id

    const team = await Teams.create({
      name: `表单填写测试店-${process.pid}`, address: '表单路1号', status: 'active', sort_order: 0, created_by: ownerUserId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = team.id
    // 【口径】`ownerId` 全程按 **members.id** 用——业务人员列（created_by / creator_id /
    // assignee_ids / approver_id）的取值域就是成员行主键，与 ctx.auth_user 经身份域归一后
    // 落到的席位行同一域。登录返回的 users.id 只用于建店与 seedMember 的 userId 入参。
    const ownerSeat = await seedMember({ teamId: teamId, userId: ownerUserId, role: 'owner', status: 'active', joinedAt: nowISO() })
    ownerId = Number(ownerSeat.id)

    giveBackMounts = await Promise.all(OWNED_SLOTS.map((slot) => borrowSlotMounts(slot)))
  })

  group.teardown(async () => {
    // 自建行自己收：提交/挂载/快照/表单按本 spec 的 team_id 与 schema_id 精确回收。
    // 不再调 restoreFormBaseline——它靠 bootstrap 捕获的克隆基线快照，快照捕获失败时
    // （bootstrap 仅 warn）整表 delete 就成了不可逆的破坏；精确回收没有这个前置依赖。
    if (createdSchemaIds.length) {
      await FormSubmissions.query().whereIn('schema_id', createdSchemaIds).delete()
      await FormMounts.query().whereIn('schema_id', createdSchemaIds).delete()
      await FormSchemaVersions.query().whereIn('schema_id', createdSchemaIds).delete()
      await FormSchemas.query().whereIn('id', createdSchemaIds).delete()
    }
    await FormSubmissions.query().where('team_id', teamId).delete()
    for (const giveBack of giveBackMounts) await giveBack()
    giveBackMounts = []
    await TaskInstances.query().where('team_id', teamId).delete()
    await TaskTemplates.query().where('team_id', teamId).delete()
  })

  async function setupMount(slot: string) {
    const now = nowISO()
    const schema = await FormSchemas.create({
      name: `填写-${slot}-${Date.now()}`, description: null, form_rules: RULES,
      status: 'published', current_version: 1,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    createdSchemaIds.push(schema.id)
    await FormSchemaVersions.create({
      schema_id: schema.id, version: 1, name: schema.name, form_rules: RULES,
      created_by: ownerId, created_at: now,
    })
    await FormMounts.create({
      slot, ref_type: 'global', ref_id: null, ordinal: 0, schema_id: schema.id, version: 1,
      enabled: true, created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    return schema.id
  }

  test('attach 幂等：同 ref 同 slot 重复写入不产新行', async () => {
    const schemaId = await setupMount('handover_content')
    const { attach } = await import('../app/services/FormSubmissionService.js')

    const before = await FormSubmissions.query().where('schema_id', schemaId).where('team_id', teamId)
    assert.strictEqual(before.length, 0, '前置：0 条')

    const r1 = await attach({
      teamId, slot: 'handover_content', refType: 'shift_handover', refId: 9991,
      content: { foo: '第一版' }, submittedBy: ownerId,
    })
    assert.ok(r1 && r1.id, '首次 attach 应返回 submission')

    const r2 = await attach({
      teamId, slot: 'handover_content', refType: 'shift_handover', refId: 9991,
      content: { foo: '第二版' }, submittedBy: ownerId,
    })
    assert.ok(r2 && r2.id, '二次 attach 应也返回 submission')
    assert.strictEqual(r1.id, r2.id, '同 key 应 updateOrCreate → id 相同')

    const after = await FormSubmissions.query().where('schema_id', schemaId).where('team_id', teamId)
    assert.strictEqual(after.length, 1, '幂等：同 ref+slot+schema 不应产新行')

    const row = await FormSubmissions.find(r1.id)
    assert.ok(row && row.content.includes('第二版'), 'updateOrCreate 后内容应刷新为第二版')
  })

  test('attach 缺挂载 slot → 抛 400', async () => {
    await setupMount('handover_content')
    const { attach } = await import('../app/services/FormSubmissionService.js')

    let threw = false
    let caughtMsg = ''
    try {
      await attach({
        teamId, slot: 'handover_checklist', refType: 'shift_handover', refId: 9992,
        content: { foo: 'x' }, submittedBy: ownerId,
      })
    } catch (e: any) {
      threw = true
      caughtMsg = e?.message || JSON.stringify(e)
    }
    assert.ok(threw, '缺挂载 slot 应抛异常')
    assert.match(caughtMsg, COPY_RE.mount_slot_unmounted_rejected, `应提示 slot 未挂载，实际: ${caughtMsg}`)
  })

  test('attach trx 回滚：事务内 attach 后手工抛错 → 无落库', async () => {
    const schemaId = await setupMount('handover_content')
    const { attach } = await import('../app/services/FormSubmissionService.js')
    const lucidDb = (await import('@adonisjs/lucid/services/db')).default

    const before = await FormSubmissions.query().where('schema_id', schemaId).where('team_id', teamId)
    assert.strictEqual(before.length, 0, '前置：0 条')

    let threw = false
    await lucidDb.transaction(async (trx: any) => {
      await attach({
        teamId, slot: 'handover_content', refType: 'shift_handover', refId: 9993,
        content: { foo: '应被回滚' }, submittedBy: ownerId, trx,
      })
      throw new Error('inject-failure')
    }).catch(() => { threw = true })

    assert.ok(threw, '事务内抛错应被捕获')
    const after = await FormSubmissions.query().where('schema_id', schemaId).where('team_id', teamId)
    assert.strictEqual(after.length, 0, '回滚后 form_submissions 表不应有新行')
  })

  test('listForRef：同 ref 多条 submission 全部返回', async () => {
await setupMount('handover_content')
await setupMount('handover_checklist')
    const { attach, listForRef } = await import('../app/services/FormSubmissionService.js')

    await attach({
      teamId, slot: 'handover_content', refType: 'shift_handover', refId: 8888,
      content: { foo: 'A' }, submittedBy: ownerId,
    })
    await attach({
      teamId, slot: 'handover_checklist', refType: 'shift_handover', refId: 8888,
      content: { foo: 'B' }, submittedBy: ownerId,
    })
    await attach({
      teamId, slot: 'handover_content', refType: 'shift_handover', refId: 9999,
      content: { foo: 'C' }, submittedBy: ownerId,
    })

    const ref8888 = await listForRef({ teamId, refType: 'shift_handover', refIds: [8888] })
    assert.strictEqual(ref8888.length, 2, 'refId=8888 应有 2 条（两个 slot）')
    const slots8888 = ref8888.map((r: any) => r.slot).sort()
    assert.deepEqual(slots8888, ['handover_checklist', 'handover_content'])

    const both = await listForRef({ teamId, refType: 'shift_handover', refIds: [8888, 9999] })
    assert.strictEqual(both.length, 3, '两个 refIds 应有 3 条')

    const filtered = await listForRef({ teamId, refType: 'shift_handover', refIds: [8888, 9999], slot: 'handover_content' })
    assert.strictEqual(filtered.length, 2, 'slot 过滤后应有 2 条 content')
    assert.ok(filtered.every((r: any) => r.slot === 'handover_content'))
  })

  /** 建任务模板 + 实例 + task_complete 模板级挂载（与生产 template 14 同构）。 */
  async function setupTaskCompleteMount() {
    const now = nowISO()
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: `会签表单模板-${Date.now()}`, type: 'simple', cycle_type: 'daily',
      due_time: '18:00', assignee_ids: JSON.stringify([ownerId]),
      enabled: true, mode: 1, priority: 'P2', origin: 'template', scope: 'store',
      created_by: ownerId, created_at: now, updated_at: now,
    })
    const inst = await TaskInstances.create({
      team_id: teamId, template_id: tpl.id, name: '会签表单任务',
      rule_text: null, threshold: 80, description: null,
      assignee_id: ownerId, assignee_ids: JSON.stringify([ownerId]), available_at: null, due_at: null, status: 'pending',
      reject_count: 0, notified: false, completed_at: null, completed_by: JSON.stringify([]),
      mode: 1, origin: 'manual', priority: 'P2', target: 'fixed',
      creator_id: ownerId, verify_history: JSON.stringify([]),
      created_at: now, updated_at: now,
    })
    const schema = await FormSchemas.create({
      name: `task_complete-${Date.now()}`, description: null, form_rules: RULES,
      status: 'published', current_version: 1,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    createdSchemaIds.push(schema.id)
    await FormSchemaVersions.create({
      schema_id: schema.id, version: 1, name: schema.name, form_rules: RULES,
      created_by: ownerId, created_at: now,
    })
    await FormMounts.create({
      slot: 'task_complete', ref_type: 'task_template', ref_id: tpl.id, ordinal: 0,
      schema_id: schema.id, version: 1, enabled: true,
      created_by: ownerId, updated_by: null, created_at: now, updated_at: now,
    })
    return { tpl, inst, schemaId: schema.id }
  }

  test('task_instance 回退：模板级挂载经实例 template_id 可 resolve/attach', async () => {
    const { inst, schemaId } = await setupTaskCompleteMount()
    const { resolveMounts, attach, listForRef } = await import('../app/services/FormSubmissionService.js')

    // 修复前：refType=task_instance 不匹配模板级挂载 → resolved 为空 → attach 抛 400
    const mounts = await resolveMounts('task_complete', {
      teamId, refType: 'task_instance', refId: inst.id,
    })
    assert.strictEqual(mounts.length, 1, 'task_instance 应回退查到模板级挂载')
    assert.strictEqual(mounts[0]!.mount.schema_id, schemaId)

    const sub = await attach({
      teamId, slot: 'task_complete', refType: 'task_instance', refId: inst.id,
      content: { foo: '实例级提交' }, submittedBy: ownerId,
    })
    assert.ok(sub && sub.id, 'attach 应成功落库（不再 400）')

    const rows = await listForRef({
      teamId, refType: 'task_instance', refIds: [inst.id], slot: 'task_complete',
    })
    assert.strictEqual(rows.length, 1, '实例级应查到 1 条提交')
    assert.ok(rows[0]!.content.includes('实例级提交'))
  })

  test('会签多份：同实例不同负责人各存一份，同人重复提交更新自己的', async () => {
    const { inst } = await setupTaskCompleteMount()
    const other = await login(`fs-other-${process.pid}-${Date.now()}`, '会签同事')
    // `form_submissions.submitted_by` 的外键指向 **members(id)**：会签同事须先落本店席位，
    //   再把**席位主键**传进去。直接传 users.id 只在两侧自增序列同号时不炸（全量跑必撞 FK）。
    const otherSeat = await seedMember({
      teamId, userId: other.data.user_id, role: 'staff', status: 'active', joinedAt: nowISO(),
    })
    const otherId = Number(otherSeat.id)
    const { attach, listForRef } = await import('../app/services/FormSubmissionService.js')

    await attach({
      teamId, slot: 'task_complete', refType: 'task_instance', refId: inst.id,
      content: { foo: '老板填写' }, submittedBy: ownerId,
    })
    await attach({
      teamId, slot: 'task_complete', refType: 'task_instance', refId: inst.id,
      content: { foo: '同事填写' }, submittedBy: otherId,
    })

    let rows = await listForRef({
      teamId, refType: 'task_instance', refIds: [inst.id], slot: 'task_complete',
    })
    assert.strictEqual(rows.length, 2, '会签两位负责人应各存一份')
    const byUser = new Map(rows.map((r: any) => [r.submitted_by, r.content]))
    assert.ok(byUser.get(ownerId)?.includes('老板填写'))
    assert.ok(byUser.get(otherId)?.includes('同事填写'))

    // 同人重复提交（重启后重做）→ 更新自己那份，不新增
    await attach({
      teamId, slot: 'task_complete', refType: 'task_instance', refId: inst.id,
      content: { foo: '老板重做' }, submittedBy: ownerId,
    })
    rows = await listForRef({
      teamId, refType: 'task_instance', refIds: [inst.id], slot: 'task_complete',
    })
    assert.strictEqual(rows.length, 2, '同人重复提交不应新增行')
    const ownerRow = rows.find((r: any) => r.submitted_by === ownerId)
    assert.ok(ownerRow?.content.includes('老板重做'), '老板那份应更新为新内容')
    const otherRow = rows.find((r: any) => r.submitted_by === otherId)
    assert.ok(otherRow?.content.includes('同事填写'), '同事那份不受影响')
  })
})
