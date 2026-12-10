// tests/notify_feishu_skipped.spec.ts — 飞书「未配置」应判 skipped（P1-6 红线）
//
// 背景：notification.defaultSender 的 feishu 分支曾直接返回 notify.sendToOne 的 boolean，
//   而 sendToOne 在「用户未配任何飞书通道」时返回 false（与真实发送失败同值）。
//   → 状态机把「未配置」判为可重试失败 → 通知行滞留 pending 重试 3 轮，
//     而每轮重试都重新外发**全部通道** → 已成功的微信被重复推送 3 条，末了行被标 failed（状态假失败）。
//
// 修复：新增 notify.hasFeishuChannel(userId)，defaultSender 先判它，无通道 → 返回 'skipped'。
//   （skipped 不计失败 → 行不再滞留 pending、retry_count 不增 → 不再重复外发。）
//
// 本 spec 钉死：
//   ① hasFeishuChannel 判定口径：无任何通道=false；有 feishu_open_id / 有 active webhook= true
//   ② 端到端：无飞书通道的通知行，dispatch 后**不滞留 pending**（重复外发根因）且 retry_count=0
//
// 取值域（@see tests/fixtures/owner-team.ts）：本档传进 `hasFeishuChannel` /
//   `notifications.user_id` / `notify_channels.user_id` 的 id **一律是 members.id**。
//   `feishu_open_id` 与 `phone` 两列只长在 `members` 上（`users` 表没有这两列），
//   造数须建「人 + 席位」两行，改写通道也须落到席位行。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import type { ChannelSender } from '../app/services/notification.js'
import { seedOwnerTeam, dropOwnerTeam, type OwnerTeam } from './fixtures/owner-team.js'
import './factory_helper.js'

const Users = (await import('../app/models/Users.js')).default
const Members = (await import('../app/models/Members.js')).default
const Notifications = (await import('../app/models/Notifications.js')).default
const NotifyChannels = (await import('../app/models/NotifyChannels.js')).default

const nowISO = () => new Date().toISOString()

test.group('通知 · 飞书未配置判 skipped（P1-6 红线）', (group) => {
  const shops: OwnerTeam[] = []

  group.teardown(async () => {
    await Notifications.query().where('notify_type', 'probe_feishu_skip').delete()
    for (const shop of shops) {
      await NotifyChannels.query().where('user_id', shop.seatId).delete()
      // 先删成员行再删店（members.team_id 是 RESTRICT 外键，顺序反了当场炸）
      await dropOwnerTeam(shop.teamId)
      await Users.query().where('id', shop.userId).delete()
    }
  })

  /**
   * 建「一个人 + 其在一家新店的老板席位」。
   * 返回的 `seatId` 就是本档所有人员列/通道列的取值（members.id 域）。
   */
  async function makeSeat(): Promise<OwnerTeam> {
    const tag = `probe_fs_${Date.now()}_${Math.random()}`
    const u = await Users.create({
      openid: tag, nickname: '飞书探针', display_name: '飞书探针',
    } as any)
    const shop = await seedOwnerTeam(`飞书探针店_${tag}`, u.id)
    shops.push(shop)
    return shop
  }

  /** 把席位行的飞书通道抹成指定值（`feishu_open_id` / `phone` 只在 members 上）。 */
  async function setChannel(seatId: number, feishuOpenId: string | null): Promise<void> {
    await Members.query().where('id', seatId).update({ feishu_open_id: feishuOpenId, phone: null })
  }

  test('① hasFeishuChannel 口径：无通道=false / 有通道=true', async () => {
    const notify = await import('../app/services/notify.js')

    // 无任何飞书投递路径
    const none = await makeSeat()
    await setChannel(none.seatId, null)
    await NotifyChannels.query().where('user_id', none.seatId).delete()
    assert.equal(await notify.hasFeishuChannel(none.seatId), false,
      '用户无 feishu_open_id / phone / webhook 通道 → 应判「无飞书通道」（→ skipped）')

    // 有 active webhook 通道
    const withHook = await makeSeat()
    await setChannel(withHook.seatId, null)
    const ch = await NotifyChannels.create({
      user_id: withHook.seatId, channel_type: 'feishu', webhook_url: 'https://example.net/hook',
      status: 'active', is_primary: true, created_at: nowISO(), updated_at: nowISO(),
    } as any)
    assert.equal(await notify.hasFeishuChannel(withHook.seatId), true, '有 active webhook 通道 → 应判「有通道」')
    assert.ok(ch.id, 'webhook 通道行应落库')

    // 有 feishu_open_id
    const withOpen = await makeSeat()
    await setChannel(withOpen.seatId, 'ou_probe_xxx')
    assert.equal(await notify.hasFeishuChannel(withOpen.seatId), true, '有 feishu_open_id → 应判「有通道」')
  })

  test('② 端到端：无飞书通道的行不滞留 pending（重复外发根因已断）', async () => {
    const shop = await makeSeat()
    await setChannel(shop.seatId, null)
    await NotifyChannels.query().where('user_id', shop.seatId).delete()

    const row = await Notifications.create({
      user_id: shop.seatId, team_id: shop.teamId, notify_type: 'probe_feishu_skip',
      title: '飞书未配置探针', content: '内容', page: 'pages/workbench/workbench',
      channels: JSON.stringify(['feishu']), dispatch_status: 'pending',
      retry_count: 0, data_json: JSON.stringify({ thing1: { value: 'x' } }),
      // sent_channels 无 DB 级默认值（TEXT 列的 canon default 不落成 DEFAULT 子句），须显式传
      sent_channels: JSON.stringify([]),
      created_at: nowISO(), updated_at: nowISO(),
    } as any)

    const svc = await import('../app/services/notification.js')
    // 外发供应商注入（fake sender 范式，同 notifications.spec / notify_record.spec；
    //  · feishu 分支保留**真实 defaultSender**——「未配置通道 = skipped」正是本 spec 钉死的判定口径，不可 fake 掉；
    //  · wechat 分支换成零外发 stub——dispatch(200) 会扫**全表** pending 行，前序 spec 的残留行
    //    在全量并行时触发真实微信 access_token 拉取 + 外发消息（实测：同一时刻日志出现
    //    真实外调，且真实网络把用例拖过 10s runner.timeout）。真实网关本身由 wechat 域测试负责。
    // 探针行 channels=['feishu'] 不含 wechat → 本用例的四条断言判定路径与 stub 无交集，威力不变；
    // r.failed 亦不再受他家行真实发送成败的环境波动影响（原先这是隐性耦合）。
    const sender: ChannelSender = async (row, channel) =>
      channel === 'wechat' ? 'skipped' : svc.defaultSender(row, channel)
    const r = await svc.dispatchPendingNotifications(200, sender)
    console.log('[PROBE] dispatch 结果 =', JSON.stringify(r))

    const after = await Notifications.find(row.id)
    console.log('[PROBE] 行状态 =', after?.dispatch_status, '| retry_count =', after?.retry_count)
    assert.notEqual(after?.dispatch_status, 'pending',
      '「未配置飞书」不得判为可重试失败（根因：每轮重试会重新外发全部通道 → 微信重复 3 条）')
    assert.notEqual(after?.dispatch_status, 'failed',
      '「未配置飞书」不是失败，不得标 failed（状态假失败）')
    assert.equal(Number(after?.retry_count ?? 0), 0, '不得计入重试次数')
    assert.equal(r.failed, 0, '不得计 failed')
  })
})
