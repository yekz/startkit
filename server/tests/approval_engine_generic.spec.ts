//
// `canon.d/data.capabilities.yaml` 的 `domains` 清空 ⇒ 生成物 `APPROVAL_REGISTRY` 零业务类型、
// `OP_DISPATCH` 空表。这是**认下的后果**：审批操作的四个入口仍然在册、必须可调，但一律 400
// 「business_type 必填」；`approval.center` 仍须返回空列表而不是抛错。
//
// 为什么要有本档：ARCH-19（node 侧只进不退 ratchet）要求「已注册 action 必须有测试真 dispatch」，
// 本档用真实 HTTP 打这四个 action，钉的是「空注册面」的当前契约；将来挂新 kind 时本档先红，
// 正解是把新 kind 的用例补进对应域档、再按新契约改本档断言。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const Users = (await import('../app/models/Users.js')).default
const db = (await import('@adonisjs/lucid/services/db')).default
import { seedMember } from './fixtures/member-seed.js'

const nowISO = () => new Date().toISOString()

/** POST /api（action 字面量直调；`apiPost('<action>', …)` 形态） */
async function apiPost(action: string, data: Record<string, unknown> = {}, token?: string) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ action, data }),
  })
  const body = await res.json().catch(() => null) as any
  return { status: res.status, body }
}

test.group('通用审批引擎 · 空注册面（Q3 甲认下的后果）', (group) => {
  let token = ''
  let teamId = 0
  let userId = 0

  group.setup(async () => {
    const res = await apiPost('auth.login', { code: `approval-generic-${Date.now()}`, nickname: '审批引擎回归' })
    assert.equal(res.body?.code, 0, `登录应成功：${JSON.stringify(res.body)}`)
    token = res.body.data.token as string
    userId = res.body.data.user_id as number
    const user = await Users.find(userId)
    const team = await Teams.create({
      name: '审批引擎回归店', address: '测试', status: 'active', sort_order: 0,
      created_by: userId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    } as any)
    teamId = team.id
    await seedMember({ teamId: teamId, userId: userId, role: 'owner', status: 'active', joinedAt: nowISO(),
    })
    assert.ok(user?.id, '登录用户应已落库')
  })

  group.teardown(async () => {
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
    // admin_sessions 有指向 users 的外键（登录即落一行）⇒ 先清会话再删用户
    await db.rawQuery('DELETE FROM admin_sessions WHERE user_id = ?', [userId])
    await Users.query().where('id', userId).delete()
  })

  test('approval.center 在零注册 kind 下返回空列表（不抛错、counts 归零）', async () => {
    const { status, body } = await apiPost('approval.center', { team_id: teamId, scope: 'all' }, token)
    assert.equal(status, 200)
    assert.equal(body.code, 0, `approval.center 应成功：${JSON.stringify(body)}`)
    assert.deepEqual(body.data.items, [], '零注册 kind ⇒ 聚合结果必须为空数组')
    assert.equal(body.data.counts.todo, 0, 'counts.todo 必须归零')
  })

  // 十一个操作入口都在册（ARCH-19 要求逐枚有测试真 dispatch），但零注册 kind ⇒ 一律 400：
  //   · OP_DISPATCH 派发腿（approve/cancel/reject/rollback/withdraw/resubmit/commentAdd/commentList）
  //     → validateOpParams 的 kind 白名单为空 ⇒ 点名 business_type；
  //   · remind/transfer 走 services/lib 的统一入口 ⇒ BUSINESS_TYPES 命中不到 ⇒ 点名三键必填；
  //   · detail 走 REGISTRY_KINDS 白名单 ⇒ 点名 kind。
  // 断言只钉「400 + 消息点名哪个入参」，不钉整句文案（空注册面文案微调不该误红）。
  // 每枚 action 一个字面量直调（`apiPost('<action>', …)`）——覆盖面证据（L2 后端）按字面量认，
  // 不做动态拼名（守则同 `tools/gen_coverage_matrix.py::_SERVER_ACTION_RE`）。
  const OP_PARAMS = () => ({
    team_id: teamId, business_type: 'leave', business_id: 1, approval_id: 1,
    kind: 'leave', target_user_id: userId, content: '空注册面回归',
  })
  const OPS: Array<[string, RegExp, () => Promise<{ status: number; body: any }>]> = [
    ['approval.approve', /business_type/, () => apiPost('approval.approve', OP_PARAMS(), token)],
    ['approval.reject', /business_type/, () => apiPost('approval.reject', OP_PARAMS(), token)],
    ['approval.cancel', /business_type/, () => apiPost('approval.cancel', OP_PARAMS(), token)],
    ['approval.rollback', /business_type/, () => apiPost('approval.rollback', OP_PARAMS(), token)],
    ['approval.withdraw', /business_type/, () => apiPost('approval.withdraw', OP_PARAMS(), token)],
    ['approval.resubmit', /business_type/, () => apiPost('approval.resubmit', OP_PARAMS(), token)],
    ['approval.commentAdd', /business_type/, () => apiPost('approval.commentAdd', OP_PARAMS(), token)],
    ['approval.commentList', /business_type/, () => apiPost('approval.commentList', OP_PARAMS(), token)],
    ['approval.remind', /business_type/, () => apiPost('approval.remind', OP_PARAMS(), token)],
    ['approval.transfer', /business_type/, () => apiPost('approval.transfer', OP_PARAMS(), token)],
    ['approval.detail', /kind/, () => apiPost('approval.detail', OP_PARAMS(), token)],
  ]
  for (const [op, msgRe, dispatch] of OPS) {
    test(`${op} 未挂 kind 时 400（引擎在册、无业务类型可派发）`, async () => {
      const { status, body } = await dispatch()
      assert.equal(status, 200, `业务失败仍走 HTTP 200 包络，实际 ${status}`)
      assert.equal(body.code, 400, `${op} 应返回 400（零注册 kind）：${JSON.stringify(body)}`)
      assert.match(String(body.msg), msgRe, `${op} 的错误消息须点名缺失入参：${body.msg}`)
    })
  }

// `approval.registry` 与上面九枚同属「引擎留作通用能力」的在册入口，
  // 但它是**只读**腿（下发当前挂载的 kind 注册表），故不适用上表 400 断言。
  // 零 domains 下正确语义＝返回空 kind 集合（前端审批类型筛选 tab 据此渲染「无类型」），
  // 不是抛错——与 `approval.center` 空列表那条同口径。
  test('approval.registry 零 domains 时下发空 kind 集合（只读腿，不得 400/500）', async () => {
    const { status, body } = await apiPost('approval.registry', {}, token)
    assert.equal(status, 200, `只读腿应 HTTP 200，实际 ${status}`)
    assert.equal(body.code, 0, `只读腿应成功：${JSON.stringify(body)}`)
    // handler：`response.json({ code: 0, msg: 'ok', data: REGISTRY_PUBLIC })` —— data 直接是数组
    const registry = body.data
    assert.ok(Array.isArray(registry), `registry 应为数组：${JSON.stringify(registry)}`)
    assert.equal(registry.length, 0, `domains 已清空 ⇒ 注册表应为空，实得 ${JSON.stringify(registry)}`)
  })
})
