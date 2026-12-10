// tests/remind_log_namespace.spec.ts — N-12（审计）：teams.remind_log 命名空间化
// 原缺陷：expiry_remind 与 schedule_remind 共用 remind_log 整列且各自「覆盖整列」写回——
//   两任务同跑 08:00，后跑者把先跑者的当日幂等标记涂掉 → 先跑者次日被当日幂等误判跳过或重复发送
//   （实测每日必发：schedule 08:00 写 {date,count,sent} → expiry 读到同 date 即 skip，临期提醒常年不发）。
// 修复口径：列结构不动（仍 TEXT JSON），读写收进 app/tasks/remind-log.ts 单源——
//   幂等判定只认自己的命名空间键（log[ns].date），写回只替换自己的键、保留他方键。
//   上线首日旧平铺日志（{date,...}）对两个命名空间都不命中 → 各重发一次，老板已裁定可接受。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'

const { parseRemindLog, remindDoneOn, mergeRemindEntry } = await import('../app/tasks/remind-log.js')

test.group('remind-log 命名空间读写（N-12）', () => {
  test('parseRemindLog ● null/空串/脏 JSON/数组 一律落 {}，合法对象原样返回', async () => {
    assert.deepEqual(parseRemindLog(null), {})
    assert.deepEqual(parseRemindLog(''), {})
    assert.deepEqual(parseRemindLog('{broken json'), {})
    assert.deepEqual(parseRemindLog('null'), {})
    assert.deepEqual(parseRemindLog('[1,2]'), {})
    assert.deepEqual(parseRemindLog('"str"'), {})
    assert.deepEqual(parseRemindLog('{"schedule":{"date":"2026-09-19"}}'), { schedule: { date: '2026-09-19' } })
  })

  // remind_log 命名空间幂等：只认本命名空间的 date，他方同日不遮蔽
  test('remindDoneOn ● 幂等只认本命名空间的 date——他方命名空间同日不遮蔽', async () => {
    const raw = JSON.stringify({
      schedule: { date: '2026-09-19', count: 3, sent: 3 },
      expiry: { date: '2026-09-18', count: 1 },
    })
    assert.strictEqual(remindDoneOn(raw, 'schedule', '2026-09-19'), true, '本命名空间同日 → 已提醒')
    assert.strictEqual(remindDoneOn(raw, 'expiry', '2026-09-19'), false, 'expiry 昨日标记 ≠ 今日已提醒（核心红线：互不遮蔽）')
    assert.strictEqual(remindDoneOn(raw, 'expiry', '2026-09-18'), true, 'expiry 命名空间同日 → 已提醒')
    assert.strictEqual(remindDoneOn(null, 'expiry', '2026-09-19'), false, '空日志 → 未提醒')
    assert.strictEqual(remindDoneOn('{"date":"2026-09-19"}', 'expiry', '2026-09-19'), false, '旧平铺日志无命名空间 → 不命中（上线首日各重发一次，已裁定）')
    assert.strictEqual(remindDoneOn('{broken', 'expiry', '2026-09-19'), false, '脏 JSON → fail-open 重发（漏发比误跳过危害大）')
  })

  test('mergeRemindEntry ● 写回只替换本命名空间键，保留他方键', async () => {
    const base = JSON.stringify({ schedule: { date: '2026-09-19', count: 3, sent: 3 } })
    const merged = JSON.parse(mergeRemindEntry(base, 'expiry', { date: '2026-09-19', count: 2, sent: 4 }))
    assert.deepEqual(merged.schedule, { date: '2026-09-19', count: 3, sent: 3 }, '他方命名空间原样保留')
    assert.deepEqual(merged.expiry, { date: '2026-09-19', count: 2, sent: 4 }, '本命名空间写入')

    // 同命名空间重写 = 整键覆盖（旧字段不残留）
    const rewritten = JSON.parse(mergeRemindEntry(base, 'schedule', { date: '2026-09-20', count: 1, sent: 1 }))
    assert.deepEqual(rewritten.schedule, { date: '2026-09-20', count: 1, sent: 1 }, '同键覆盖不 merge 字段')

    // 脏/空起点 → 产出仍为合法 JSON 且只含本命名空间
    const fromDirty = JSON.parse(mergeRemindEntry('{broken', 'expiry', { date: '2026-09-19' }))
    assert.deepEqual(fromDirty, { expiry: { date: '2026-09-19' } })

    // 旧平铺日志 → 保留 legacy 键（读写侧只认命名空间，legacy 键无害）
    const fromLegacy = JSON.parse(mergeRemindEntry(JSON.stringify({ date: '2026-09-18', count: 5, sent: 5 }), 'expiry', { date: '2026-09-19' }))
    assert.deepEqual(fromLegacy, { date: '2026-09-18', count: 5, sent: 5, expiry: { date: '2026-09-19' } })
  })
})
