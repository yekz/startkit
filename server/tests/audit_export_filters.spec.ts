// server/tests/audit_export_filters.spec.ts — 审计列表/导出的时间范围与结果筛选锚点（批 L-11 乙裁）
//
// 缺陷形状（本批片 3 收敛时现查到）：后台「操作审计」页有三个筛选控件（起始日期／结束日期／结果），
//   端上把 `date_from`/`date_to`/`result` 发出来了，但服务端 `audit.list` 与 `audit.export` 的过滤块
//   从不读这三枚键 ⇒ 控件是摆设：选了 5 月，列表与导出的 CSV 仍是全量。
//   而 `auditExportSchema` 的注释写着「同 list 过滤」＝登记与产物同源撒谎的第二例。
// 修法：controller 侧把两处的过滤合并成**同一个** `applyAuditFilters` 漏斗（禁两处镜像），
//   并在其中真读三枚键；schema 侧把三枚键入册（list 与 export 同集）。
// 本文件钉的是该修法**会静默失效**的四面：
//   1. 边界日漏行——`date_to` 若写成 `< date_to`（半开），结束日当天的留痕永远导不出来，
//      用例数照样绿（只要窗口内还有别的行）＝修复看着生效；故必须拿「恰好等于 date_to 那天」的行断言；
//   2. 两腿分叉——只给 `.list` 加过滤、`.export` 忘加＝端上「导出＝所见」承诺失效，
//      故断言同一组筛选下 `list.total === export.count`（同源漏斗的直接可观察面）；
//   3. result 值集漂移——下拉五枚动作动词与服务端映射须同源，改一侧不改另一侧＝选了没结果；
//   4. 越界/畸形入参不得把范围「放大」——非 YYYY-MM-DD 串须被忽略（回全量），不能落进 SQL 当条件。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { login } from './helpers'
import { BASE_URL } from './bootstrap.js'

const nowISO = () => new Date().toISOString()
const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const AuditLogs = (await import('../app/models/AuditLogs.js')).default

async function api(token: string, action: string, data: Record<string, unknown>) {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  return res.json() as Promise<{ code: number; msg: string; data: any }>
}

/** 下拉值集＝admin-web `AuditView.vue::resultOptions` 逐字同源（第 3 面：改一侧不改另一侧即红） */
const RESULT_OPTIONS = ['approved', 'rejected', 'created', 'updated', 'deleted']

/** 播种窗口：固定历史日期，与「今天」无关（时间冻结类改造不影响本文件） */
const D_MAY_10 = '2026-05-10'
const D_MAY_20 = '2026-05-20'
const D_JUN_05 = '2026-06-05'

test.group('审计列表与导出 · 时间范围/结果筛选（批L-11 乙裁）', (group) => {
  let token: string
  let userId: number
  let teamId: number

  group.setup(async () => {
    const boss = await login('l11-audit-filter-boss', 'L11 审计筛选老板')
    token = boss.data.token
    userId = boss.data.user_id
    const team = await Teams.create({
      name: 'L11 审计筛选店', address: '测试', status: 'active',
      sort_order: 0, created_by: userId, version: 1,
      created_at: nowISO(), updated_at: nowISO(),
    })
    await seedMember({
      teamId: team.id, userId: userId, role: 'owner',
      status: 'active', joinedAt: nowISO(),
    })
    teamId = Number(team.id)

    // 六行：三天 × （create 类 / delete 类），created_at 走东八区 datetime 串
    const seed: Array<[string, string]> = [
      ['item.create', `${D_MAY_10} 09:00:00`],
      ['item.delete', `${D_MAY_10} 18:00:00`],
      ['item.update', `${D_MAY_20} 11:00:00`],
      ['review.approve', `${D_MAY_20} 13:00:00`],
      ['item.create', `${D_JUN_05} 09:30:00`],
      ['task.reject', `${D_JUN_05} 21:00:00`],
    ]
    for (const [action, at] of seed) {
      await AuditLogs.create({
        team_id: teamId, user_id: userId, on_behalf_of: null,
        action, target_type: 'item', target_id: 1,
        before: null, after: null, created_at: at,
      } as any)
    }
  })

  test('时间范围含边界：date_to 当天那行的留痕必须出现（半开区间即静默漏行）', async () => {
    const r = await api(token, 'audit.export', {
      team_id: teamId, date_from: D_MAY_10, date_to: D_MAY_10,
    })
    assert.equal(r.code, 0, `导出应成功，msg=${r.msg}`)
    assert.equal(r.data.count, 2, `${D_MAY_10} 当天播种 2 行（09:00 与 18:00），闭区间须都命中`)
    const rows = await api(token, 'audit.list', {
      team_id: teamId, date_from: D_MAY_10, date_to: D_MAY_10, page_size: 50,
    })
    assert.equal(rows.code, 0, `列表应成功，msg=${rows.msg}`)
    assert.equal(rows.data.total, 2, '列表在同窗口下须与导出同数')
    assert.deepEqual(rows.data.logs.map((l: any) => String(l.created_at).slice(0, 10)).sort(),
      [D_MAY_10, D_MAY_10], '列表返回行须全落在窗口内')
  })

  test('窗口挪到两枚边界之外＝空集（证明筛选真的收敛行集，而非恒全量 6）', async () => {
    const only = await api(token, 'audit.export', {
      team_id: teamId, date_from: D_MAY_20, date_to: D_MAY_20,
    })
    assert.equal(only.data.count, 2, '仅 5-20 那天：item.update + review.approve')
    const none = await api(token, 'audit.export', {
      team_id: teamId, date_from: '2026-07-01', date_to: '2026-07-31',
    })
    assert.equal(none.data.count, 0, '窗口外须 0 行；非 0＝三枚键根本没进查询')
    const all = await api(token, 'audit.export', { team_id: teamId })
    assert.equal(all.data.count, 6, '不传筛选＝现状全量不回归')
  })

  test('result 下拉逐值生效且与下拉值集同源（第 3 面：五枚各有归属，缺映射即恒全量）', async () => {
    const expectCount: Record<string, number> = {
      approved: 1, // review.approve
      rejected: 1, // task.reject
      created: 2,  // item.create ×2
      updated: 1,  // item.update
      deleted: 1,  // item.delete
    }
    assert.deepEqual(RESULT_OPTIONS.slice().sort(), Object.keys(expectCount).sort(),
      '锚点内的值集须与 resultOptions 逐字同集（新增第五枚/改名须同步改端上与映射）')
    let sum = 0
    for (const v of RESULT_OPTIONS) {
      const r = await api(token, 'audit.export', { team_id: teamId, result: v })
      assert.equal(r.code, 0, `result=${v} 导出应成功，msg=${r.msg}`)
      assert.equal(r.data.count, expectCount[v], `result=${v} 命中数`)
      sum += r.data.count
      const l = await api(token, 'audit.list', { team_id: teamId, result: v, page_size: 50 })
      assert.equal(l.data.total, expectCount[v], `result=${v} 列表须同数`)
      for (const log of l.data.logs) {
        assert.ok(String(log.action).includes(
          ({ approved: 'approve', rejected: 'reject', created: 'create', updated: 'update', deleted: 'delete' } as Record<string, string>)[v!]!),
          `result=${v} 不得放行 action=${log.action}（映射漂了）`)
      }
    }
    assert.equal(sum, 6, '五枚下拉命中数之和＝全量＝值集对 action 空间全覆盖，无漏项')
  })

  test('导出与列表同一漏斗：同组筛选下 count 恒等（第 2 面：只改一腿即红）', async () => {
    const combos: Array<Record<string, unknown>> = [
      { team_id: teamId, date_from: D_MAY_10, date_to: D_JUN_05 },
      { team_id: teamId, date_from: D_MAY_20 },
      { team_id: teamId, date_to: D_MAY_20 },
      { team_id: teamId, result: 'created' },
      { team_id: teamId, result: 'deleted', date_from: D_MAY_10, date_to: D_MAY_10 },
      { team_id: teamId, action: 'item', result: 'created' },
    ]
    for (const c of combos) {
      const e = await api(token, 'audit.export', c)
      const l = await api(token, 'audit.list', { ...c, page_size: 50 })
      assert.equal(e.code, 0, `导出应成功：${JSON.stringify(c)} msg=${e.msg}`)
      assert.equal(l.code, 0, `列表应成功：${JSON.stringify(c)} msg=${l.msg}`)
      assert.equal(l.data.total, e.data.count,
        `同一组筛选下「导出＝所见」须成立：${JSON.stringify(c)} list.total=${l.data.total} export.count=${e.data.count}`)
    }
  })

  test('畸形入参走忽略回全量、绝不放大成 SQL 条件（第 4 面：非 YYYY-MM-DD 串不落库比较）', async () => {
    const bad = await api(token, 'audit.export', {
      team_id: teamId, date_from: '2026/05/10', date_to: 'abc',
    })
    assert.equal(bad.code, 0, `畸形日期不应报错，msg=${bad.msg}`)
    assert.equal(bad.data.count, 6, '畸形日期键须被忽略＝回全量（既有筛选风格；若判 400 或落进 SQL 即红）')
    const badResult = await api(token, 'audit.export', { team_id: teamId, result: 'nonexistent' })
    assert.equal(badResult.code, 0, `未知 result 不应报错，msg=${badResult.msg}`)
    assert.equal(badResult.data.count, 6, '值集外的 result 不产生条件（不映射即不过滤，与日期同口径）')
    // 单边窗口：只给 date_from 也应生效（防「必须成对」的实现把单边条件整块吞掉）
    const from = await api(token, 'audit.export', { team_id: teamId, date_from: D_JUN_05 })
    assert.equal(from.data.count, 2, '仅 date_from：6-05 之后 2 行')
    const to = await api(token, 'audit.export', { team_id: teamId, date_to: D_MAY_10 })
    assert.equal(to.data.count, 2, '仅 date_to：5-10 及之前 2 行')
  })
})
