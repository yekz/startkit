// tests/notification_backfill_orig_to.spec.ts — 抄送副本「原收件人」回填命令判据验收
// 承载：`server/commands/notification_backfill_orig_to.ts`（`node ace notify:backfill-orig-to`）
// 七条判据按  生产只读现查的真实行形态复刻（行号注在各例内）：
//   A 一主行×两副本（生产 #1→#2 #3）——同一次 createNotification 有多个抄送人，主行被两条副本共同认领
//   B 同秒两主行·正文不同（生产 #13/#15→#14/#16）——内容逐字等值即可唯一配对
//   C 同秒两主行·正文逐字相同而 data_json 不同（生产 #19/#21→#20/#22）——负载逐字等值（剥 orig_to）定归属
//   D 负例：正文与负载（剥 orig_to）全同、收件人不同——判据零可判别信息，必跳过并禁猜
//   E 幂等：改写后重跑该行不再命中
//   F 原收件人现名仍为空/占位——跳过，绝不造「猜名」兜底
//   G dry-run 只打对照、零写入
// 断言一律按「我自己那几行的归属与两列取值」写，不写全表绝对计数（同机并发会话共享测试库时绝对数不可靠）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import db from '@adonisjs/lucid/services/db'
import { runBackfill } from '../commands/notification_backfill_orig_to.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'

const Teams = (await import('../app/models/Teams.js')).default
const Users = (await import('../app/models/Users.js')).default
const Notifications = (await import('../app/models/Notifications.js')).default

const PLACEHOLDER = '微信用户'
const SUFFIX = `（原收件人：${PLACEHOLDER}）`
/** 同一批整点提醒的行落在同一秒（生产形态），固定串保证测试内所有行同刻 */
const AT = '2026-09-30 08:30:00'

type Ctx = {
  teamId: number
  u31: number // 骆洲
  u30: number // 坤坤
  cc: number // 抄送人（叶子烟）
  uPh: number // 现名仍占位的收件人
  ids: number[]
}

let ctx: Ctx

async function seed(row: { userId: number; content: string; data?: Record<string, unknown> | null }): Promise<number> {
  const created = await Notifications.create({
    user_id: row.userId,
    actor_user_id: null,
    team_id: ctx.teamId,
    notify_type: 'task_remind',
    title: '待完成',
    content: row.content,
    page: 'pages/task/detail',
    data_json: row.data == null ? null : JSON.stringify(row.data),
    channels: JSON.stringify(['inbox']),
    sent_channels: JSON.stringify([]),
    dispatch_status: 'skipped',
    retry_count: 0,
    last_error: null,
    created_at: AT,
    updated_at: AT,
  } as any)
  const id = Number(created.id)
  ctx.ids.push(id)
  return id
}

/** 主行（不带后缀） */
const main = (userId: number, content: string, data: Record<string, unknown>) =>
  seed({ userId, content, data })
/** 抄送副本（正文加后缀、负载叠 orig_to 占位）——生产 notification.ts:353 的真实形态 */
const copy = (mainContent: string, data: Record<string, unknown>) =>
  seed({ userId: ctx.cc, content: `${mainContent}${SUFFIX}`, data: { ...data, orig_to: { value: PLACEHOLDER } } })

async function readBack(id: number): Promise<{ content: string; origTo: string }> {
  const res = await db.rawQuery('SELECT `content`, `data_json` FROM `notifications` WHERE `id` = ? LIMIT 1', [id])
  const r: any = (Array.isArray(res) ? res[0] : res)[0]
  const data = JSON.parse(String(r.data_json ?? '{}'))
  return { content: String(r.content), origTo: String(data?.orig_to?.value ?? '') }
}

const run = async (write: boolean) => {
  const logs: string[] = []
  const out = await runBackfill(db, { write, limit: 500, log: (m) => logs.push(m) })
  return { ...out, logs }
}

test.group('NotifyBackfillOrigTo', (group) => {
  group.setup(async () => {
    const stamp = `${Date.now()}-${process.pid}`
    const owner = await Users.create({ openid: `bf-owner-${stamp}`, nickname: '回填测试老板' } as any)
    const team = await Teams.create({
      name: `回填判据店-${stamp}`, address: 'x', status: 'active', sort_order: 0, created_by: owner.id, version: 1,
    } as any)
    const mk = async (name: string) =>
      Number((await Users.create({ openid: `bf-${name}-${stamp}`, nickname: name, display_name: name } as any)).id)
    const u31 = await mk('骆洲')
    const u30 = await mk('坤坤')
    const cc = await mk('叶子烟')
    const uPh = Number((await Users.create({
      openid: `bf-ph-${stamp}`, nickname: PLACEHOLDER, display_name: PLACEHOLDER,
    } as any)).id)
    ctx = { teamId: Number(team.id), u31, u30, cc, uPh, ids: [] }
  })

  group.teardown(async () => {
    await Notifications.query().where('team_id', ctx.teamId).delete()
    await Users.query().whereIn('id', [ctx.u31, ctx.u30, ctx.cc, ctx.uPh]).delete()
    await Teams.query().where('id', ctx.teamId).delete()
  })

  /** 每个用例收尾清掉自己灌的行，避免后例被前例的跳过项污染 */
  const purge = async () => {
    if (ctx.ids.length) await Notifications.query().whereIn('id', ctx.ids).delete()
    ctx.ids = []
  }

  test('A 一主行两副本：两条副本同落该主行的收件人真名（生产 #1→#2 #3 形态）', async () => {
    const content = '冷柜温度检查待完成，请及时处理'
    const data = { thing1: { value: '冷柜温度检查' } }
    await main(ctx.u31, content, data)
    const c1 = await copy(content, data)
    const c2 = await copy(content, data)

    const r = await run(true)
    assert.ok(r.changed >= 2, `两条副本皆应改写，实得 changed=${r.changed}`)
    for (const id of [c1, c2]) {
      const back = await readBack(id)
      assert.ok(back.content.endsWith('（原收件人：骆洲）'), `#${id} content 未落真名：${back.content}`)
      assert.equal(back.origTo, '骆洲', `#${id} orig_to 未落真名`)
    }
    // 主行自身两列不得被改写
    const mainId = ctx.ids[0]
    assert.equal((await readBack(mainId!)).content, content, '主行 content 不该被动')
    await purge()
  })

  test('B 同秒两主行正文不同：各配各自主行（生产 #13/#15→#14/#16 形态）', async () => {
    const early = '2026-09-30 早班 09:00-17:30，请准时到岗'
    const full = '2026-09-30 通班 09:00-21:30，请准时到岗'
    await main(ctx.u31, early, { thing1: { value: '早班' } })
    const cEarly = await copy(early, { thing1: { value: '早班' } })
    await main(ctx.u30, full, { thing1: { value: '通班' } })
    const cFull = await copy(full, { thing1: { value: '通班' } })

    await run(true)
    assert.equal((await readBack(cEarly)).origTo, '骆洲', '早班副本应配早班主行')
    assert.equal((await readBack(cFull)).origTo, '坤坤', '通班副本应配通班主行')
    await purge()
  })

  test('C 同秒两主行正文逐字相同、负载不同：按 data_json 定归属（生产 #19/#21→#20/#22，本批升级点）', async () => {
    const content = '待完成，请及时处理（09:00）'
    const d31 = { thing1: { value: '上班打卡（早班）' }, thing2: { value: '待完成，请及时处理' } }
    const d30 = { thing1: { value: '上班打卡（通班）' }, thing2: { value: '待完成，请及时处理' } }
    await main(ctx.u31, content, d31)
    const c31 = await copy(content, d31)
    await main(ctx.u30, content, d30)
    const c30 = await copy(content, d30)

    const r = await run(true)
    assert.equal(
      (await readBack(c31)).origTo, '骆洲',
      `早班负载的副本须配到早班主行，不得按位置猜：changed=${r.changed} skipped=${JSON.stringify(r.skipped)}`,
    )
    assert.equal((await readBack(c30)).origTo, '坤坤', '通班负载的副本须配到通班主行')
    await purge()
  })

  test('D 负例：正文与负载（剥 orig_to）全同而收件人不同→跳过禁猜、该行逐字未动', async () => {
    const content = '待完成，请及时处理（13:00）'
    const data = { thing1: { value: '上班打卡（晚班）' } }
    await main(ctx.u31, content, data)
    await main(ctx.u30, content, data)
    const c = await copy(content, data)
    const before = await readBack(c)

    const r = await run(true)
    assert.ok(
      r.skipped.some((s) => s.id === c && s.why.includes('禁猜')),
      `须点名「禁猜」跳过：${JSON.stringify(r.skipped.filter((s) => s.id === c))}`,
    )
    assert.deepEqual(await readBack(c), before, '被跳过的行须逐字未动')
    await purge()
  })

  test('E 幂等：改写后的行不再命中', async () => {
    const content = '待完成，请及时处理（10:00）'
    const data = { thing1: { value: '上班打卡（忙通）' } }
    await main(ctx.u30, content, data)
    const c = await copy(content, data)
    const first = await run(true)
    assert.ok(first.skipped.every((s) => s.id !== c), `首轮须配到主行：${JSON.stringify(first.skipped)}`)

    const again = await run(true)
    assert.ok(!again.matchedIds.includes(c), `已回填行不应再次命中：${JSON.stringify(again.matchedIds)}`)
    assert.equal((await readBack(c)).origTo, '坤坤')
    await purge()
  })

  test('F 原收件人现名仍占位：跳过且不造猜名兜底', async () => {
    const content = '待完成，请及时处理（11:00）'
    const data = { thing1: { value: '上班打卡（忙晚）' } }
    await main(ctx.uPh, content, data)
    const c = await copy(content, data)

    const r = await run(true)
    assert.ok(
      r.skipped.some((s) => s.id === c && s.why.includes('占位')),
      `应点名占位：${JSON.stringify(r.skipped.filter((s) => s.id === c))}`,
    )
    assert.equal((await readBack(c)).origTo, PLACEHOLDER, '占位收件人不得被写成任何猜出来的名字')
    await purge()
  })

  test('G dry-run 只打对照、零写入', async () => {
    const content = '待完成，请及时处理（15:00）'
    const data = { thing1: { value: '下班打卡（晚班）' } }
    await main(ctx.u31, content, data)
    const c = await copy(content, data)

    const r = await run(false)
    assert.ok(r.matchedIds.includes(c), `dry-run 须命中该行：${JSON.stringify(r.matchedIds)}`)
    assert.ok(r.logs.some((l) => l.includes(`#${c}`)), '须打印改前/改后对照')
    assert.equal((await readBack(c)).origTo, PLACEHOLDER, 'dry-run 不得写库')
    await run(true)
    assert.equal((await readBack(c)).origTo, '骆洲', '同批加 --apply 后须落真名')
    await purge()
  })
})
