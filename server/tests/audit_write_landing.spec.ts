// tests/audit_write_landing.spec.ts — 写侧 6 枚保留域 action 的审计落库运行态腿（批次 WB50）
//
// 判据分工（两层各证一件事，禁混谈）：
//   · 静态层 = `tests/test_audit_coverage_guard.py`（G-AUDT-1，「乙」口径）
//     只执法「handler 源码体内可见 `audit(`」；它证不了落库形态。
//   · 运行态层 = 本档：真 HTTP dispatch 打 `POST /api`，跑完读 `audit_logs` 逐枚断言
//     行在不在、`target_type` 对不对、before/after 谁空谁非空、快照里有没有凭据明文。
//
// 为什么静态层不够（必须靠运行态才抓得住的错）：
//   ① 变更前快照的**取序**——快照若写在 `save()` 之后，源码照样有 `audit(`，
//      静态判绿，库里 before==after 等于没审计。本档对 notify_channel.toggle
//      断言 before.status 与 after 相反，就是钉这条。
//   ② **删除腿的 after**——`audit(..., before, null)` 写成 `audit(..., before, row.toJSON())`
//      后 Lucid 已 delete，快照可能仍非空。本档对 notify_channel.del 断言 after IS NULL。
//
// 【零外网】notify_channel.save 走飞书型只落配置行（发送腿是 notify_channel.testSend，本档不调）；
//   webhook_url 用 https://open.feishu.cn/ 合法前缀 + 哨兵 token，专用于验脱敏：
//   哨兵串必须不出现在 audit_logs.before／audit_logs.after 里。
//
// 【店归属口径】本批保留 6 枚写行都无店归属（全局资产或 team_id=null 池）⇒ 审计 team_id
//   必须 NULL，带上反而造假归属。
//
// 【全局副作用自清理】notification_point_configs 是跨店共享配置表，本档用自建点位并在收尾
//   按主键删回零行；notify_channels 的通道行由本档自身的 del 腿删净（save→save→toggle→del
//   成对闭环），不给其它 spec 的 dispatch 留可外发通道。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'
import { login, q } from './helpers'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const NotificationPointConfigs = (await import('../app/models/NotificationPointConfigs.js')).default

const TAG = `aw50-${process.pid}`
const nowISO = () => new Date().toISOString()

/** 真 HTTP dispatch：POST /api 包络 {code,msg,data} */
async function api(token: string, action: string, data: Record<string, unknown> = {}): Promise<any> {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  return res.json()
}

/** 按 action+主键取审计行（升序），带 before/after 原文 */
async function auditRows(action: string, targetId: number, sinceId = 0) {
  return q<{ id: number; user_id: number | null; team_id: number | null; target_type: string | null; before: string | null; after: string | null }>(
    'SELECT `id`, `user_id`, `team_id`, `target_type`, `before`, `after` FROM `audit_logs` WHERE `action` = ? AND `target_id` = ? AND `id` > ? ORDER BY `id`',
    action,
    targetId,
    sinceId,
  )
}

/** 审计表当前最大主键：给「同主键可被他档复用」的配置行划定本档新写的行 */
async function maxAuditId() {
  const r = await q<{ m: number | null }>('SELECT MAX(`id`) AS m FROM `audit_logs`')
  return Number(r[0]!.m ?? 0)
}

/** 恰一枚审计 + 形态断言；返回该行（before/after 已是 JSON 字符串或 NULL） */
async function oneAudit(
  action: string,
  targetId: number,
  targetType: string,
  /** 操作人的 **members.id**（ctx.auth_user.id 归一后的域），非 users.id */
  actorSeatId: number,
  teamId?: number | null,
) {
  const rows = await auditRows(action, targetId)
  assert.equal(rows.length, 1, `${action} 应落恰 1 枚审计，实际 ${rows.length} 枚`)
  const row = rows[0]!
  assert.equal(row.target_type, targetType, `${action} 的 target_type 应为 ${targetType}`)
  assert.equal(
    row.user_id,
    actorSeatId,
    `${action} 的审计 user_id 应为操作人（NULL＝ctx 归一化失效，见 audit.ts P0 修复注释）`,
  )
  if (teamId !== undefined) {
    assert.equal(row.team_id, teamId, `${action} 的审计 team_id 应为 ${teamId}`)
  }
  return row
}

/** 全局资产腿：写行本就无店归属 ⇒ 审计 team_id 必须为 NULL（禁造出假归属） */
function assertNoTeam(row: { team_id: number | null }, action: string) {
  assert.equal(row.team_id, null, `${action} 是全局资产腿，审计 team_id 应为 NULL`)
}

const json = (raw: string | null, what: string) => {
  assert.notEqual(raw, null, `${what} 应非空`)
  return JSON.parse(raw as string) as Record<string, unknown>
}

test.group('写侧审计落库（批次 WB50·6 枚）', (group) => {
  let token = ''
  /** users.id —— login 返回的登录者身份，仅用于建店与清理 */
  let userId = 0
  /** members.id —— 审计 user_id／notify_channels.user_id 的取值域（ctx.auth_user.id 归一后即此域） */
  let seatId = 0
  let teamId = 0
  const pointConfigIds: number[] = []

  group.setup(async () => {
    const who = await login(`${TAG}-boss`, 'WB50老板')
    userId = who.data.user_id
    token = who.data.token
    const team = await Teams.create({
      name: `${TAG}-店`, address: '测试', status: 'active', sort_order: 0,
      created_by: userId, version: 1, created_at: nowISO(), updated_at: nowISO(),
    })
    const seat = await seedMember({
      teamId: team.id, userId: userId, role: 'owner', status: 'active', joinedAt: nowISO(),
    })
    seatId = Number(seat.id)
    teamId = team.id
  })

  group.teardown(async () => {
    // 点位配置是跨店共享表：按本档自建主键删回零行，不给后续 spec 留脏配置
    for (const id of pointConfigIds) await NotificationPointConfigs.query().where('id', id).delete()
  })

  // ── notify_point.save（1 枚；配置表跨店共享，主键入清理名单） ──
  test('notify_point.save 新建腿 → before 空；修改腿 → before 非空', async () => {
    // 配置行按 notify_type 唯一，id 可能被同库其它 spec 先写过 ⇒ 本档只断言「本档这两腿新落的行」
    const since = await maxAuditId()
    const c = await api(token, 'notify_point.save', {
      notify_type: 'approval_pending', enabled: false, external: true, cc_user_ids: [], wechat_rate_limit_seconds: 180,
    })
    assert.equal(c.code, 0, `notify_point.save 应成功：${JSON.stringify(c)}`)
    const id = Number(c.data.id)
    assert.ok(id > 0, `应返回配置主键，实际 ${JSON.stringify(c.data)}`)
    pointConfigIds.push(id)

    const first = await auditRows('notify_point.save', id, since)
    assert.equal(first.length, 1, `本档第一腿应新落 1 枚，实际 ${first.length}`)
    const f = first[0]!
    assert.equal(f.target_type, 'notification_point_configs', 'target_type 应为配置表复数名')
    assert.equal(f.user_id, seatId, '审计 user_id 应为操作人（席位域，见 auth_extract middleware 归一注释）')
    assert.match(JSON.stringify(json(f.after, 'notify_point.save after').notify_type), /approval_pending/)

    const u = await api(token, 'notify_point.save', {
      notify_type: 'approval_pending', enabled: true, external: false, cc_user_ids: [], wechat_rate_limit_seconds: 200,
    })
    assert.equal(u.code, 0, `notify_point.save 修改腿应成功：${JSON.stringify(u)}`)
    assert.equal(Number(u.data.id), id, '同点位再存应命中同一行')

    const rows = await auditRows('notify_point.save', id, since)
    assert.equal(rows.length, 2, `本档两腿各留 1 枚，实际 ${rows.length}`)
    const second = rows[1]!
    const before = json(second.before, 'notify_point.save 修改 before')
    const after = json(second.after, 'notify_point.save 修改 after')
    assert.equal(before.enabled, false, 'before 须留住上一步写入的 enabled=false')
    assert.equal(after.enabled, true, 'after 须是本次写入的 enabled=true')
  })

  // ── notify_channel（3 枚：save 新建／save 修改／toggle／del，且验凭据脱敏） ──
  const SENTINEL = `${TAG}-feishu-hook-token`
  let channelId = 0

  test('notify_channel.save 新建腿 → before 空且快照不落 webhook 明文', async () => {
    const c = await api(token, 'notify_channel.save', {
      user_id: seatId, channel_type: 'feishu', scope: 'approval',
      webhook_url: `https://open.feishu.cn/open-apis/bot/v2/hot/${SENTINEL}`,
    })
    assert.equal(c.code, 0, `新建通道应成功：${JSON.stringify(c)}`)
    channelId = Number(c.data.id)
    assert.ok(channelId > 0, `应返回通道主键，实际 ${JSON.stringify(c.data)}`)

    const row = await oneAudit('notify_channel.save', channelId, 'notify_channels', seatId)
    assertNoTeam(row, 'notify_channel.save')
    assert.equal(row.before, null, '新建腿的 before 应为 NULL')
    const after = json(row.after, 'notify_channel.save after')
    assert.ok(
      typeof after.webhook_url === 'string' && after.webhook_url.endsWith('***redacted***'),
      `webhook_url 末段须折成 ***redacted***，实际 ${JSON.stringify(after.webhook_url)}`,
    )
    const raw = `${row.before ?? ''}${row.after ?? ''}`
    assert.ok(!raw.includes(SENTINEL), '审计快照禁落 hook token 明文（越权可读即凭据泄露）')
  })

  test('notify_channel.save 修改腿 → before 留住旧通道且同样脱敏', async () => {
    assert.ok(channelId > 0, '依赖上例的通道')
    const u = await api(token, 'notify_channel.save', {
      id: channelId, user_id: seatId, channel_type: 'feishu', scope: 'notify',
      webhook_url: `https://open.feishu.cn/open-apis/bot/v2/hot/${SENTINEL}`,
    })
    assert.equal(u.code, 0, `修改通道应成功：${JSON.stringify(u)}`)

    const rows = await auditRows('notify_channel.save', channelId)
    assert.equal(rows.length, 2, `两腿各留 1 枚，实际 ${rows.length}`)
    const before = json(rows[1]!.before, 'notify_channel.save 修改 before')
    assert.equal(before.scope, 'approval', 'before 须是改前的 scope=approval')
    assert.ok(!`${rows[1]!.before}${rows[1]!.after}`.includes(SENTINEL), '修改腿两枚快照都不得落 token 明文')
  })

  test('notify_channel.toggle → before/after 状态相反', async () => {
    assert.ok(channelId > 0, '依赖上例的通道')
    const t = await api(token, 'notify_channel.toggle', { id: channelId })
    assert.equal(t.code, 0, `toggle 应成功：${JSON.stringify(t)}`)

    const row = await oneAudit('notify_channel.toggle', channelId, 'notify_channels', seatId)
    const before = json(row.before, 'toggle before')
    const after = json(row.after, 'toggle after')
    assert.notEqual(before.status, after.status, '启停腿的 before/after 必须相反，同名＝快照取序错')
    assert.equal(after.status, 'disabled')
  })

  test('notify_channel.del → after 空、before 留旧行且脱敏', async () => {
    assert.ok(channelId > 0, '依赖上例的通道')
    const d = await api(token, 'notify_channel.del', { id: channelId })
    assert.equal(d.code, 0, `删除通道应成功：${JSON.stringify(d)}`)

    const row = await oneAudit('notify_channel.del', channelId, 'notify_channels', seatId)
    assert.equal(row.after, null, '删除腿的 after 应为 NULL')
    assert.equal(json(row.before, 'del before').id, channelId)
    assert.ok(!`${row.before}`.includes(SENTINEL), '删除快照同样不得落 token 明文')

    const left = await q<{ c: number }>('SELECT COUNT(*) AS c FROM `notify_channels` WHERE `id` = ?', channelId)
    assert.equal(Number(left[0]!.c), 0, '本批通道行须由 del 腿删净')
  })

  // ── form_schema.save／form_mount.save（各 1 枚；挂载只钉本档自建店，不串其它店） ──
  let schemaId = 0

  test('form_schema.save 新建腿 → before 空', async () => {
    const s = await api(token, 'form_schema.save', {
      name: `${TAG}-表单`, description: 'WB50 审计腿',
      form_rules: [{ field: 'note', title: '备注', type: 'text', required: false }],
    })
    assert.equal(s.code, 0, `建表单应成功：${JSON.stringify(s)}`)
    schemaId = Number(s.data.id)
    assert.ok(schemaId > 0, `应返回表单主键，实际 ${JSON.stringify(s.data)}`)

    const row = await oneAudit('form_schema.save', schemaId, 'form_schemas', seatId)
    assertNoTeam(row, 'form_schema.save')
    assert.equal(row.before, null, '新建腿的 before 应为 NULL')
    assert.equal(json(row.after, 'form_schema.save after').name, `${TAG}-表单`)
  })

  test('form_schema.save 修改腿 → before 留住旧 description', async () => {
    assert.ok(schemaId > 0, '依赖上例的表单')
    const u = await api(token, 'form_schema.save', {
      id: schemaId, name: `${TAG}-表单`, description: '改后说明',
      form_rules: [{ field: 'note', title: '备注', type: 'text', required: false }],
    })
    assert.equal(u.code, 0, `改表单应成功：${JSON.stringify(u)}`)

    const rows = await auditRows('form_schema.save', schemaId)
    assert.equal(rows.length, 2, `两腿各留 1 枚，实际 ${rows.length}`)
    assert.equal(json(rows[1]!.before, 'form_schema.save 修改 before').description, 'WB50 审计腿')
    assert.equal(json(rows[1]!.after, 'form_schema.save 修改 after').description, '改后说明')
  })

  test('form_mount.save → before 空、after 指回本表单', async () => {
    assert.ok(schemaId > 0, '依赖上例的表单')
    const p = await api(token, 'form_schema.publish', { id: schemaId })
    assert.equal(p.code, 0, `发布表单应成功：${JSON.stringify(p)}`)

    const m = await api(token, 'form_mount.save', {
      // canon `form_mount_slot` 现只余 task_complete ⇒ 换该槽位（审计落点形状不变）。
      slot: 'task_complete', schema_id: schemaId,
      version: p.data.current_version, ref_type: 'store', ref_id: teamId,
    })
    assert.equal(m.code, 0, `店级挂载应成功：${JSON.stringify(m)}`)
    const id = Number(m.data.id)
    assert.ok(id > 0, `应返回挂载主键，实际 ${JSON.stringify(m.data)}`)

    const row = await oneAudit('form_mount.save', id, 'form_mounts', seatId)
    assert.equal(row.before, null, '新建挂载的 before 应为 NULL')
    assert.equal(json(row.after, 'form_mount.save after').schema_id, schemaId)
  })

  // ── 收口：6 枚 action 在本档确实各落了审计（等式账，禁漏枚） ──
  test('账面对齐 → 本批 6 枚 action 名在 audit_logs 全部可查', async () => {
    const acts = [
      'notify_point.save', 'notify_channel.save', 'notify_channel.toggle', 'notify_channel.del',
      'form_schema.save', 'form_mount.save',
    ]
    const got: string[] = []
    for (const a of acts) {
      const r = await q<{ c: number }>('SELECT COUNT(*) AS c FROM `audit_logs` WHERE `action` = ?', a)
      if (Number(r[0]!.c) > 0) got.push(a)
    }
    const missing = acts.filter((a) => !got.includes(a))
    assert.deepEqual(missing, [], `以下写侧 action 未留下任何审计行：${missing.join('、')}`)
    assert.equal(got.length, 6, `本批 6 枚 action 应全部可查，实际 ${got.length} 枚`)
  })
})
