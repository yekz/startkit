// tests/notify_channel_terminal.spec.ts — U-P1-07 通道级终态 红线
// 缺陷本尊：外发终态只有**行级** dispatch_status。channels=["feishu","wechat"] 时
//   feishu 成功、wechat 失败 → allOk=false → 整行滞留 pending + retry_count++ → 下轮 cron
//   **重发全部通道**，已送达的 feishu 被重复骚扰（飞书群里同一条消息出现两遍）。
// 修法：每轮把已成功外发的通道累积写入 `sent_channels`，重试时跳过集合内通道。
// 本用例锁死两条真值：① 失败轮之后 sent_channels 记下已成功通道；
//   ② 重试轮**不再调用**已成功通道的 sender（这才是「不重复外发」的可观测证据）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'

const Notifications = (await import('../app/models/Notifications.js')).default
const notification = await import('../app/services/notification.js')

const nowISO = () => new Date().toISOString()

/** 建一条 pending 通知行（sent_channels 无 DB 级默认值，必须显式传） */
async function makePending(channels: string[]): Promise<number> {
  const row = await Notifications.create({
    user_id: 0,
    team_id: 1,
    notify_type: 'probe_channel_terminal',
    title: '通道终态探针',
    content: '内容',
    page: 'pages/workbench/workbench',
    data_json: null,
    channels: JSON.stringify(channels),
    sent_channels: JSON.stringify([]),
    dispatch_status: 'pending',
    retry_count: 0,
    last_error: null,
    sent_at: null,
    read_at: null,
    created_at: nowISO(),
    updated_at: nowISO(),
  } as any)
  return row.id
}

test.group('通知外发 · 通道级终态（U-P1-07）', () => {
  test('① 失败轮：feishu 成功 / wechat 失败 → 行滞留 pending，sent_channels 记下 feishu', async () => {
    const id = await makePending(['feishu', 'wechat'])

    // 只对本行记录/裁决，其他 spec 遗留的 pending 行一律 skipped，避免互相污染
    const seen: string[] = []
    const sender: any = async (row: any, ch: string) => {
      if (row.id !== id) return 'skipped'
      seen.push(ch)
      return ch === 'feishu' ? 'sent' : 'failed'
    }

    await notification.dispatchPendingNotifications(200, sender)

    const after = await Notifications.find(id)
    assert.equal(after?.dispatch_status, 'pending', '有通道失败 → 行不得置终态（应重试）')
    assert.equal(Number(after?.retry_count ?? 0), 1, '应记 1 次重试')
    assert.deepEqual(JSON.parse(after?.sent_channels ?? '[]'), ['feishu'],
      'sent_channels 必须记下已成功外发的 feishu')
    assert.deepEqual(seen, ['feishu', 'wechat'], '首轮两条通道都应被尝试')
  })

  test('② 重试轮（红线）：已成功的 feishu 不再被调用，只补发 wechat', async () => {
    const id = await makePending(['feishu', 'wechat'])

    // 第 1 轮：feishu 成功、wechat 失败
    const round1: string[] = []
    await notification.dispatchPendingNotifications(200, (async (row: any, ch: string) => {
      if (row.id !== id) return 'skipped'
      round1.push(ch)
      return ch === 'feishu' ? 'sent' : 'failed'
    }) as any)
    assert.deepEqual(round1, ['feishu', 'wechat'])

    // 第 2 轮：记录本轮真正被调用的通道
    const round2: string[] = []
    await notification.dispatchPendingNotifications(200, (async (row: any, ch: string) => {
      if (row.id !== id) return 'skipped'
      round2.push(ch)
      return 'sent'
    }) as any)

    // 红线：旧实现在此会得到 ['feishu','wechat']（重发已成功通道）
    assert.deepEqual(round2, ['wechat'],
      `重试轮不得再调用已成功的 feishu（实际调用 ${JSON.stringify(round2)}）——调用即重复外发`)

    const after = await Notifications.find(id)
    assert.equal(after?.dispatch_status, 'sent', '补发成功后行应置 sent')
    assert.ok(after?.sent_at, '置 sent 时应写 sent_at')
    assert.deepEqual(JSON.parse(after?.sent_channels ?? '[]').sort(), ['feishu', 'wechat'],
      '终态时 sent_channels 应覆盖全部目标通道')
  })

  test('③ 部分跳过不误判：feishu 上轮已发 + wechat 本轮 skipped → 行仍置 sent（非 skipped）', async () => {
    const id = await makePending(['feishu', 'wechat'])

    await notification.dispatchPendingNotifications(200, (async (row: any, ch: string) => {
      if (row.id !== id) return 'skipped'
      return ch === 'feishu' ? 'sent' : 'failed'
    }) as any)

    // 第 2 轮：wechat 变成「不可发」（如未订阅）→ allOk 仍 true，但 anySent 须认下上轮的 feishu
    await notification.dispatchPendingNotifications(200, (async (row: any, _ch: string) => {
      if (row.id !== id) return 'skipped'
      return 'skipped'
    }) as any)

    const after = await Notifications.find(id)
    assert.equal(after?.dispatch_status, 'sent',
      'feishu 已真实送达 → 不得因本轮 wechat skipped 而误判为「零条发出」记 skipped')
  })

  test('④ 全通道失败达上限：行置 failed 且 sent_channels 保持空（无虚假已发记录）', async () => {
    const id = await makePending(['feishu', 'wechat'])
    const sender: any = async (row: any, _ch: string) => (row.id === id ? 'failed' : 'skipped')

    for (let i = 0; i < 3; i++) {
      await notification.dispatchPendingNotifications(200, sender)
    }

    const after = await Notifications.find(id)
    assert.equal(after?.dispatch_status, 'failed', '连续 3 轮失败应置 failed')
    assert.deepEqual(JSON.parse(after?.sent_channels ?? '[]'), [],
      '一条都没发成功 → sent_channels 必须为空，不得留下虚假已发记录')
  })
})
