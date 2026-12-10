// tests/notify_unknown_channel.spec.ts — 未知通道不得谎报已发送（U-P1-18 红线）
//
// 【缺陷】notification.defaultSender 末尾对未识别的 channel **直接 return true**。
//   → 一个真实消息都没发出去，却向状态机谎报「已发送」（U-P1-06 修完 feishu 分支后的残留，二者独立）。
//   危害：运维看「发送记录」全是成功，实际收件人零消息，且错误配置永远暴露不出来。
//
// 【修复】记 warn（含 notificationId + channel，便于定位配错的 channels 值）后返回 'skipped'：
//   skipped = 该通道不可发，不计成功、不计可重试失败（重试同样撞未知通道，只会白耗 3 轮）。
//
// 【红线】改回 `return true`：用例 ① 立即变红。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import type Notifications from '../app/models/Notifications.js'
import './factory_helper.js'

const notification = await import('../app/services/notification.js')
const { defaultSender } = notification

/** 最小行桩：未知通道分支在触碰任何字段前就返回，故只需 id 供日志定位 */
const stubRow = { id: 0, user_id: 0 } as unknown as Notifications

test.group('未知通知通道 · U-P1-18 红线', () => {
  test('① 未知通道 → skipped（绝不返回真值谎报已发送）', async () => {
    const res = await defaultSender(stubRow, 'sms_never_implemented')
    assert.equal(res, 'skipped', `未知通道应返回 'skipped'，实际 ${JSON.stringify(res)}`)
    assert.notEqual(res, true, '未知通道绝不可返回 true（= 谎报已发送）')
  })

  test('② 空字符串 / 大小写变体同样不谎报（防配置脏值绕过）', async () => {
    for (const ch of ['', 'SMS', 'wechat_mp', 'email']) {
      const res = await defaultSender(stubRow, ch)
      assert.equal(res, 'skipped', `通道 ${JSON.stringify(ch)} 未实现，应 skipped，实际 ${JSON.stringify(res)}`)
    }
  })

  test('③ 三态语义：skipped 不计成功也不计可重试失败（消费侧聚合）', async () => {
    const Users = (await import('../app/models/Users.js')).default
    const Notifications = (await import('../app/models/Notifications.js')).default
    const u = await Users.create({
      openid: `probe_unknown_ch_${Date.now()}`, nickname: '未知通道探针', display_name: '未知通道探针',
    } as any)
    const row = await Notifications.create({
      user_id: u.id, team_id: 1, notify_type: 'probe_unknown_channel',
      title: '未知通道', content: '内容', page: 'pages/workbench/workbench',
      channels: JSON.stringify(['sms_never_implemented']), dispatch_status: 'pending',
      retry_count: 0, data_json: null,
      // sent_channels 无 DB 级默认值（TEXT 列的 canon default 不落成 DEFAULT 子句），须显式传
      sent_channels: JSON.stringify([]),
      created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    } as any)

    try {
      const r = await notification.dispatchPendingNotifications(200)
      // 注：dispatchPendingNotifications 全表消费 pending，返回的全局计数会混入其它 spec
      // 遗留的 pending 行（同进程多 spec 共用测试库）→ 计数类断言只取**下界**，
      // 「是否谎报已发送」的真值断言一律落在本行（确定性）。
      const after = await Notifications.find(row.id)
      assert.notEqual(after?.dispatch_status, 'pending', '未知通道不得滞留 pending（否则每轮重复外发）')
      assert.equal(Number(after?.retry_count ?? 0), 0, '未知通道不得计入重试次数')
      // 行级真值（U-P1-18 后半项）：一条都没发出去 → 终态必须是 skipped，
      // 旧实现记 sent → 后台「发送记录」谎报已发送而收件人零消息
      assert.equal(after?.dispatch_status, 'skipped', '零条真实发出 → 行终态应为 skipped，不得记 sent')
      assert.equal(after?.sent_at, null, '未真实发出不得写 sent_at')
      assert.ok(r.skipped >= 1, `本行应计入 skipped（实测 ${r.skipped}）`)
    } finally {
      await Notifications.query().where('notify_type', 'probe_unknown_channel').delete()
      await Users.query().where('id', u.id).delete()
    }
  })
})
