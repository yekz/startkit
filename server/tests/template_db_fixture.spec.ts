// tests/template_db_fixture.spec.ts — 测试库夹具不变量：克隆库不得带「指向不存在模板」的挂载
//
// 为什么要这一档（本批红根因）：`form_mounts` 在 KEEP_TABLES 内、种子挂载随模板库连主键 id 一起
//   克隆进测试库；`task_templates` 不在 KEEP，测试库该表 0 行且 AUTO_INCREMENT 重置为 1。
//   于是种子挂载的 `ref_id`（如 task_complete 的 ref_id=14）在测试库里查无此行，而本轮 spec 自建的
//   模板从 1 起逐号占用同一批 id——`resolveMounts` 按 `ref_type + ref_id` 精确匹配，撞号即把
//   「本无挂载」的模板解析成带核验表单，`task.submit` 走 attach 腿报必填 400。
//   症状随前置 spec 建模板的条数漂移、单跑必绿（实测于 task_countersign_submit ④）。
//   修根＝`template_schema.pruneDanglingTemplateMounts`（克隆收口时摘悬空行），本 spec 钉住不变量。
//
// 钉住三件事：
//  ① 现查＝测试库内不存在 ref_type='task_template' 且目标模板行缺失的挂载行；
//  ② 行为＝本轮自建的无挂载模板走 resolveMounts('task_complete') 解析出零挂载（simple 腿的判据）；
//  ③ 假守卫自证＝喂一枚悬空挂载行，① 的谓词必须抓到（抓不到即本 spec 是哑测），随即精确回收。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import db from '@adonisjs/lucid/services/db'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const Users = (await import('../app/models/Users.js')).default
const TaskTemplates = (await import('../app/models/TaskTemplates.js')).default
const FormMounts = (await import('../app/models/FormMounts.js')).default
const { resolveMounts } = await import('../app/services/FormSubmissionService.js')
import { seedMember, memberIdOf } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()

/** 悬空判据（与 template_schema.pruneDanglingTemplateMounts 的 DELETE 谓词同口径，本库内跑） */
const DANGLING_SQL = `SELECT id FROM form_mounts
  WHERE ref_type = 'task_template' AND ref_id NOT IN (SELECT id FROM task_templates)`

test.group('测试库夹具 · 悬空挂载不变量', (group) => {
  const createdTeamIds: number[] = []
  const createdTplIds: number[] = []
  const createdUserIds: number[] = []
  const createdMountIds: number[] = []
  const createdSchemaIds: number[] = []
  let teamId = 0
  /** 本组自建席位的 members.id（业务人员列 / created_by 的取值域） */
  let seatId = 0

  group.setup(async () => {
    const team = await Teams.create({
      name: `夹具守卫店-${process.pid}-${Date.now()}`, address: '夹具路1号', status: 'active', sort_order: 0, created_by: 1, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    teamId = team.id
    createdTeamIds.push(teamId)
    const u = await Users.create({ openid: `fix_${Date.now()}`, nickname: '夹具', display_name: '夹具' } as any)
    createdUserIds.push(u.id)
    await seedMember({ teamId: teamId, userId: u.id, role: 'staff', status: 'active', joinedAt: nowISO() })
    seatId = await memberIdOf(u.id, teamId)
  })

  group.teardown(async () => {
    // 精确回收（禁无谓词全表清——form_mounts 带共享基线行，见 tests/test_test_db_naming_convention.py L62）
    if (createdMountIds.length) await FormMounts.query().whereIn('id', createdMountIds).delete()
    if (createdSchemaIds.length) {
      const FormSchemas = (await import('../app/models/FormSchemas.js')).default
      await FormSchemas.query().whereIn('id', createdSchemaIds).delete()
    }
    if (createdTplIds.length) await TaskTemplates.query().whereIn('id', createdTplIds).delete()
    await Members.query().where('team_id', teamId).delete()
    if (createdUserIds.length) await Users.query().whereIn('id', createdUserIds).delete()
    if (createdTeamIds.length) await Teams.query().whereIn('id', createdTeamIds).delete()
  })

  async function danglingMountIds(): Promise<number[]> {
    // rawQuery 解析为 mysql2 原生 [rows, fields]（漏掉第二层下标会把行读成 NaN → 判据恒假）
    const [rows] = (await db.rawQuery(DANGLING_SQL)) as unknown as [Array<{ id: number | string }>, unknown]
    return rows.map((r) => Number(r.id))
  }

  test('① 现查：克隆库零悬空 task_template 挂载', async () => {
    const ids = await danglingMountIds()
    assert.deepEqual(ids, [], `测试库存在指向不存在模板的种子挂载（会撞本轮自建模板的 id）：${ids.join(',')}`)
  })

  test('② 行为：本轮自建的无挂载模板解析不出 task_complete 表单', async () => {
    const tpl = await TaskTemplates.create({
      team_id: teamId, name: `夹具无挂载模板-${Date.now()}`, type: 'simple',
      cycle_type: 'daily', enabled: true, mode: 2, priority: 'P2',
      origin: 'template', scope: 'store', created_at: nowISO(), updated_at: nowISO(),
    } as any)
    createdTplIds.push(tpl.id)

    const resolved = await resolveMounts('task_complete', {
      teamId, refType: 'task_template', refId: tpl.id,
    })
    assert.deepEqual(resolved, [], `模板 id=${tpl.id} 不该解析出挂载，实际 ${resolved.map((m) => m.mount.id).join(',')}`)
  })

  test('③ 自证：喂一枚悬空挂载，① 的谓词必须抓到', async () => {
    // 自建 schema，不吃「form_schemas 有基线行」这个前提：模板库（app_template）现查
    // form_schemas / form_mounts 均 0 行，基线快照也记 0——旧断言靠的是前序 spec 遗留的行，
    // 属于跨文件泄漏型假绿（换文件序/单独跑必红）。悬空判定与 schema 是否存在无关，
    // 故本用例自带 schema、自带回收。
    const FormSchemas = (await import('../app/models/FormSchemas.js')).default
    const ts = nowISO()
    const schema = await FormSchemas.create({
      name: `夹具悬空自证-${process.pid}-${Date.now()}`, description: null,
      form_rules: JSON.stringify([{ field: 'foo', title: '字段Foo', type: 'text', required: true }]),
      status: 'published', current_version: 1,
      created_by: seatId, updated_by: null, created_at: ts, updated_at: ts,
    } as any)
    createdSchemaIds.push(schema.id)
    const mount = await FormMounts.create({
      slot: 'task_complete', ref_type: 'task_template', ref_id: 9_999_999, ordinal: 0,
      schema_id: schema.id, version: 1, enabled: true,
      created_by: seatId, updated_by: null, created_at: ts, updated_at: ts,
    } as any)
    createdMountIds.push(mount.id)
    try {
      const ids = await danglingMountIds()
      assert.ok(ids.includes(mount.id), `喂入的悬空挂载 ${mount.id} 未被谓词抓到＝① 是哑测`)
    } finally {
      await FormMounts.query().where('id', mount.id).delete()
      createdMountIds.splice(createdMountIds.indexOf(mount.id), 1)
    }
    assert.deepEqual(await danglingMountIds(), [], '回收后必须回到零悬空态')
  })
})
