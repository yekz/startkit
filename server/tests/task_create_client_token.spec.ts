// tests/task_create_client_token.spec.ts — task.create 的 client_token 真幂等（「甲·真幂等」）
//
// 在册缺陷原状＝client_token 服务端只写不比对（TaskService.createInstance 落列后从不现查），
// 端上若以为传了它就能防连点重复建任务＝假保障。本批落码＝按（team_id, client_token）现查
// 比对去重：命中即返回既有实例、不新建。本 spec 即该语义的红/绿判据：
//   ① 同 token 连发两次只落一行（正例，旧实现下必红＝落两行）；
//   ② 不同 token 各落一行（反例，禁把「见 token 就折叠」做成过度去重）；
//   ③ 无 token（null）互不相认；④ 跨店同 token 互不相认（去重按店围栏）；
//   ⑤ 软删行仍参与比对：删后重放同 token 返回既有行、不新建（令牌＝「这发提交对应那次创建」）；
//   ⑥ 跨创建人同 token 互不相认（可见性围栏＝同店同人，禁拿他人令牌换出他人实例）。
// 围栏三键＝（team_id, creator_id, client_token）；归一形态（trim → 截 64）单源＝
//   `app/services/lib/task-create-input.ts::normalizeClientToken`，写点与比对面共用。
// 无唯一索引＝「查→插」并发窗口不受 DB 兜底（成本评估在待办裁案记录），本 spec 只证串行重放面。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember, memberIdOf } = await import('./fixtures/member-seed.js')
const TaskInstances = (await import('../app/models/TaskInstances.js')).default
const nowISO = () => new Date().toISOString()

async function login(code: string): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname: `CT-${code}` }),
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

async function countByToken(teamId: number, clientToken: string | null): Promise<number> {
  if (clientToken === null) {
    const r = await TaskInstances.query().where('team_id', teamId).whereNull('client_token').count('* as total')
    return Number(r[0]?.$extras?.total ?? 0)
  }
  const rows = await TaskInstances.query().where('team_id', teamId).where('client_token', clientToken)
  return rows.length
}

test.group('task.create client_token 真幂等', (group) => {
  let ownerToken = ''
  let ownerId = 0
  /** 建店人的 users.id（只用于建店列与 seedMember，禁混进人员列） */
  let ownerUserId = 0
  /** B 店的席位主键（members.id）——两店席位号不同，禁与 ownerId 混用 */
  let peerToken = ''
  let peerId = 0
  let teamId = 0
  let team2Id = 0

  group.setup(async () => {
    const owner = await login(`ct-owner-${process.pid}-${Date.now()}`)
    ownerToken = owner.token
    ownerId = owner.userId
    ownerUserId = owner.userId
    const peer = await login(`ct-peer-${process.pid}-${Date.now()}`)
    peerToken = peer.token
    peerId = peer.userId
    const ts = nowISO()
    const s1 = await Teams.create({
      name: `幂等店A-${process.pid}-${Date.now()}`, address: '测试路1号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: ts, updated_at: ts,
    })
    const s2 = await Teams.create({
      name: `幂等店B-${process.pid}-${Date.now()}`, address: '测试路2号', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
      created_at: ts, updated_at: ts,
    })
    teamId = s1.id
    team2Id = s2.id
    await seedMember({ teamId: teamId, userId: ownerId, role: 'owner', status: 'active', joinedAt: ts })
    await seedMember({ teamId: team2Id, userId: ownerId, role: 'owner', status: 'active', joinedAt: ts })
    // 两家店各一枚席位：`creator_id` 是 **members.id**，两家店的席位号不同。
    //   原写法把 ownerId 连换算两次（第二次拿席位号当 users.id 查人）→ `users 表无 id=N`。
    ownerId = await memberIdOf(ownerId, teamId)
    await memberIdOf(ownerUserId, team2Id)
    await seedMember({ teamId: teamId, userId: peerId, role: 'staff', status: 'active', joinedAt: ts })
  })

  group.teardown(async () => {
    await TaskInstances.query().whereIn('team_id', [teamId, team2Id]).delete()
  })

  test('①同 token 连发两次只落一行，第二发返回既有实例（instance_id 相同）', async () => {
    const token = `ct-dup-${Date.now()}`
    const r1 = await api(ownerToken, 'task.create', { team_id: teamId, name: '幂等任务', client_token: token })
    assert.equal(r1.code, 0, `第一发应建单成功: ${JSON.stringify(r1)}`)
    const r2 = await api(ownerToken, 'task.create', { team_id: teamId, name: '幂等任务', client_token: token })
    assert.equal(r2.code, 0, `第二发不应报错（命中即返回既有实例）: ${JSON.stringify(r2)}`)
    assert.equal(r2.data.instance_id, r1.data.instance_id, '第二发必须返回既有实例 id')
    assert.equal(await countByToken(teamId, token), 1, '同 token 只落一行')
  })

  test('②不同 token 各落一行（禁过度去重）', async () => {
    const tA = `ct-a-${Date.now()}`
    const tB = `ct-b-${Date.now()}`
    const rA = await api(ownerToken, 'task.create', { team_id: teamId, name: '异令牌A', client_token: tA })
    const rB = await api(ownerToken, 'task.create', { team_id: teamId, name: '异令牌B', client_token: tB })
    assert.equal(rA.code, 0)
    assert.equal(rB.code, 0)
    assert.notEqual(rB.data.instance_id, rA.data.instance_id, '不同 token 必须各建各的单')
  })

  test('③无 token（null）互不相认，连发两次各落一行', async () => {
    const before = await countByToken(teamId, null)
    const r1 = await api(ownerToken, 'task.create', { team_id: teamId, name: '无令牌1' })
    const r2 = await api(ownerToken, 'task.create', { team_id: teamId, name: '无令牌2' })
    assert.equal(r1.code, 0)
    assert.equal(r2.code, 0)
    assert.notEqual(r2.data.instance_id, r1.data.instance_id, 'null 令牌不参与比对（SQL `= NULL` 恒假）')
    assert.equal(await countByToken(teamId, null), before + 2)
  })

  test('④跨店同 token 互不相认（围栏含店铺）', async () => {
    const token = `ct-cross-${Date.now()}`
    const rA = await api(ownerToken, 'task.create', { team_id: teamId, name: '跨店A', client_token: token })
    const rB = await api(ownerToken, 'task.create', { team_id: team2Id, name: '跨店B', client_token: token })
    assert.equal(rA.code, 0)
    assert.equal(rB.code, 0, `另一店同 token 应正常建单: ${JSON.stringify(rB)}`)
    assert.notEqual(rB.data.instance_id, rA.data.instance_id)
  })

  test('⑤软删行仍参与比对：删后重放同 token 返回既有行、不新建', async () => {
    const token = `ct-deleted-${Date.now()}`
    const r1 = await api(ownerToken, 'task.create', { team_id: teamId, name: '删后重放', client_token: token })
    assert.equal(r1.code, 0)
    // 删除腿直取生产软删服务、不走 `task.delete` 端点：本例钉的是建单侧「软删行仍参与比对」，
    // 删除端点自身的契约面已有 MP 轨钉——跨轨双钉上限只降不升（canon.d/test-dedup.yaml cross_track.note）。
    // 禁写 `model.delete()`：本项目软删是 AppBaseModel 自定义作用域，Lucid 的 delete() 是硬删，
    // 硬删会把行从比对面上抹掉、⑤ 的判定变成假绿。
    const { softDeleteInstance } = await import('../app/services/TaskService.js')
    await softDeleteInstance(r1.data.instance_id, teamId, { id: ownerId } as any)
    const r2 = await api(ownerToken, 'task.create', { team_id: teamId, name: '删后重放', client_token: token })
    assert.equal(r2.code, 0)
    assert.equal(r2.data.instance_id, r1.data.instance_id, '软删行仍是命中面（令牌＝对应那次创建）')
    const allRows = await TaskInstances.withTrashed(
      TaskInstances.query().where('team_id', teamId).where('client_token', token)
    )
    assert.equal(allRows.length, 1, '删后重放不得新建第二行')
    assert.ok(allRows[0]!.deleted_at, '既有行应带 deleted_at（软删原行被原样返回，端上可判）')
  })

  test('⑥跨创建人同 token 互不相认（可见性围栏＝同店同人）', async () => {
    const token = `ct-peer-${Date.now()}`
    const rA = await api(ownerToken, 'task.create', { team_id: teamId, name: '他人令牌面', client_token: token })
    const rB = await api(peerToken, 'task.create', { team_id: teamId, name: '他人令牌面', client_token: token })
    assert.equal(rA.code, 0)
    assert.equal(rB.code, 0, `另一人同 token 应正常建单: ${JSON.stringify(rB)}`)
    assert.notEqual(rB.data.instance_id, rA.data.instance_id, '禁按他人令牌换出他人实例（task.detail 有可见性判定，create 命中面不得绕过它）')
    assert.equal(await countByToken(teamId, token), 2, '两行各归各的创建人')
  })

  test('⑦带首尾空白的令牌与去空白形同认（写点与比对面共用同一归一形态）', async () => {
    const seed = `ct-ws-${Date.now()}`
    const r1 = await api(ownerToken, 'task.create', { team_id: teamId, name: '空白令牌', client_token: `  ${seed}  ` })
    assert.equal(r1.code, 0)
    const r2 = await api(ownerToken, 'task.create', { team_id: teamId, name: '空白令牌', client_token: seed })
    assert.equal(r2.code, 0)
    assert.equal(r2.data.instance_id, r1.data.instance_id, '落库键与比对键必须同为 trim 后形态')
    const stored = await TaskInstances.findOrFail(r1.data.instance_id)
    assert.equal(stored.client_token, seed, 'client_token 列存 trim 后原值')
  })
})
