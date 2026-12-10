// tests/ai-ask-scope.spec.ts — P0 越权收窄：ai.ask 显式传店须校验收敛到「当前用户可见店集」（方案 B，静默收窄）
// 方案：docs/方案/-问AI-越权与知识库问题修复方案.md §3.1/§6
//
// 【用例自造基线】本档原先吃 `01_BaselineSeeder` 的固定主键（子静=4 / 叶子烟=6 / 门店主键 2 / 3），
// 该基线在「模板结构克隆」的测试库里并不存在（模板只有干净结构），且老板判据已随 SaaS 身份腿
// 迁到 `members`（role_id=内置老板档 ∧ status=active）。故改为在 setup 里自建：
//   子静 = A 店 staff active（**可见**）；B 店完全无她的成员行（**不可见**，用来做正向隔离探测）
//   叶子烟 = A 店 owner（全局聚合路径的可见店来源）
//   `ai_conversations.user_id` / `ai_messages.user_id` 是人员列（canon belongsTo members）
//   ⇒ 计数断言一律用 members.id。
//
// 环境双态兼容（本地有 key / CI 无 key 均须绿，理由见 kb-ai-inject.spec.ts 同款注释）：
//   可见性校验前置到 QWEN_API_KEY 检查之前（方案 §5 关键设计决定）→ 核心信号双侧一致：
//   - 不可见店 → 「暂无可见店铺」（冷态无 key 时本应走「AI 服务未配置」，若可见性未前置，
//     测不到此信号；热态有 key 时本应真调 AI 落会话，若未收窄 answer 不会是占位）——
//     ①本身即证明「可见性在 key 检查之前」。
//   - 可见店 / 空店 → 穿过可见性，answer ≠「暂无可见店铺」（冷态走「AI 服务未配置」fallback，
//     热态走真 AI；两者都不等于收窄信号）。
//   会话落库链路（可见店上下文构建 + 会话落库的完整验收）只存在于有 key 环境，本文件不硬断言，
//   由方案 §6 有 key 验收项覆盖；本文件只对「不可见店不落会话」做双侧一致强断言。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'

const AiConversations = (await import('../app/models/AiConversations.js')).default
const AiMessages = (await import('../app/models/AiMessages.js')).default
const Teams = (await import('../app/models/Teams.js')).default
const Members = (await import('../app/models/Members.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')

const nowISO = () => new Date().toISOString()
const TAG = `ai-scope-${process.pid}-${Date.now()}`

const NO_VISIBLE_ANSWER = '暂无可见店铺，无法回答'

/** 本档自造基线（见文件头注）：可见店 A / 不可见店 B / 两人各一枚席位主键 */
const SEED = {
  teamA: 0,
  teamB: 0,
  /** 子静的 members.id（A 店 staff active）；`ai_conversations.user_id` 用它计数 */
  zijingSeat: 0,
  yeToken: '',
}
let seeded: Promise<void> | null = null

async function ensureSeed() {
  if (!seeded) {
    seeded = (async () => {
      const ye = await loginToken(`${TAG}-ye`)
      const teamA = await Teams.create({
        name: `${TAG}-A店`, address: '测试', status: 'active', sort_order: 0,
        created_by: 0, version: 1, created_at: nowISO(), updated_at: nowISO(),
      })
      const teamB = await Teams.create({
        name: `${TAG}-B店`, address: '测试', status: 'active', sort_order: 0,
        created_by: 0, version: 1, created_at: nowISO(), updated_at: nowISO(),
      })
      const yeSeat = await seedMember({ teamId: teamA.id, userId: ye.userId, role: 'owner', status: 'active', joinedAt: nowISO() })
      const zj = await loginToken(`${TAG}-zj`)
      const zjSeat = await seedMember({ teamId: teamA.id, userId: zj.userId, role: 'staff', status: 'active', joinedAt: nowISO() })
      SEED.teamA = teamA.id
      SEED.teamB = teamB.id
      SEED.zijingSeat = Number(zjSeat.id)
      SEED.yeToken = ye.token
      assert.ok(Number(yeSeat.id) > 0)
    })()
  }
  return seeded
}

/** 降级登录（WECHAT_MOCK=1：code 即 openid）→ 返回 bearer token 与 users.id */
async function loginToken(code: string): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code }),
  })
  const body: any = await res.json()
  assert.equal(body.code, 0, `login 失败: ${JSON.stringify(body).slice(0, 200)}`)
  return { token: body.data.token as string, userId: Number(body.data.user_id) }
}

/** ai.ask 统一入口 */
async function ask(token: string, data: Record<string, unknown>) {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action: 'ai.ask', data }),
  })
  return res.json() as Promise<any>
}

async function conversationCount(userId: number, teamId: number | null): Promise<number> {
  let q = AiConversations.query().where('user_id', userId)
  if (teamId === null) q = q.whereNull('team_id')
  else q = q.where('team_id', teamId)
  const rows = await q.count('* as cnt')
  return Number((rows[0] as any).$extras?.cnt ?? 0)
}

async function messageCount(userId: number, teamId: number | null): Promise<number> {
  let q = AiMessages.query().where('user_id', userId)
  if (teamId === null) q = q.whereNull('team_id')
  else q = q.where('team_id', teamId)
  const rows = await q.count('* as cnt')
  return Number((rows[0] as any).$extras?.cnt ?? 0)
}

test.group('ai.ask 显式店可见性收窄（P0/方案 B）', (group) => {
  test('① 显式传不可见店 → 「暂无可见店铺」fallback，且不落会话（不抛店存在信息）', async () => {
    await ensureSeed()
    const token = (await loginToken(`${TAG}-zj`)).token
    const beforeConv = await conversationCount(SEED.zijingSeat, SEED.teamB)
    const beforeMsg = await messageCount(SEED.zijingSeat, SEED.teamB)

    const body = await ask(token, { team_id: SEED.teamB, question: 'B 店还有多少库存' })

    // 静默收窄：code=0（不是 403/404 店存在性探测），answer 为「暂无可见店铺」占位
    assert.equal(body.code, 0, `应 200 级空提示而非报错: ${JSON.stringify(body).slice(0, 300)}`)
    assert.equal(body.data.answer, NO_VISIBLE_ANSWER)
    assert.equal(body.data.fallback, true)
    // 越权请求提前拦截（可见性校验在 key 检查之前）→ 不落会话（防跨店会话污染）
    assert.equal(await conversationCount(SEED.zijingSeat, SEED.teamB), beforeConv, '越权店不得新增会话')
    assert.equal(await messageCount(SEED.zijingSeat, SEED.teamB), beforeMsg, '越权店不得新增消息')
  })

  test('② 显式传可见店 → 穿过可见性（answer 非「暂无可见店铺」）', async () => {
    await ensureSeed()
    const token = (await loginToken(`${TAG}-zj`)).token
    const body = await ask(token, { team_id: SEED.teamA, question: 'A 店还有什么库存物品吗' })

    assert.equal(body.code, 0, `可见店应正常返回: ${JSON.stringify(body).slice(0, 400)}`)
    // 可见店通过可见性校验 → 绝不出现「暂无可见店铺」（该信号只由可见店集为空触发）
    assert.notEqual(body.data.answer, NO_VISIBLE_ANSWER)
  })

  test('③ 空店（owner 全局聚合）→ 穿过可见性（answer 非「暂无可见店铺」）', async () => {
    await ensureSeed()
    const body = await ask(SEED.yeToken, { question: '总共有几家店' })

    assert.equal(body.code, 0)
    // 全局聚合路径不受收窄影响（可见店单源解析出 A 店，非空即通过）
    assert.notEqual(body.data.answer, NO_VISIBLE_ANSWER)
  })

  group.teardown(async () => {
    if (!seeded) return
    for (const tid of [SEED.teamA, SEED.teamB]) {
      await AiMessages.query().where('team_id', tid).delete()
      await AiConversations.query().where('team_id', tid).delete()
      await Members.query().where('team_id', tid).delete()
      await Teams.query().where('id', tid).delete()
    }
  })
})
