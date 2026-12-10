// tests/approval_realtime.spec.ts — 审批中心 SSE 实时推送（@adonisjs/transmit）红线用例
// 方案单源：docs/方案/-admin-web审批中心SSE实时推送方案.md（D1/D2/D3）
//
// 覆盖面两段：
// ① HTTP 授权闸（打 bootstrap spawn 的 server 子进程）：
//    transmit v3 装机现查——subscribe 先跑 verifyAccess（拒绝即 false），通过后再查
//    storage.subscribe（uid 无开放流同样 false），两者同映射 400、成功 204。
//    故「有权但没开流」与「无权」不可混判：正向用例必须先 GET __transmit/events 开流。
// ② 进程内失效信号形状（spec 进程经 factory_helper 自 boot 一套完整 app：
//    preloads 含 #start/events ⇒ ApprovalListener 与 ApprovalRealtime 授权闸同进程注册，
//    emitter.emit('approval:completed') → broadcast 钩子可直接观测频道名与载荷形状）。
import { test } from '@japa/runner'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const nowISO = () => new Date().toISOString()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function loginAs(code: string) {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'auth.login', data: { code, nickname: 'SSE回归' } }),
  })
  const r = (await res.json()) as { code: number; msg: string; data?: { user_id: number; token: string } }
  if (r.code !== 0 || !r.data?.token) throw new Error(`登录失败: ${JSON.stringify(r)}`)
  return r.data
}

/** 打开 SSE 流（server 侧登记 uid→stream）。响应头即回，不 await 全文。 */
async function openStream(token: string | null, uid: string) {
  const headers: Record<string, string> = {}
  if (token) headers.Authorization = `Bearer ${token}`
  const p = fetch(`${BASE_URL}/__transmit/events?uid=${encodeURIComponent(uid)}`, { headers })
  // 只等请求发出+服务端建流，不等响应体（SSE 恒开）；失败在此暴露
  p.then((res) => { if (!res.ok) throw new Error(`开流失败 ${res.status}`) }).catch(() => {})
  await sleep(200)
  return p
}

async function postTransmit(path: 'subscribe' | 'unsubscribe', token: string | null, body: Record<string, string>) {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' }
  if (token) headers.Authorization = `Bearer ${token}`
  return fetch(`${BASE_URL}/__transmit/${path}`, { method: 'POST', headers, body: JSON.stringify(body) })
}

// ── 共享夹具（惰性一次建：老板店 + 无关用户）──
let fixture: null | {
  owner: { user_id: number; token: string }
  stranger: { user_id: number; token: string }
  teamId: number
} = null
async function getFixture() {
  if (fixture) return fixture
  const owner = await loginAs('code_rt_owner')
  const stranger = await loginAs('code_rt_stranger')
  const team = await Teams.create({
    name: 'SSE 回归店', address: '测试', status: 'active', sort_order: 0,
    created_by: owner.user_id, version: 1,
    created_at: nowISO(), updated_at: nowISO(),
  })
  await seedMember({
    teamId: team.id, userId: owner.user_id, role: 'owner', status: 'active', joinedAt: nowISO(),
  })
  fixture = { owner, stranger, teamId: team.id }
  return fixture
}

let uidSeq = 0
const nextUid = () => `japa-rt-${Date.now()}-${uidSeq++}`

test.group('审批中心 SSE — transmit 授权闸（HTTP 面）', () => {
  test('T1 匿名订阅受保护频道 → 400（requireUser 抛错被闸 catch，fail-closed）', async ({ assert: a }) => {
    const { teamId } = await getFixture()
    const res = await postTransmit('subscribe', null, { uid: nextUid(), channel: `approval/team/${teamId}` })
    a.equal(res.status, 400, `匿名必须拒订，实际 ${res.status}`)
  })

  test('T2 老板开流后订阅本店频道 → 204；退订 → 204', async ({ assert: a }) => {
    const { owner, teamId } = await getFixture()
    const uid = nextUid()
    const streamP = await openStream(owner.token, uid)
    const sub = await postTransmit('subscribe', owner.token, { uid, channel: `approval/team/${teamId}` })
    a.equal(sub.status, 204, `老板订阅本店必须放行，实际 ${sub.status}`)
    const unsub = await postTransmit('unsubscribe', owner.token, { uid, channel: `approval/team/${teamId}` })
    a.equal(unsub.status, 204)
    streamP.body?.cancel().catch(() => {})
  })

  test('T3 无关用户（有开放流、零成员零授权）订阅他店频道 → 400', async ({ assert: a }) => {
    const { stranger, teamId } = await getFixture()
    const uid = nextUid()
    const streamP = await openStream(stranger.token, uid)
    const sub = await postTransmit('subscribe', stranger.token, { uid, channel: `approval/team/${teamId}` })
    a.equal(sub.status, 400, `非成员必须拒订（与 approval.center 同口径），实际 ${sub.status}`)
    streamP.body?.cancel().catch(() => {})
  })

  test('T4 频道参数非法（approval/team/0 与 /abc）→ 400（Number 守卫先于权限判定）', async ({ assert: a }) => {
    const { owner } = await getFixture()
    const uid = nextUid()
    const streamP = await openStream(owner.token, uid)
    const r1 = await postTransmit('subscribe', owner.token, { uid, channel: 'approval/team/0' })
    a.equal(r1.status, 400)
    const r2 = await postTransmit('subscribe', owner.token, { uid, channel: 'approval/team/abc' })
    a.equal(r2.status, 400)
    streamP.body?.cancel().catch(() => {})
  })

  test('T5 v3 无 publish 端点自证：POST __transmit/publish → D8 收口 body.code=404（原「裸端点必封」项消解）', async ({ assert: a }) => {
    const res = await fetch(`${BASE_URL}/__transmit/publish`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ channel: 'approval/team/1', payload: {} }),
    })
    // D8 全局异常处理器把路由 404 统一收口为 HTTP 200 + {code:404}（app/exceptions/handler.ts），
    // 与 POST /api 契约同款——判据取 body.code。
    const body = (await res.json().catch(() => null)) as { code?: number } | null
    a.equal(body?.code, 404, `transmit v3 controllers 仅 event_stream/subscribe/unsubscribe 三件，publish 必须路由不存在，实际 HTTP ${res.status} body ${JSON.stringify(body)}`)
  })
})

test.group('审批中心 SSE — 终态失效信号（进程内总线形状）', () => {
  test('T6 终态 emit → 该店频道 broadcast 仅失效信号（载荷零业务数据）', async ({ assert: a }) => {
    const { teamId, owner } = await getFixture()
    const emitter = (await import('@adonisjs/core/services/emitter')).default
    // 实例单源＝services/main（与 controller 同枚；container.make 在双 boot 下会拿到孤儿实例，见 ApprovalRealtime 文件头）
    const transmit = (await import('@adonisjs/transmit/services/main')).default
    const seen: Array<{ channel: string; payload: any }> = []
    const off = transmit.on('broadcast', (e: any) => { seen.push(e) })
    try {
      await emitter.emit('approval:completed', {
        businessType: 'expense', businessId: 421, teamId,
        finalStatus: 'approved', actorId: owner.user_id, comment: null,
      })
      for (let i = 0; i < 20 && seen.length === 0; i++) await sleep(25)
      a.equal(seen.length, 1, `终态必须且只广播一次，实际 ${seen.length}`)
      a.equal(seen[0]!.channel, `approval/team/${teamId}`)
      const p = seen[0]!.payload
      a.equal(p.kind, 'approval:completed')
      a.equal(p.businessType, 'expense')
      a.equal(p.businessId, 421)
      a.equal(p.finalStatus, 'approved')
      a.equal(p.actorId, owner.user_id)
      a.ok(typeof p.ts === 'string' && !Number.isNaN(Date.parse(p.ts)), 'ts 必须为 ISO 串')
      // D2 红线：仅失效信号——载荷不得携带任何单据业务数据字段
      a.deepEqual(Object.keys(p).sort(), ['actorId', 'businessId', 'businessType', 'finalStatus', 'kind', 'ts'])
    } finally {
      off()
    }
  })

  test('T7 推进腿（advanced:true 且终态缺失）不广播；真实中间节点推进（advanced 且 finalStatus 非空）广播——失效信号=任何状态变更都该刷', async ({ assert: a }) => {
    const { teamId, owner } = await getFixture()
    const emitter = (await import('@adonisjs/core/services/emitter')).default
    const transmit = (await import('@adonisjs/transmit/services/main')).default
    const seen: Array<{ channel: string; payload: any }> = []
    const off = transmit.on('broadcast', (e: any) => { seen.push(e) })
    try {
      // 真实形态（RequestService.ts:668 现查）：advanced 腿携带 finalStatus:'approved'。
      // 失效信号语义下推进也必须推——下一节点审批人的待办恰在此刻变化。
      await emitter.emit('approval:completed', {
        businessType: 'stock', businessId: 422, teamId,
        finalStatus: 'approved', actorId: owner.user_id, comment: null,
        advanced: true, nextNodeSeq: 2,
      })
      for (let i = 0; i < 20 && seen.length === 0; i++) await sleep(25)
      a.equal(seen.length, 1, `推进腿必须广播失效信号，实际 ${seen.length}`)
      a.equal(seen[0]!.channel, `approval/team/${teamId}`)

      // 文档红线形态：advanced 且 finalStatus==null → ApprovalListener early-return 挡下，不广播
      const mark = seen.length
      await emitter.emit('approval:completed', {
        businessType: 'stock', businessId: 423, teamId,
        finalStatus: null as any, actorId: owner.user_id, comment: null,
        advanced: true, nextNodeSeq: 3,
      })
      await sleep(100)
      a.equal(seen.length, mark, 'advanced 且终态缺失的腿绝不广播')
    } finally {
      off()
    }
  })
})
