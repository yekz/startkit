// tests/json_array_columns.spec.ts — jsonArrayColumns 写侧统一 serialize（AppBaseModel before:save 钩子）
// 覆盖（待办 P2 收口，候选①单源收归）：
//   ① create 直传数组：不再炸 "Column count doesn't match"，DB 原始值为 JSON 字符串
//   ② update 直传数组：实例二次保存同样收口
//   ③ 读侧 round-trip：serialize() 输出还原为数组（既有读侧行为不回归）
//   ④ 字符串透传：服务层已 stringify 的字符串直塞不被二次序列化
//   ⑤ 空数组：存 '[]'，读回 []
// 模型对象：TaskLists（欠账清单代表，jsonArrayColumns=[members, custom_fields]）
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import db from '@adonisjs/lucid/services/db'


const TaskLists = (await import('../app/models/TaskLists.js')).default
const Teams = (await import('../app/models/Teams.js')).default
const Users = (await import('../app/models/Users.js')).default
const { TeamFactory, UserFactory } = await import('./factory_helper.js')

const MEMBER = { user_id: 0, role: 'owner' }
const FIELD = { key: 'size', type: 'single_select', options: ['S', 'M'] }

test.group('jsonArrayColumns 写侧 serialize（before:save 钩子）', (group) => {
  let teamId = 0
  let ownerId = 0

  group.setup(async () => {
    // FK 补建后 team 须引用真实 owner（factory 的 owner_id/created_by=0 是占位）
    const owner = await UserFactory.create()
    ownerId = owner.id
    const team = await TeamFactory.merge({ created_by: ownerId }).create()
    teamId = team.id
    MEMBER.user_id = ownerId
  })

  group.teardown(async () => {
    await TaskLists.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
    await Users.query().where('id', ownerId).delete()
  })

  test('① create 直传数组不再炸列，DB 落 JSON 字符串', async () => {
    const row = await TaskLists.create({
      team_id: teamId,
      name: '钩子回归·insert',
      members: [MEMBER],
      custom_fields: [FIELD],
      created_by: ownerId,
    } as any)

    const [raw] = await db.rawQuery('SELECT members, custom_fields FROM task_lists WHERE id = ?', [row.id])
    assert.equal(typeof raw[0].members, 'string', 'DB 原始值应为 JSON 字符串')
    assert.deepEqual(JSON.parse(raw[0].members), [MEMBER])
    assert.deepEqual(JSON.parse(raw[0].custom_fields), [FIELD])
  })

  test('② update 直传数组：实例二次保存同样收口', async () => {
    const row = await TaskLists.create({
      team_id: teamId, name: '钩子回归·update', created_by: ownerId,
    } as any)

    const draft = row as unknown as { members: unknown }
    draft.members = [MEMBER]
    await row.save()

    const [raw] = await db.rawQuery('SELECT members FROM task_lists WHERE id = ?', [row.id])
    assert.equal(typeof raw[0].members, 'string', 'update 后 DB 原始值应为 JSON 字符串')
    assert.deepEqual(JSON.parse(raw[0].members), [MEMBER])
  })

  test('③ 读侧 round-trip：serialize() 输出还原为数组', async () => {
    const row = await TaskLists.create({
      team_id: teamId, name: '钩子回归·roundtrip', members: [MEMBER], created_by: ownerId,
    } as any)

    const fetched = await TaskLists.query().where('id', row.id).first()
    assert.ok(fetched, '应能查回该行')
    const json = fetched!.serialize()
    assert.deepEqual(json.members, [MEMBER], 'serialize 应还原成数组（读侧行为不回归）')
  })

  test('④ 字符串透传：已 stringify 的字符串不被二次序列化', async () => {
    const pre = JSON.stringify([MEMBER])
    const row = await TaskLists.create({
      team_id: teamId, name: '钩子回归·passthrough', members: pre, created_by: ownerId,
    } as any)

    const [raw] = await db.rawQuery('SELECT members FROM task_lists WHERE id = ?', [row.id])
    assert.equal(raw[0].members, pre, '字符串应原样透传，不得变成 "[\\"...\\"]" 双重编码')
  })

  test('⑤ 空数组：存 [] 的 JSON 字面量，读回空数组', async () => {
    const row = await TaskLists.create({
      team_id: teamId, name: '钩子回归·empty', members: [], created_by: ownerId,
    } as any)

    const [raw] = await db.rawQuery('SELECT members FROM task_lists WHERE id = ?', [row.id])
    assert.equal(raw[0].members, '[]')
    const fetched = await TaskLists.query().where('id', row.id).first()
    assert.deepEqual(fetched!.serialize().members, [])
  })

})
