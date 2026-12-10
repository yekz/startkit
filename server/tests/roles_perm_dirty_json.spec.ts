// tests/roles_perm_dirty_json.spec.ts — roles.permissions 脏值不炸库（读侧免疫）＋ 权限点值域（写侧校验）
//
// 病灶（生产可达面）：`roles.permissions` 是 **TEXT 列**（`database/migrations/100_init_mysql_schema.ts:690`），
// 而两条权限判据走 raw SQL 的 `JSON_CONTAINS(COALESCE(permissions, '[]'), JSON_QUOTE(?))`——
// COALESCE 只兜 NULL，兜不住「有值但不是合法 JSON」。MySQL 遇非法 JSON 直接抛
// ER_INVALID_JSON_TEXT_IN_PARAM（3141）⇒ 一枚脏行让**全库每笔权限查询**报错，
// 店长后台与小程序每一次鉴权都 500，且报错文本不指向 permissions 列，排查必绕远路。
// 本件钉三件事：
//   ① 读侧免疫：脏行存在时，两条判据照给答案（脏行不贡献权限点＝按「不含」处理），且不抛。
//   ② 谓词单源：包含判定只有一枚实现（services/lib/grant-rows.ts），形态必须是脏值免疫那一版。
//   ③ 写侧值域：落库前的权限点必须 ∈ canon.d/data.rbac.yaml 的 ALL_PERMS，未知值出中文 400 并点名原值。
//
// 【本文件首行必须是 './ignitor-boot.js'】Japa 的 FilesManager 按 localeCompare 排序 import，
// 与 './ignitor-boot.js' 同一条「spec 自带 boot」路线（详见 grant-rows.spec.ts 头注）。
import './ignitor-boot.js'
import { test } from '@japa/runner'
import db from '@adonisjs/lucid/services/db'
import { UserFactory } from '../database/factories/user_factory.js'
import { TeamFactory } from '../database/factories/team_factory.js'
import { seedMember, openidOf } from './fixtures/member-seed.js'
import Roles from '../app/models/Roles.js'
const Members = (await import('../app/models/Members.js')).default
import { permContainsPredicate } from '../app/services/lib/grant-rows.js'
import { assertPermValues } from '../app/validators/roles.js'
import { resolveSupervisorApprovers } from '../app/services/member-resolution.js'
import { listFlows } from '../app/services/ApprovalFlowService.js'

let seq = 0
const uniq = () => `${Date.now().toString(36)}_${(seq++).toString(36)}`

/**
 * 造一行 permissions 原样落库的角色（绕开控制器的 JSON.stringify 通路，模拟手工修数据／历史迁移）。
 * 模型对字符串列是**透传**（AppBaseModel.stringifyJsonArrayColumns 只 stringify 数组值），
 * 所以传 'not json' 就真能在库里躺着一行非法 JSON——这正是脏值的进入通道之一。
 */
async function makeRoleWithRawPermissions(raw: string) {
  const name = `脏值角色_${uniq()}`
  await Roles.create({ name, permissions: raw, builtin: false, version: 1 })
  return Roles.query().where('name', name).firstOrFail()
}

/**
 * 取写侧闸的报错文本。本版本 chai 的 `assert.throws(fn, matcher)` 不接受函数匹配器
 * （传函数会被当 errorLike 构造器，直接 `TypeError: errorLike is not a constructor`），
 * 所以断言「拦不拦／报什么」一律走这两枚显式 try/catch，禁再用 a.throws 传谓词。
 */
function catchErrMsg(perms: unknown): string {
  try {
    assertPermValues(perms)
    return ''
  } catch (e) {
    return String((e as { message?: string }).message ?? e)
  }
}

/** 取写侧闸的错误码（未抛＝undefined，供断言「必须是 400 而不是 500」） */
function catchErrCode(perms: unknown): number | undefined {
  try {
    assertPermValues(perms)
    return undefined
  } catch (e) {
    return (e as { code?: number }).code
  }
}

async function makeTeamAndOwner() {
  const owner = await UserFactory.merge({ openid: `dj_owner_${uniq()}` }).create()
  const team = await TeamFactory.merge({ name: `脏值测试店_${uniq()}`, created_by: owner.id }).create()
  await seedMember({ teamId: team.id, userId: owner.id, role: 'owner', status: 'active' })
  return { owner, team }
}

test.group('roles.permissions 脏值免疫与值域', (group) => {
  // 造出来的脏形状角色必须逐枚删净——留一行非法 JSON 在库里＝下一枚权限查询替我炸
  //（与 grant-rows.spec.ts 的 finally 同一条在册教训；users／teams 走工厂既有口径，不在本件回收面）
  const made: { roleIds: number[]; memberIds: number[] } = { roleIds: [], memberIds: [] }

  group.each.teardown(async () => {
    if (made.memberIds.length) await Members.query().whereIn('id', made.memberIds).delete()
    if (made.roleIds.length) await Roles.query().whereIn('id', made.roleIds).delete()
    made.roleIds = []
    made.memberIds = []
  })

  /**
   * 给某人在某租户挂一条角色（`f35eb2917` 后角色长在成员行上，没有单独授权表）。
   * **upsert 语义**：`(openid, team_id)` 唯一 ⇒ 一人一店只能一枚角色，「再挂一个角色」就是
   * 把那一行的 `role_id` 换掉，不是插第二行（插第二行必撞 `uk_members_openid_team`——
   * 本件首跑实测即此形态：`makeTeamAndOwner` 已给 owner 落了 owner 行，这里再插一枚即 1062）。
   * 登记成员行 id 供 teardown 回收。
   */
  async function grant(userId: number, roleId: number, teamId: number) {
    const openid = await openidOf(userId)
    const existing = await Members.query().where('openid', openid).where('team_id', teamId).first()
    if (existing) {
      existing.role_id = Number(roleId)
      await existing.save()
      made.memberIds.push(Number(existing.id))
      return existing
    }
    const row = await seedMember({ teamId, userId, role: roleId, status: 'active' })
    made.memberIds.push(Number(row.id))
    return row
  }

  test('脏 JSON 角色行存在时，supervisor 审批人判据照给答案且不抛', async ({ assert: a }) => {
    const { owner, team } = await makeTeamAndOwner()

    // 一合法一脏：合法行确实贡献权限点，脏行必须被当成「不含」而不是把整条查询炸掉
    const good = await makeRoleWithRawPermissions(JSON.stringify(['leave.supervise']))
    const dirty = await makeRoleWithRawPermissions('not json')
    made.roleIds.push(good.id, dirty.id)

    const goodMember = await grant(owner.id, good.id, team.id)
    // 查询口径必须与**授予的权限点**一致：本用例给的是 `leave.supervise`，而
    // `resolveSupervisorApprovers` 缺省查 `task.manage`。按缺省查时，good 角色天然不含该点 →
    // 步骤①无命中、回退链又因「老板行的 role_id 已被换成 good」而取不到人 ⇒ 名单恒空，
    // 后面那条「合法行必须真的贡献出审批人」就成了对空集的假断言（本轮实测即此形态）。
    const ids = await resolveSupervisorApprovers(team.id, { perm: 'leave.supervise' })
    a.ok(Array.isArray(ids), '脏行存在时读侧必须返回数组，而不是抛 3141')
    a.ok(ids.length > 0, '「不抛」不等于「免疫」：合法行必须真的贡献出审批人，否则下面那条 deepEqual 是两个空集对拍')
    // 返回列是 `members.id`（步骤② select('id') 取自 members 行），不是 users.id
    a.ok(
      ids.map(Number).includes(Number(goodMember.id)),
      `合法角色持有人的成员行须出现在审批人名单里，实得＝${JSON.stringify(ids)}`,
    )

    // 第二腿：把脏行挂到**另一个人**身上，验证「脏行不贡献」而不是「脏行被跳过但仍命中」。
    // 【为何换人】`f35eb2917` 后角色长在成员行上、`(openid, team_id)` 唯一 ⇒ 一人一租户只能持一枚
    // 角色，「同一人再挂一个脏角色」在新模型里不可表达；换人挂脏行后审批人名单若多出一枚，
    // 就说明脏行被当成了「含该权限点」，判据与旧模型下同一件事。
    const dirtyHolder = await UserFactory.merge({ openid: `dj_dirtyholder_${uniq()}` }).create()
    const dirtyMember = await grant(dirtyHolder.id, dirty.id, team.id)
    const idsAfterDirtyGrant = await resolveSupervisorApprovers(team.id, { perm: 'leave.supervise' })
    a.deepEqual(idsAfterDirtyGrant, ids, '脏行即使挂了角色也不得改变判定结果（按「不含该权限点」处理）')
    a.ok(
      !idsAfterDirtyGrant.map(Number).includes(Number(dirtyMember.id)),
      '脏角色持有人的成员行不得被算成审批人（否则脏值就变成了放行）',
    )
  })

  test('脏 JSON 角色行存在时，审批流管理判据返回 403 而不是 500', async ({ assert: a }) => {
    const { owner, team } = await makeTeamAndOwner()

    // 非 owner 路径才会走到角色权限腿（owner 短路在 SQL 之前），所以另造一名普通员工
    const staff = await UserFactory.merge({ openid: `dj_staff_${uniq()}` }).create()
    const dirty = await makeRoleWithRawPermissions('{不是 JSON')
    made.roleIds.push(dirty.id)
    await grant(staff.id, dirty.id, team.id)

    // 判据入参＝会话 actor（openid 锚）。2026-11-09 起 ApprovalFlowService 的权限判据不再接受
    // 裸 id：原写法 `listFlows(staff.id, ...)` 传的正是 users.id，而服务层按 members.id 解释
    // ⇒ 撞号即越权（P1）。现在传 openid，判据取到的是 staff 真实成员行（脏角色不带该权限点）。
    const out = await listFlows({ id: staff.id, openid: await openidOf(staff.id) }, team.id)
    a.equal(out.code, 403, '脏行必须判成「无权限」并正常返回 403，绝不允许抛成 500')

    // 对照组：同一条腿在干净库里也出 403 ⇒ 免疫不是「一律放行」
    const clean = await UserFactory.merge({ openid: `dj_clean_${uniq()}` }).create()
    const cleanOut = await listFlows({ id: clean.id, openid: await openidOf(clean.id) }, team.id)
    a.equal(cleanOut.code, 403)
    void owner
  })

  test('权限包含谓词单源＝脏值免疫形态（钉住 JSON_VALID，禁回退成裸 COALESCE 腿）', async ({ assert: a }) => {
    // 谓词收在 services/lib/grant-rows.ts（与边界③「角色权限点的 JSON 解析只有本件一份实现」同侧），
    // 入参＝候选值的 SQL 表达式：字面量腿传 JSON_QUOTE('...')，绑定腿传 JSON_QUOTE(?)。
    const sql = permContainsPredicate("JSON_QUOTE('leave.supervise')")
    a.ok(sql.includes('JSON_VALID'), '谓词必须先过 JSON_VALID，否则一枚脏行炸全库')
    a.ok(!/JSON_CONTAINS\(COALESCE\(permissions/.test(sql), '禁出现「JSON_CONTAINS 直接吃 COALESCE(permissions)」的裸形态')

    // 行为面：同一枚谓词在派生表上对五种形态都出 0/1，不抛
    const probe = `SELECT permissions, (${sql}) AS hit FROM (
      SELECT CAST(NULL AS CHAR) AS permissions
      UNION ALL SELECT '[]'
      UNION ALL SELECT '["leave.supervise"]'
      UNION ALL SELECT 'not json'
      UNION ALL SELECT '{"a":1}'
    ) t`
    const [rows] = await db.rawQuery(probe) as [Array<{ permissions: string | null; hit: number }>, unknown]
    const byValue = new Map(rows.map((r) => [String(r.permissions), Number(r.hit)]))
    a.equal(byValue.get('null'), 0)
    a.equal(byValue.get('[]'), 0)
    a.equal(byValue.get('["leave.supervise"]'), 1, '合法数组含目标点必须命中（免疫不等于放宽）')
    a.equal(byValue.get('not json'), 0)
    a.equal(byValue.get('{"a":1}'), 0)
  })

  test('写侧值域：未知权限点出中文 400 并点名原值，合法值原样序列化', async ({ assert: a }) => {
    // 合法面：数组逐字序列化，顺序与内容都不动
    // 本用例断的是「合法值逐字序列化」，与具体点无关，但取值必须是在册点，否则先撞值域闸。
    const ok = assertPermValues(['team.view', 'task.manage'])
    a.equal(ok, JSON.stringify(['team.view', 'task.manage']))

    // 未知值：必须拦、必须是中文、必须把原值带出来（报错带值＝排查不用猜）
    const unknownMsg = catchErrMsg(['不存在的权限点'])
    a.ok(unknownMsg.includes('权限点取值非法'), `报错文案要是中文闸名，实得＝${unknownMsg}`)
    a.ok(unknownMsg.includes('不存在的权限点'), `报错必须点名原值，实得＝${unknownMsg}`)

    // 非字符串元素／对象混进数组：同样拦（这类值 JSON 合法，但鉴权语义是坏的）
    a.ok(catchErrMsg([123]).includes('权限点取值非法'), '数字元素必须拦')
    a.ok(catchErrMsg([{ a: 1 }]).includes('权限点取值非法'), '对象元素必须拦')

    // 闸本身出的是项目 400（不是 500／422），与全仓错误码口径一致
    a.equal(catchErrCode(['不存在的权限点']), 400)
  })

  test('写侧值域：空数组照旧放行（清空权限是合法动作，不是非法值）', async ({ assert: a }) => {
    a.equal(assertPermValues([]), '[]')
  })
})
