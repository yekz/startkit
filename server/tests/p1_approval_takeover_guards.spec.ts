// tests/p1_approval_takeover_guards.spec.ts —  缺陷审计批 B 红线（N-05）
// 缺陷全文、根因与裁定：docs/方案/-系统缺陷审计P1批修复方案.md（主表见 -系统缺陷审计-新增缺陷批次）
//
//   N-05 升级 reassign 只改 assignee_id 不写权威列 assignee_ids → 新责任人看不到也办不了
//
// 红线范式：settle 双结果收集，捕获被拒方错误码（见 task_countersign_concurrent.spec 同族写法）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { login } from './helpers'
import './factory_helper.js'
// OD-12-C 批 5-H：本支那枚拒绝语的面值进单源，code 面取自 `ERROR_CODES`（禁写数字字面量）
import { COPY } from './fixtures/error-copy.js'
import { ERROR_CODES } from '../app/services/util.js'

const nowISO = () => new Date().toISOString()

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const { handleEscalation } = await import('../app/services/TaskService.js')

/** 双结果收集：settled[i] = {ok:true,value} | {ok:false,err} —— 并发红线通用件 */
async function settle<T>(p: Promise<T>): Promise<{ ok: boolean; value?: T; err?: any }> {
  try { return { ok: true, value: await p } } catch (err) { return { ok: false, err } }
}

test.group('N-05 重新指派 ● 权威列 assignee_ids 同步 + 本店成员校验', (group) => {
  let teamId = 0
  let ownerId = 0
  let staffA = 0
  let staffB = 0
  let outsider = 0
  /** 席位主键（members.id）——任务单人员列取值域 */
  let ownerSeat = 0
  let staffASeat = 0
  let staffBSeat = 0
  let outsiderSeat = 0
  let outsiderTeamId = 0

  group.setup(async () => {
    const owner = await login(`n05-boss-${Date.now()}`, 'N05老板')
    const a = await login(`n05-a-${Date.now()}`, 'N05店员A')
    const b = await login(`n05-b-${Date.now()}`, 'N05店员B')
    const out = await login(`n05-out-${Date.now()}`, 'N05外人')
    ownerId = owner.data.user_id; staffA = a.data.user_id; staffB = b.data.user_id; outsider = out.data.user_id
    const team = await Teams.create({
      name: `N05重派店-${process.pid}`, address: '测试', status: 'active',
      sort_order: 0, created_by: ownerId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    teamId = team.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: nowISO() })
    await seedMember({ teamId: teamId, userId: staffA, role: 'staff', status: 'active', joinedAt: nowISO() })
    await seedMember({ teamId: teamId, userId: staffB, role: 'staff', status: 'active', joinedAt: nowISO() })

    // 【取值域】人员列一律落 **members.id**（`task_instances.assignee_id/assignee_ids/creator_id`
    //   的外键都指向 members(id)）。登录返回的是 users.id，原位直接用会让「本店成员校验」
    //   在两侧自增序列错位时误放行——外人被当成本店某个同号席位（本档负例就是这么假绿的）。
    ownerSeat = await memberIdOf(ownerId, teamId)
    staffASeat = await memberIdOf(staffA, teamId)
    staffBSeat = await memberIdOf(staffB, teamId)

    // 「外人」必须有**合法席位**（只是不在本店），否则被拦的原因是 FK/不存在，
    //   而不是本档要钉的「存在非本店成员，无法指派」判据。
    const other = await Teams.create({
      name: `N05外人店-${process.pid}`, address: '测试', status: 'active',
      sort_order: 0, created_by: outsider, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    outsiderTeamId = other.id
    await seedMember({ teamId: outsiderTeamId, userId: outsider, role: 'staff', status: 'active', joinedAt: nowISO() })
    outsiderSeat = await memberIdOf(outsider, outsiderTeamId)
  })

  group.teardown(async () => {
    await TaskInstances.query().where('team_id', teamId).delete()
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
    if (outsiderTeamId) {
      await Members.query().where('team_id', outsiderTeamId).delete()
      await Teams.query().where('id', outsiderTeamId).delete()
    }
  })

  async function seedEscalatedTask() {
    return TaskInstances.create({
      team_id: teamId, name: 'N05升级任务',
      origin: 'manual', business_type: null, business_id: null,
      target: 'fixed', role_id: null,
      assignee_id: staffASeat, assignee_ids: JSON.stringify([staffASeat]),
      status: 'escalated', escalated_at: nowISO(),
      due_at: null, available_at: null,
      completed_by: JSON.stringify([]),
      checkpoint_photos: null, client_token: null, photo_file_id: null,
      image_url: null, ai_result: null, verify_history: null,
      note: null, creator_id: ownerSeat, reject_count: 0, notified: false,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
  }

  test('reassign → 权威列 assignee_ids 同步为 [新责任人]，旧列不再单飞', async () => {
    const t = await seedEscalatedTask()
    const actor = { id: ownerSeat, nickname: 'N05老板' } as any
    await handleEscalation(teamId, t.id, 'reassign', { assignee_id: staffBSeat }, actor)
    const after = await TaskInstances.find(t.id)
    assert.strictEqual(after!.assignee_id, staffBSeat, 'assignee_id 应改指 B')
    assert.deepStrictEqual(JSON.parse(String(after!.assignee_ids)), [staffBSeat],
      '权威列 assignee_ids 必须同步（权限判定/我的任务列表按此列读，漏写=新责任人办不了、旧责任人仍被追责）')
  })

  test('reassign 到非本店成员 → 400「存在非本店成员，无法指派」，数据不动', async () => {
    const t = await seedEscalatedTask()
    const actor = { id: ownerSeat, nickname: 'N05老板' } as any
    const e = await settle(handleEscalation(teamId, t.id, 'reassign', { assignee_id: outsiderSeat }, actor))
    assert.strictEqual(e.ok, false, '外人应被拦')
    assert.strictEqual(e.err.code, ERROR_CODES.badRequest, `应为 400，实际 ${e.err.code} ${e.err.message}`)
    assert.match(String(e.err.message), COPY.task_assignee_not_team_member)
    const after = await TaskInstances.find(t.id)
    assert.strictEqual(after!.assignee_id, staffASeat, '被拦后不应改指')
    assert.strictEqual(after!.status, 'escalated', '被拦后状态不应翻转')
  })
})
