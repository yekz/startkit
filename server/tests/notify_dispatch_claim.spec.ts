// tests/notify_dispatch_claim.spec.ts — OD-09-A 外发认领租约 红线
// 缺陷本尊：`dispatchPendingNotifications` 取行条件是 `WHERE dispatch_status='pending'`，
//   取完就直接发，**没有任何一行声明「这行归本轮」**。于是：
//   ① 一轮未跑完时下一轮 tick 又读到同一批 pending → 同一通知发两遍；
//   ② 蓝绿切换期两台进程并存，`lock: true`（cron 级）各锁各的实例，互相看不见 → 同样双发。
// 修法（零加列）：取行后逐行 CAS 认领 `pending → sending`，只有 affectedRows=1 的那一轮拿到；
//   崩溃遗留的 sending 由每轮开局的 `reclaimStaleClaims` 按 DB 时钟复位回 pending。
// 本用例锁死四条真值：
//   ① 并发两轮对同一行只发一次（无认领则必发两遍）；
//   ② 超窗悬挂的 sending 会被复位并照常发出；
//   ③ 未超窗的 sending **不得**被抢（那是别人正在发的行）；
//   ④ 可重试失败后行回到 pending 而不是滞留 sending（认领不留悬挂）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'

const Notifications = (await import('../app/models/Notifications.js')).default
const notification = await import('../app/services/notification.js')

const nowISO = () => new Date().toISOString()

/** 建一条通知行，可直接指定外发态与 updated_at（后者要造「超窗」场景）。 */
async function makeRow(overrides: Record<string, unknown> = {}): Promise<number> {
  const row = await Notifications.create({
    user_id: 0,
    team_id: 1,
    notify_type: 'probe_dispatch_claim',
    title: '认领租约探针',
    content: '内容',
    page: 'pages/workbench/workbench',
    data_json: null,
    channels: JSON.stringify(['feishu']),
    sent_channels: JSON.stringify([]),
    dispatch_status: 'pending',
    retry_count: 0,
    last_error: null,
    sent_at: null,
    read_at: null,
    created_at: nowISO(),
    updated_at: nowISO(),
    ...overrides,
  } as any)
  return row.id
}

const readStatus = async (id: number) => (await Notifications.find(id))?.dispatch_status

test.group('通知外发 · 行级认领租约（OD-09-A）', () => {
  test('① 并发两轮：同一行只发一次（无认领则会双发）', async () => {
    // 先把测试库里其他 spec 遗留的 pending 行排空，避免窗口把它们卷进本轮计数
    await notification.dispatchPendingNotifications(200, async () => 'skipped')

    const id = await makeRow()
    let sends = 0
    const sender: any = async (row: any) => {
      if (row.id !== id) return 'skipped'
      sends += 1
      return 'sent'
    }

    await Promise.all([
      notification.dispatchPendingNotifications(200, sender),
      notification.dispatchPendingNotifications(200, sender),
    ])

    assert.equal(sends, 1, `并发两轮对同一行只能发一次（实际 ${sends} 次）——认领 CAS 失效`)
    assert.equal(await readStatus(id), 'sent')
  })

  test('② 超窗悬挂的 sending：开局复位后照常发出', async () => {
    // 造「认领后进程就没了」的现场：态停在 sending，updated_at 拨到窗口之外（30 分钟前）
    const id = await makeRow({
      dispatch_status: 'sending',
      updated_at: notification.east8Shift(-30 * 60),
    })
    assert.equal(await readStatus(id), 'sending')

    let sends = 0
    const sender: any = async (row: any) => {
      if (row.id !== id) return 'skipped'
      sends += 1
      return 'sent'
    }
    await notification.dispatchPendingNotifications(200, sender)

    assert.equal(sends, 1, '超窗悬挂行必须被复位并重新投递，否则永久卡在 sending、收件人零消息')
    assert.equal(await readStatus(id), 'sent')
  })

  test('③ 未超窗的 sending 不得被抢（别的进程正在发）', async () => {
    const id = await makeRow({ dispatch_status: 'sending' })

    let sends = 0
    await notification.dispatchPendingNotifications(200, (async (row: any) => {
      if (row.id !== id) return 'skipped'
      sends += 1
      return 'sent'
    }) as any)

    assert.equal(sends, 0, '窗口内的 sending 行属仍在发送的进程，抢回来越早复位越发双份')
    assert.equal(await readStatus(id), 'sending')
  })

  test('④ 可重试失败后回 pending，不滞留 sending', async () => {
    await notification.dispatchPendingNotifications(200, async () => 'skipped')

    const id = await makeRow()
    const sender: any = async (row: any) => (row.id === id ? 'failed' : 'skipped')
    await notification.dispatchPendingNotifications(200, sender)

    const after = await Notifications.find(id)
    assert.equal(after?.dispatch_status, 'pending',
      '失败重试行必须回到 pending（认领只是瞬时态），否则下一轮再也取不到它')
    assert.equal(Number(after?.retry_count ?? 0), 1)
  })
})
