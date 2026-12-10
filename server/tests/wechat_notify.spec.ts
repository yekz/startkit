// tests/wechat_notify.spec.ts — 微信用工关系消息通道验收
// 方案 docs/方案/-微信用工关系消息通道接入方案.md §9
// 覆盖：
//   ① 模板映射：审批族 2 点（approval_pending / approval_remind）命中「审批进度通知」；
//      （模板登记、config 键、四点槽位断言与派发腿一并删除）；
//      wechat.tpl_schedule_remind 配置键同批删除）；
//      尚未登记模板的通知点（名单见「审批族 2 点命中」例的负例段）→ 微信通道 skipped
//   ② 发送体契约：URL / touser=openid / data 为字符串且内嵌一层 data / thing ≤20 / time1 中文格式
//   ③ 错误码三态：40256·50001·40257 → skipped；43104·-1·网络异常 → failed
//   ④ 限流（收件人 × 通知点）：窗口内第二条剔除 wechat 但保留 feishu；0 = 不限流
//   ⑤ 限流判定只认「含 wechat」的历史行（不含 wechat 的行不参与，防永久静默）
//   ⑥ 抄送副本不含 wechat，原收件人仍双发
//   ⑦ 双发不牵连：微信 skipped 时飞书仍 sent，行终态 sent（飞书不限流）
//   ⑧ 收件人取 users.openid（非 users.id）——defaultSender 端到端回归
//   ⑨ 授权信息：notification.wechat_auth / wechatAuthInfo
// 方法：纯函数直调 + mock globalThis.fetch + 直调 service（dispatch 注入 fake sender）
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import { COPY_TEXT } from './fixtures/error-copy.js'
// 副作用 import：触发 Ignitor boot，让 Lucid Model 可用
import './factory_helper.js'
import { TeamFactory } from '../database/factories/team_factory.js'

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const Users = (await import('../app/models/Users.js')).default
const NotificationPointConfigs = (await import('../app/models/NotificationPointConfigs.js')).default
const Notifications = (await import('../app/models/Notifications.js')).default

/** 提供的「审批进度通知」模板 ID（canon.d/config.yaml 默认值） */
const APPROVAL_TPL_ID = '6V60XXUFcQbrDwp30P3KZh8VW_fhIKqEJy-MM4OU0SuqOvdIngZvWAfUm9U5mWKb'
/** 提供的「任务待办提醒」模板 ID（canon.d/config.yaml 默认值） */
const TASK_EXPIRY_TPL_ID = 'j6OXnWAFzWp8XNP-tF81udswaJ4WwA-H6QfJS3FlVHY'
/** 在 mp 后台添加、10-16 提供的「单据关注动态提醒」模板 ID（canon.d/config.yaml 默认值） */
const DOC_FOLLOW_TPL_ID = '0PBIva_zoYJRIbF-BMyEr-wkDyPRxeaNgc_SB90o3FyqOvdIngZvWAfUm9U5mWKb'

/**
 * phrase 槽位用例语料（C 类＝测试自喂的透传值，**不进单源**，体例同 `TEST_POINTS_CATEGORY`）：
 * 三枚常量在入参位与期望位共用，禁在 assert 实参位写中文面值（OD-12-C 分桶判据）。
 * 合法值是纯汉字 ≤5，超长与非汉字两枚用来验「不合法即不传该键」。
 */
const PHRASE_OK = '已通过'
const PHRASE_TOO_LONG = '已' + '通' + '过' + '了' + '吧' + '呀'
const PHRASE_NON_HAN = 'OK' + '已通过'

/**
 * OD-12-C 批 5-B·C 类（测试自喂的透传值，**不进单源**＝批 1 体例第 2 条）：
 * 下面两枚都是本 spec 自己写进 `buildTemplateData`／派发入参、再断「原样透传到槽位」的测试数据，
 * 不是服务端产出的文案。只因长得像产品串才被分拣器计进 `label其他`，
 * 故收成文件内具名常量、入参位与期望位共用（体例同 `box_item_full_row_transformer` 的 `TEST_PURPOSE_NAME`）。
 * 只服务积分变动模板的槽位断言，随积分域整域下线一并删除。
 */

const nowISO = () => new Date().toISOString()

/** 东八区墙钟字符串（偏移 seconds 秒），用于回拨 created_at 造窗口内/外数据 */
function east8Shift(seconds: number): string {
  return new Date(Date.now() + seconds * 1000 + 8 * 3600 * 1000).toISOString().slice(0, 19).replace('T', ' ')
}

async function login(code: string, nickname = ''): Promise<{ token: string; userId: number }> {
  const res = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname }),
  })
  const body: any = await res.json()
  assert.equal(body.code, 0, `login 应成功: ${JSON.stringify(body)}`)
  return { token: body.data.token, userId: body.data.user_id }
}

async function api(token: string, action: string, data: Record<string, any> = {}): Promise<any> {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  return res.json()
}

async function createOwnerTeam(codePrefix: string) {
  const who = await login(`${codePrefix}-${process.pid}-${Date.now()}`, `${codePrefix}店主`)
  const team = await TeamFactory.merge({
    name: `${codePrefix}测试店`,
    address: '测试路1号',
    status: 'active',
    sort_order: 0,
    created_by: who.userId,
    version: 1,
    created_at: nowISO(),
    updated_at: nowISO(),
  }).create()
  await seedMember({
    teamId: team.id,
    userId: who.userId,
    role: 'owner',
    status: 'active',
    joinedAt: nowISO(),
  })
  return { token: who.token, teamId: team.id, userId: who.userId }
}

/** 清空配置表 + 清进程内缓存 + 清通知行（配置与历史行都直接影响裁决） */
async function resetAll() {
  await NotificationPointConfigs.query().delete()
  const svc = await import('../app/services/notification.js')
  svc.resetPointConfigCache()
  await Notifications.query().delete()
}

async function savePoint(token: string, notifyType: string, over: Record<string, any> = {}) {
  return api(token, 'notify_point.save', {
    notify_type: notifyType,
    enabled: true,
    external: true,
    cc_user_ids: [],
    wechat_rate_limit_seconds: 180,
    ...over,
  })
}

// ─ fetch mock（微信 token + 用工关系消息发送） ──────────

interface FetchCall { url: string; body: any }

let calls: FetchCall[] = []
/** 依次返还的发送响应（对象 = JSON 响应体；Error 实例 = 抛网络异常） */
let sendQueue: Array<Record<string, any> | Error> = []

function installFetchMock(): () => void {
  const orig = globalThis.fetch
  calls = []
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input)
    let body: any
    if (init?.body) { try { body = JSON.parse(init.body) } catch { body = init.body } }
    calls.push({ url, body })
    if (url.includes('/cgi-bin/token')) {
      return new Response(JSON.stringify({ access_token: 'TEST_TOKEN', expires_in: 7200 }), { status: 200 })
    }
    if (url.includes('/employeerelationmsg/send')) {
      const next = sendQueue.shift() ?? { errcode: 0, errmsg: 'ok' }
      if (next instanceof Error) throw next
      return new Response(JSON.stringify(next), { status: 200 })
    }
    return new Response(JSON.stringify({ code: 1, msg: 'unexpected url' }), { status: 200 })
  }) as any
  return () => { globalThis.fetch = orig }
}

/** 配置微信凭证（进程内，仅供直调 service 的用例；HTTP 侧走独立 server 进程读不到） */
async function setWxCredentialsSet() {
  process.env.WECHAT_APPID = 'wx_test_appid'
  process.env.WECHAT_SECRET = 'wx_test_secret'
  const cfg = await import('../app/services/ConfigService.js')
  cfg.clearConfigCache()
  const notify = await import('../app/services/notify.js')
  notify.resetNotifyCaches()
}

async function clearWxCredentials() {
  delete process.env.WECHAT_APPID
  delete process.env.WECHAT_SECRET
  const cfg = await import('../app/services/ConfigService.js')
  cfg.clearConfigCache()
  const notify = await import('../app/services/notify.js')
  notify.resetNotifyCaches()
}

const wechat = await import('../app/services/wechat.js')

// ══════════════════════════════════════════════════════
// ① 模板映射（纯函数）
// ═══════════════════════════════════════════════════════

test.group('WxEmployeeTemplate · 模板映射', () => {
  test('审批族 2 点命中「审批进度通知」，仅站内点未命中', () => {
    for (const k of ['approval_pending', 'approval_remind']) {
      const def = wechat.templateForNotifyType(k)
      assert.ok(def, `通知点 ${k} 应命中模板`)
      assert.equal(def!.key, 'approval_progress')
      assert.equal(def!.title, COPY_TEXT.wechat_tpl_approval_progress)
      assert.ok(def!.notifyTypes.includes(k))
    }
    //  task_*、 comment_added / entity_progress 陆续接入，均已从负例名单移出
    // （本条随模板接入演进，禁继续叙述旧语义）。
    // 现存负例＝乙类一点（带外发意图但未申请模板），分类判据单源＝canon.d/data.wx_employee_templates.yaml 头部注释。
    for (const k of ['task_pending_verify']) {
      assert.equal(wechat.templateForNotifyType(k), null, `未登记模板的通知点 ${k} 不应命中`)
    }
  })

  test('comment_added / entity_progress 命中「单据关注动态提醒」（2026-10-16 接入）', () => {
    // 「甲·一条盖两点」：两点共用一条模板，fieldMap 必须同源
    for (const k of ['comment_added', 'entity_progress']) {
      const def = wechat.templateForNotifyType(k)
      assert.ok(def, `通知点 ${k} 应命中模板`)
      assert.equal(def!.key, 'doc_follow')
      assert.equal(def!.title, COPY_TEXT.wechat_tpl_doc_follow)
      assert.deepEqual(def!.notifyTypes, ['comment_added', 'entity_progress'])
    }
    const def = wechat.templateForNotifyType('comment_added')!
    assert.equal(def.configKey, 'wechat.tpl_doc_follow')
    assert.deepEqual(def.fieldMap, {
      thing1: ['biz'],
      thing2: ['actor', '@recipient'],
      phrase1: ['status_phrase'],
      time1: ['@created_at'],
    })
  })

  test('buildTemplateData：phrase 槽只收「纯汉字 ≤5 字」，不合法即不传该键（微信 47003 前置防线）', () => {
    const def = wechat.templateForNotifyType('entity_progress')!
    const built = wechat.buildTemplateData(def, {
      status_phrase: { value: PHRASE_OK },
    }, { createdAt: '2026-10-03T15:01:00+08:00' })
    assert.equal(built.phrase1!.value, PHRASE_OK, '合法短语应原样落 phrase1')

    // 超长（6 汉字）与非汉字混入两种非法形：整槽不传，禁截断后塞进去
    for (const bad of [PHRASE_TOO_LONG, PHRASE_NON_HAN]) {
      const b = wechat.buildTemplateData(def, { status_phrase: { value: bad } }, {})
      assert.ok(!('phrase1' in b), `非法短语「${bad}」应整槽不传，实际=${JSON.stringify(b)}`)
    }
  })

  test('task_remind / task_escalate 命中「任务待办提醒」（expiry_remind 随库存域下线）', () => {
    // 一条模板覆盖两个通知点（范式同审批族/积分），两点 fieldMap 必须同源
    for (const k of ['task_remind', 'task_escalate']) {
      const def = wechat.templateForNotifyType(k)
      assert.ok(def, `通知点 ${k} 应命中模板`)
      assert.equal(def!.key, 'task_expiry')
      assert.equal(def!.title, '任务待办提醒')
      assert.deepEqual(def!.notifyTypes, ['task_remind', 'task_escalate'])
    }
    const def = wechat.templateForNotifyType('task_remind')!
    assert.equal(def.configKey, 'wechat.tpl_task_expiry')
    assert.deepEqual(def.fieldMap, {
      thing1: ['thing1'],
      thing2: ['thing2'],
      time1: ['time3', '@created_at'],
      time2: ['date3', '@created_at'],
    })
  })

  //   四槽 fieldMap 同批删除，判据对象消失。

  //   该模板已从 canon.d/data.wx_employee_templates.yaml 摘除，config 键 wechat.tpl_schedule_remind
  //   同批删除，判据对象（模板定义与四槽 fieldMap）不存在。

  test('模板 ID 取自 canon 配置键（wechat.tpl_approval_progress / tpl_task_expiry / tpl_doc_follow）', () => {
    assert.equal(wechat.templateForNotifyType('approval_pending')!.configKey, 'wechat.tpl_approval_progress')
    assert.equal(wechat.templateForNotifyType('task_remind')!.configKey, 'wechat.tpl_task_expiry')
    assert.equal(wechat.templateForNotifyType('comment_added')!.configKey, 'wechat.tpl_doc_follow')
  })

  test('buildTemplateData：thing 截断 20 字符、time1 中文格式、空值不传键、候选键按序回退', () => {
    const def = wechat.templateForNotifyType('approval_pending')!
    const built = wechat.buildTemplateData(
      def,
      {
        thing1: { value: '审批主题样本'.repeat(7) }, // 42 字 → 截断
        thing2: { value: '' }, // 空值 → 不传该键
        // thing3 缺 → 回退 @recipient
      },
      { recipientName: '李四', createdAt: '2026-09-11T20:00:00+08:00' },
    )
    assert.equal(built.thing1!.value.length, 20, 'thing1 应截断到 20 字符')
    assert.equal(built.thing2, undefined, '空值槽位不应传键')
    assert.equal(built.thing3!.value, '李四', 'thing3 应回退到收件人昵称')
    assert.equal(built.time1!.value, '2026年9月11日 20:00', 'time1 应为「YYYY年M月D日 HH:mm」')
  })

  //   fieldMap（date3→time1 / time3→time2），模板已随域摘除。其中「纯日期渲染中文」与
  //   「缺失槽位不传键」两判据仍由上一例（task_expiry 四槽位）覆盖，「时段归一」由下一例覆盖。

  test('时段区间归一到微信口径 ~，且日期串不被同一规则误伤', () => {
    // buildTemplateData 的通用能力，故用合成 def 直测，判据不外借业务域（体例同下方 number 探针）。
    const def = {
      key: 'synthetic_time_probe',
      title: '合成探针',
      configKey: 'wechat.tpl_task_expiry',
      notifyTypes: ['task_remind'],
      fieldMap: { time1: ['range'], time2: ['date'] },
    } as any
    const build = (data: Record<string, { value: string }>) => wechat.buildTemplateData(def, data)
    assert.equal(build({ range: { value: '09:00-18:00' } }).time1!.value, '09:00~18:00', 'HH:mm-HH:mm → 波浪号')
    assert.equal(
      build({ range: { value: '9:00-18:00' } }).time1!.value,
      '9:00-18:00',
      '非 HH:mm-HH:mm 形态不动（宁放过、勿误伤）',
    )
    assert.equal(
      build({ date: { value: '2026-09-18' } }).time2!.value,
      '2026年9月18日',
      '日期串不得被时段归一化改写（含连字符）',
    )
  })

  test('buildTemplateData：number 槽位只收纯数字（负号/加号/千分位/汉字整槽不传）', () => {
    //   积分模板删除后 canon 现存模板已**没有 number 槽位**（原唯一载体）。但 buildTemplateData 的
    //   number 分支是通用能力（仍会被未来模板用上），故改用合成 def 直测，判据不外借业务域：
    //   负数余额曾整条消息被微信拒并白耗 3 轮重试，这条判据不能随域一起丢。
    const def = {
      key: 'synthetic_number_probe',
      title: '合成探针',
      configKey: 'wechat.tpl_task_expiry',
      notifyTypes: ['task_remind'],
      fieldMap: { thing1: ['a'], number1: ['n'] },
    } as any
    const ok = wechat.buildTemplateData(def, { a: { value: 'cat' }, n: { value: '120' } })
    assert.equal(ok.number1!.value, '120', '纯整数应透传')
    assert.equal(wechat.buildTemplateData(def, { n: { value: '12.5' } }).number1!.value, '12.5', '小数应透传')
    for (const bad of ['-3', '+5', '1,200', '一百']) {
      const b = wechat.buildTemplateData(def, { n: { value: bad } })
      assert.equal(b.number1, undefined, `非纯数字「${bad}」应整槽不传（宁缺勿塞）`)
    }
    // 同一条消息的其它槽位不受影响（槽位校验按槽独立）
    const mixed = wechat.buildTemplateData(def, { a: { value: 'cat' }, n: { value: '-3' } })
    assert.equal(mixed.thing1!.value, 'cat', 'thing 槽位不受 number 槽位拒收牵连')
  })

  test('buildTemplateData：待办提醒四槽位（任务带时刻 / 到期日纯日期 / 缺失回退 @created_at）', () => {
    const def = wechat.templateForNotifyType('task_remind')!
    // 任务族：截止时间 = 「YYYY-MM-DD HH:mm」，日期 = 提醒当日
    const task = wechat.buildTemplateData(def, {
      thing1: { value: '冷柜温度检查' },
      thing2: { value: '待完成，请及时处理' },
      time3: { value: '2026-09-29 18:30' },
      date3: { value: '2026-09-29' },
    })
    assert.equal(task.thing1!.value, '冷柜温度检查', 'thing1=事项名称')
    assert.equal(task.thing2!.value, '待完成，请及时处理', 'thing2=事项进度')
    assert.equal(task.time1!.value, '2026年9月29日 18:30', 'time1=截止时间（日期＋时刻）')
    assert.equal(task.time2!.value, '2026年9月29日', 'time2=日期（纯日期渲染中文）')

    // 到期族：到期日只有日期没有时刻，同一 time1 槽位须渲染为纯中文日期（不得补 00:00）
    const expiry = wechat.buildTemplateData(def, {
      thing1: { value: '进口澳洲和牛M9西冷牛排（今天到期）等 12 件临期' },
      thing2: { value: '近7天临期 12 件' },
      time3: { value: '2026-10-05' },
      date3: { value: '2026-09-29' },
    })
    assert.equal(expiry.time1!.value, '2026年10月5日', 'time1=到期日（纯日期形态）')
    assert.equal(expiry.thing1!.value.length, 20, 'thing1 超 20 字须截断（微信 thing 硬限，站内与飞书保全量）')

    // 缺失回退：time3/date3 均缺 → 两槽位回落 @created_at（带时刻），不得传空串
    const fb = wechat.buildTemplateData(def, { thing1: { value: '盘点' } }, { createdAt: '2026-09-29T08:00:00+08:00' })
    assert.equal(fb.time1!.value, '2026年9月29日 08:00', 'time3 缺失应回退 @created_at')
    assert.equal(fb.time2!.value, '2026年9月29日 08:00', 'date3 缺失应回退 @created_at')
    assert.equal(fb.thing2, undefined, 'thing2 缺失时该槽位不传（微信空槽位报错）')
  })

  test('时间槽位只认「日期开头」整串：残缺形态原样透传＝会被微信拒（触发点必须补全日期）', () => {
    // 缺口 D 的行为钉：task_escalate 旧载荷用 String(due_at).slice(5,16) 得「09-29 10:30」，
    // formatTimeValue 正则不匹配即原样透传，微信侧判 time.DATA 非法 → 整条 failed 白耗 3 轮重试。
    // 通道出口不做「猜年份」的补救（猜错就是错数据），故约束落在触发点侧补全日期。
    const def = wechat.templateForNotifyType('task_escalate')!
    const raw = wechat.buildTemplateData(def, { thing1: { value: '开店检查' }, time3: { value: '09-29 10:30' } })
    assert.equal(raw.time1!.value, '09-29 10:30', '残缺形态不被格式化（原样透传，故触发点禁传）')
    const full = wechat.buildTemplateData(def, { thing1: { value: '开店检查' }, time3: { value: '2026-09-29 10:30' } })
    assert.equal(full.time1!.value, '2026年9月29日 10:30', '补全日期才渲染成微信口径')
  })
})

// ═══════════════════════════════════════════════════════
// ②③ 发送体契约 + 错误码三态（mock fetch）
// ══════════════════════════════════════════════════════

test.group('WxEmployeeRelationMsg · 发送', (group) => {
  let restore: () => void

  group.setup(async () => { await setWxCredentialsSet(); restore = installFetchMock() })
  group.teardown(async () => { restore?.(); await clearWxCredentials() })

  test('发送体契约：URL 路径 / touser=openid / data 为字符串且内嵌一层 data / thing ≤20', async () => {
    sendQueue = [{ errcode: 0, errmsg: 'ok' }]
    calls = []
    // 造数即判据（OD-12-C 批 2 体例：测试自造的模板字段值留本文件做具名常量，不进文案单源）——
    // thing1 只写一次，入参与出参断言共用同一份，钉的是「原样透传」而非某句中文。
    const thing1Value = '待审批主题'
    const r = await wechat.sendEmployeeRelationMsg({
      notifyType: 'approval_pending',
      openid: 'o_contract_openid',
      page: 'pages/notification/relay/index?notif_id=9&redirect=x',
      data: {
        thing1: { value: thing1Value },
        thing2: { value: '已通过' },
        thing3: { value: '张三'.repeat(20) },
        thing4: { value: '无' },
      },
      recipientName: '张三',
    })
    assert.equal(r.outcome, 'sent')

    const send = calls.find((c) => c.url.includes('/employeerelationmsg/send'))
    assert.ok(send, '应调用用工关系消息发送接口')
    assert.match(
      send!.url,
      /\/cgi-bin\/message\/wxopen\/employeerelationmsg\/send\?access_token=TEST_TOKEN/,
      `URL 应命中官方发送接口: ${send!.url}`,
    )
    assert.equal(send!.body.touser, 'o_contract_openid', 'touser 必须为 openid')
    assert.equal(send!.body.template_id, APPROVAL_TPL_ID, 'template_id 应为已审批模板')
    assert.equal(typeof send!.body.data, 'string', 'data 必须是 JSON 字符串（非对象）')
    const inner = JSON.parse(send!.body.data)
    assert.ok(inner.data, 'data 须内嵌一层 data（官方文档要求的结构）')
    assert.equal(inner.data.thing1.value, thing1Value)
    for (const [k, v] of Object.entries(inner.data)) {
      if (k.startsWith('thing')) {
        assert.ok(String((v as any).value).length <= 20, `${k} 值应 ≤20 字符，实际 ${(v as any).value}`)
      }
    }
  })

  //   由上方「发送体契约」与下方「任务两点」两例覆盖。

  //   其唯一独有判据「载荷里多出的 actor 键不在 fieldMap 内 → 绝不外发微信」已并入下一例（task_remind
  //   载荷同样多带一枚 actor），避免这条通用约束随域一起丢。
  test('任务两点走 wechat.tpl_task_expiry 模板（2026-09-29 接入）', async () => {
    sendQueue = [{ errcode: 0, errmsg: 'ok' }, { errcode: 0, errmsg: 'ok' }]
    calls = []
    // 任务族（task_remind）：截止时间带时刻
    const r1 = await wechat.sendEmployeeRelationMsg({
      notifyType: 'task_remind',
      openid: 'o_task_openid',
      page: 'pages/task-detail/index?instance_id=7&team_id=1',
      data: {
        thing1: { value: '冷柜温度检查' },
        thing2: { value: '待完成，请及时处理' },
        time3: { value: '2026-09-29 18:30' },
        date3: { value: '2026-09-29' },
        // fieldMap 之外的多余键（原积分模板的 actor 判据并到这里）：只进站内/飞书，绝不外发微信
        actor: { value: '张三' },
      },
    })
    assert.equal(r1.outcome, 'sent')
    const sends = calls.filter((c) => c.url.includes('/employeerelationmsg/send'))
    assert.equal(sends.length, 1, '该点应发出')
    for (const s of sends) {
      assert.equal(s.body.template_id, TASK_EXPIRY_TPL_ID, 'template_id 应为「任务待办提醒」模板')
    }
    const task = JSON.parse(sends[0]!.body.data).data
    assert.equal(
      JSON.stringify(task).includes('张三'),
      false,
      'fieldMap 外的键（actor）不得外发微信（模板槽位集是白名单，不是并集）',
    )
    assert.equal(task.thing1.value, '冷柜温度检查', 'thing1=事项名称')
    assert.equal(task.thing2.value, '待完成，请及时处理', 'thing2=事项进度')
    assert.equal(task.time1.value, '2026年9月29日 18:30', 'time1=截止时间')
    assert.equal(task.time2.value, '2026年9月29日', 'time2=日期')
  })

  test('wechatNotifyReady：已登记模板点 → true；仅站内点 → false（通道判定 canon 单源）', async () => {
    assert.equal(await wechat.wechatNotifyReady('approval_pending'), true, '审批进度通知模板已登记 → 微信通道可用')
    //   （两枚通知点已从 canon 枚举与模板登记表摘除，函数对未知点返回 false）。
    //  接入：任务与到期三点同源（缺口 C 的行为钉——触发点侧的通道判定就此收归本函数）
    for (const k of ['task_remind', 'task_escalate']) {
      assert.equal(await wechat.wechatNotifyReady(k), true, `${k} 模板已登记 → 微信通道可用`)
    }
    //  接入：单据关注扇出两点同源（「甲·一条盖两点」）
    for (const k of ['comment_added', 'entity_progress']) {
      assert.equal(await wechat.wechatNotifyReady(k), true, `${k} 模板已登记 → 微信通道可用`)
    }
    // 负例靶点＝乙类未申请点 task_pending_verify（带外发意图但无模板；分类判据单源＝canon 头部）
    assert.equal(await wechat.wechatNotifyReady('task_pending_verify'), false, '未登记模板点 → 微信通道不可用')
  })

  test('page 空串/纯空白 → 兜底首页仍发送（微信 page 必填，空串线上实测判 40097）', async () => {
    sendQueue = [
      { errcode: 0, errmsg: 'ok' },
      { errcode: 0, errmsg: 'ok' },
    ]
    calls = []
    for (const bad of ['', '   ']) {
      const r = await wechat.sendEmployeeRelationMsg({
        notifyType: 'approval_pending',
        openid: 'o_page_fallback',
        page: bad,
        data: { thing1: { value: '待审批' } },
      })
      assert.equal(r.outcome, 'sent', `page=${JSON.stringify(bad)} 应兜底后正常发送`)
    }
    const sends = calls.filter((c) => c.url.includes('/employeerelationmsg/send'))
    assert.equal(sends.length, 2, '两次调用都应外发')
    for (const s of sends) {
      assert.equal(String(s.body.page), 'pages/splash/splash', '空/空白 page 应兜底为首页')
    }
  })

  test('错误码三态：40256/50001/40257 → skipped；43104/-1/网络异常 → failed', async () => {
    const cases: Array<[Record<string, any> | Error, string]> = [
      [{ errcode: 40256, errmsg: 'invalid employee relation' }, 'skipped'],
      [{ errcode: 50001, errmsg: 'user unauthorized' }, 'skipped'],
      [{ errcode: 40257, errmsg: 'decode touser error' }, 'skipped'],
      [{ errcode: 43104, errmsg: 'this app does not have permission' }, 'failed'],
      [{ errcode: -1, errmsg: 'system busy' }, 'failed'],
      [new Error('network timeout'), 'failed'],
    ]
    for (const [response, expected] of cases) {
      sendQueue = [response]
      const r = await wechat.sendEmployeeRelationMsg({
        notifyType: 'approval_pending',
        openid: 'o_errcode_openid',
        page: 'pages/notification/relay/index?notif_id=1',
        data: { thing1: { value: '待审批' } },
      })
      const label = response instanceof Error ? 'network timeout' : `errcode=${response.errcode}`
      assert.equal(r.outcome, expected, `${label} 应判定 ${expected}，实际 ${r.outcome}`)
      if (expected === 'failed') {
        assert.equal(typeof r.reason, 'string', `${label} 应带失败原因（供 last_error 审计）`)
      }
    }
  })

  test('未命中模板 / 无 openid → skipped 且零外发（不调发送接口）', async () => {
    sendQueue = []
    calls = []
    // 样本点换靶：comment_added / entity_progress 已于  登记 doc_follow，禁再作「未登记」样本
    // （那批 task_* 同族教训＝铁律 §5.5 ③：语义演进后负例须换样本，禁继续叙述旧语义）
    const noTpl = await wechat.sendEmployeeRelationMsg({
      notifyType: 'task_pending_verify',
      openid: 'o_some_openid',
      page: 'pages/task-detail/index?instance_id=1',
      data: { thing1: { value: '待核验提醒' } },
    })
    assert.equal(noTpl.outcome, 'skipped', '未申请模板的通知点应 skipped')
    const noOpenid = await wechat.sendEmployeeRelationMsg({
      notifyType: 'approval_pending',
      openid: null,
      page: 'pages/notification/relay/index?notif_id=2',
      data: { thing1: { value: '待审批' } },
    })
    assert.equal(noOpenid.outcome, 'skipped', '无 openid 应 skipped（脏数据重试无意义）')
    assert.equal(calls.filter((c) => c.url.includes('/employeerelationmsg/send')).length, 0, '两种情形都不应发起发送请求')
  })

  test('access_token 复用 notify.ts 单一缓存（不二次拉取）', async () => {
    // 缓存是进程级单源：本组前置用例已拉过 token，须先清零，否则断言到 0 次拉取（假绿）
    const notifySvc = await import('../app/services/notify.js')
    notifySvc.resetNotifyCaches()
    sendQueue = [{ errcode: 0 }, { errcode: 0 }]
    calls = []
    await wechat.sendEmployeeRelationMsg({
      notifyType: 'approval_pending', openid: 'o_tok', page: 'p', data: { thing1: { value: 'a' } },
    })
    await wechat.sendEmployeeRelationMsg({
      notifyType: 'approval_pending', openid: 'o_tok', page: 'p', data: { thing1: { value: 'b' } },
    })
    assert.equal(calls.filter((c) => c.url.includes('/cgi-bin/token')).length, 1, 'token 应命中缓存，只拉一次')
  })
})

// ═══════════════════════════════════════════════════════
// ⑥⑦ 抄送排除 + 双发不牵连（状态机三态）
// ═══════════════════════════════════════════════════════

test.group('WechatNotify · 状态机与通道收敛', (group) => {
  let ownerToken: string
  let ownerId: number
  let ccUserId: number

  group.setup(async () => {
    const owner = await createOwnerTeam('wxn')
    ownerToken = owner.token
    ownerId = owner.userId
    const cc = await login('wxn-cc')
    ccUserId = cc.userId
    await resetAll()
  })

  group.teardown(async () => { await resetAll() })

  // 标题订正（U-P1-18 后半项）：本例 sender 对 feishu 返回 true，属**部分** skipped
  // （飞书真实发出），故行终态仍为 sent；真正的「全 skipped → skipped」见下一例。
  test('三态聚合：部分 skipped（飞书成功）→ 行终态 sent（retry_count 不变、sent_at 已记）', async () => {
    await resetAll()
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({
      userId: ownerId, teamId: 1, notifyType: 'task_escalate',
      title: '跳过', content: '微信未订阅', page: 'pages/task-detail/index?instance_id=1',
      channels: ['feishu', 'wechat'],
    })
    assert.ok(row)
    const res = await svc.dispatchPendingNotifications(50, async (_r, ch) => (ch === 'wechat' ? 'skipped' : true))
    assert.equal(res.sent, 1)
    const after = await Notifications.find(row!.id)
    assert.equal(after!.dispatch_status, 'sent', 'skipped 不算失败，行终态应为 sent')
    assert.equal(Number(after!.retry_count), 0, 'skipped 不应触发重试计数')
    assert.ok(after!.sent_at, 'sent_at 应记录')
  })

  test('三态聚合：全 skipped（无一真实发出）→ 行终态 skipped，不得谎报 sent', async () => {
    await resetAll()
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({
      userId: ownerId, teamId: 1, notifyType: 'task_escalate',
      title: '全跳过', content: '两通道皆不可发', page: 'pages/task-detail/index?instance_id=3',
      channels: ['feishu', 'wechat'],
    })
    assert.ok(row)
    const res = await svc.dispatchPendingNotifications(50, async () => 'skipped')
    assert.equal(res.sent, 0, '零条真实发出 → 不得计 sent')
    assert.equal(res.skipped, 1)
    const after = await Notifications.find(row!.id)
    assert.equal(
      after!.dispatch_status, 'skipped',
      '通道全部 skipped → 行终态应为 skipped（旧实现记 sent = 谎报已发送）',
    )
    assert.equal(after!.sent_at, null, '未真实发出不得写 sent_at')
    assert.equal(Number(after!.retry_count), 0, 'skipped 不应触发重试计数')
  })

  test('三态聚合：failed 重试 3 次后终态 failed；单次 failed 滞留 pending', async () => {
    await resetAll()
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({
      userId: ownerId, teamId: 1, notifyType: 'task_escalate',
      title: '失败', content: 'app 无权限', page: 'pages/task-detail/index?instance_id=2',
      channels: ['wechat'],
    })
    assert.ok(row)
    await svc.dispatchPendingNotifications(50, async () => 'failed')
    const mid = await Notifications.find(row!.id)
    assert.equal(mid!.dispatch_status, 'pending', '未达重试上限应滞留 pending')
    assert.equal(Number(mid!.retry_count), 1)
    await svc.dispatchPendingNotifications(50, async () => 'failed')
    await svc.dispatchPendingNotifications(50, async () => 'failed')
    const fin = await Notifications.find(row!.id)
    assert.equal(fin!.dispatch_status, 'failed', '重试 3 次后应终态 failed')
    assert.equal(Number(fin!.retry_count), 3)
  })

  test('双发不牵连：微信 skipped 时飞书照发，行终态 sent（飞书不限流）', async () => {
    await resetAll()
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({
      userId: ownerId, teamId: 1, notifyType: 'approval_pending',
      title: '双发', content: '微信跳过飞书正常', page: 'pages/approval/index?team_id=1',
      channels: ['feishu', 'wechat'],
    })
    const seen: string[] = []
    const res = await svc.dispatchPendingNotifications(50, async (_r, ch) => {
      seen.push(ch)
      return ch === 'wechat' ? 'skipped' : true
    })
    assert.deepEqual(seen, ['feishu', 'wechat'], '两通道都应尝试（能发全发）')
    assert.equal(res.sent, 1)
    const after = await Notifications.find(row!.id)
    assert.equal(after!.dispatch_status, 'sent')
  })

  test('抄送排除：cc 副本 channels 不含 wechat，原收件人仍双发', async () => {
    await resetAll()
    const save = await savePoint(ownerToken, 'comment_added', { cc_user_ids: [ccUserId], wechat_rate_limit_seconds: 0 })
    assert.equal(save.code, 0, `save 应成功: ${JSON.stringify(save)}`)
    const svc = await import('../app/services/notification.js')
    await svc.createNotification({
      userId: ownerId, teamId: 1, notifyType: 'comment_added',
      title: '新评论', content: '抄送排除', page: 'pages/task/index/index?team_id=1',
      channels: ['feishu', 'wechat'],
    })
    const rows = await Notifications.query().where('notify_type', 'comment_added').orderBy('id', 'asc')
    assert.equal(rows.length, 2, `应落 1 主行 + 1 副本，实际 ${rows.length}`)
    const main = rows.find((r) => r.user_id === ownerId)!
    const cc = rows.find((r) => r.user_id === ccUserId)!
    assert.deepEqual(JSON.parse(main.channels), ['feishu', 'wechat'], '原收件人应双发')
    assert.deepEqual(JSON.parse(cc.channels), ['feishu'], '抄送副本不应发微信（新规②）')
  })
})

// ═══════════════════════════════════════════════════════
// ④⑤ 限流（收件人 × 通知点）
// ═══════════════════════════════════════════════════════

test.group('WechatNotify · 限流', (group) => {
  let ownerToken: string
  let ownerId: number
  let otherId: number

  group.setup(async () => {
    const owner = await createOwnerTeam('wxl')
    ownerToken = owner.token
    ownerId = owner.userId
    const other = await login('wxl-other')
    otherId = other.userId
    await resetAll()
  })

  group.teardown(async () => { await resetAll() })

  test('窗口内第二条剔除 wechat 但保留 feishu；不同收件人独立判定', async () => {
    await resetAll()
    const save = await savePoint(ownerToken, 'approval_pending', { wechat_rate_limit_seconds: 180 })
    assert.equal(save.code, 0, `save 应成功: ${JSON.stringify(save)}`)
    const svc = await import('../app/services/notification.js')
    const mk = (userId: number, title: string) => svc.createNotification({
      userId, teamId: 1, notifyType: 'approval_pending',
      title, content: '限流', page: 'pages/approval/index?team_id=1',
      channels: ['feishu', 'wechat'],
    })

    const a = await mk(ownerId, '第一条')
    assert.deepEqual(JSON.parse((await Notifications.find(a!.id))!.channels), ['feishu', 'wechat'], '首条应双发')

    const b = await mk(ownerId, '第二条')
    const dbB = (await Notifications.find(b!.id))!
    assert.deepEqual(JSON.parse(dbB.channels), ['feishu'], '窗口内第二条应剔除 wechat（飞书仍发）')
    assert.equal(dbB.dispatch_status, 'pending', '限流不影响站内落库与外发队列')
    const count = await Notifications.query().where('user_id', ownerId).count('* as c')
    assert.equal(Number((count as any)[0]?.$extras?.c ?? 0), 2, '限流只在通道层，站内两行都要落库')

    const c = await mk(otherId, '另一收件人')
    assert.deepEqual(JSON.parse((await Notifications.find(c!.id))!.channels), ['feishu', 'wechat'], '限流维度是「收件人 × 通知点」，另一收件人不受影响')
  })

  test('wechat_rate_limit_seconds=0 → 不限流', async () => {
    await resetAll()
    const save = await savePoint(ownerToken, 'approval_pending', { wechat_rate_limit_seconds: 0 })
    assert.equal(save.code, 0)
    const svc = await import('../app/services/notification.js')
    const mk = () => svc.createNotification({
      userId: ownerId, teamId: 1, notifyType: 'approval_pending',
      title: '不限流', content: '0=不限', page: 'pages/approval/index?team_id=1',
      channels: ['feishu', 'wechat'],
    })
    const a = await mk()
    const b = await mk()
    assert.deepEqual(JSON.parse((await Notifications.find(a!.id))!.channels), ['feishu', 'wechat'])
    assert.deepEqual(JSON.parse((await Notifications.find(b!.id))!.channels), ['feishu', 'wechat'], '0 = 不限流，第二条仍双发')
  })

  test('限流判定只认含 wechat 的历史行（不含 wechat 的行不参与，防空转永久静默）', async () => {
    await resetAll()
    const save = await savePoint(ownerToken, 'task_remind', { wechat_rate_limit_seconds: 180 })
    assert.equal(save.code, 0)
    const svc = await import('../app/services/notification.js')
    const mk = (title: string) => svc.createNotification({
      userId: ownerId, teamId: 1, notifyType: 'task_remind',
      title, content: '只认含 wechat 的历史行', page: 'pages/task/index/index?team_id=1',
      channels: ['feishu', 'wechat'],
    })

    // A：含 wechat，回拨到窗口外（180s 之前）
    const a = await mk('窗口外')
    await Notifications.query().where('id', a!.id).update({ created_at: east8Shift(-300) })

    // B：此刻 A 已在窗口外 → 落库时含 wechat；随后人为改成「被限流剔除」的形态（不含 wechat）并置于窗口内
    const b = await mk('被剔除')
    await Notifications.query().where('id', b!.id).update({
      channels: JSON.stringify(['feishu']),
      created_at: east8Shift(-100),
    })

    // C：窗口内存在 B（不含 wechat）——但 B 不该参与判定 → C 应仍双发
    const c = await mk('窗口内新生')
    assert.deepEqual(
      JSON.parse((await Notifications.find(c!.id))!.channels),
      ['feishu', 'wechat'],
      '不含 wechat 的历史行不得计入限流判定',
    )
  })
})

// ═══════════════════════════════════════════════════════
// ⑧ 收件人取 openid（defaultSender 端到端回归）
// ═══════════════════════════════════════════════════════

test.group('WechatNotify · defaultSender 端到端', (group) => {
  let ownerId: number
  let restore: () => void

  group.setup(async () => {
    const owner = await createOwnerTeam('wxe')
    ownerId = owner.userId
    await setWxCredentialsSet()
    await resetAll()
    // 桩必须在 setup 内所有可失败步骤之后安装：setup 抛错时 Japa 不跑 teardown，
    // 先装桩会把 globalThis.fetch 泄漏给后续所有组（含其它 spec 的 login()）。
    restore = installFetchMock()
  })

  group.teardown(async () => {
    restore?.()
    await clearWxCredentials()
    await resetAll()
  })

  test('touser 传 users.openid（不是 users.id），page 走通知转发层', async () => {
    const openid = `o_e2e_${Date.now()}`
    await Users.query().where('id', ownerId).update({ openid })
    const svc = await import('../app/services/notification.js')
    const row = await svc.createNotification({
      userId: ownerId, teamId: 1, notifyType: 'approval_pending',
      title: '端到端', content: 'openid 回归', page: 'pages/approval/index?team_id=1',
      channels: ['wechat'],
    })
    assert.ok(row)
    sendQueue = [{ errcode: 0 }]
    calls = []
    await svc.dispatchPendingNotifications(200)

    const send = calls.find((c) =>
      c.url.includes('/employeerelationmsg/send') && String(c.body?.page ?? '').includes(`notif_id=${row!.id}`))
    assert.ok(send, `应发出该行的微信消息: ${JSON.stringify(calls.map((c) => c.url))}`)
    assert.equal(send!.body.touser, openid, 'touser 必须为 users.openid（历史 bug：曾误传 users.id）')
    assert.match(String(send!.body.page), /^pages\/notification\/relay\/index\?notif_id=/, 'page 应走通知转发层')
  })
})

// ═══════════════════════════════════════════════════════
// ⑨ 授权信息
// ═══════════════════════════════════════════════════════

test.group('WechatNotify · 用工关系授权信息', (group) => {
  let ownerToken: string

  group.setup(async () => {
    const owner = await createOwnerTeam('wxa')
    ownerToken = owner.token
  })

  test('notification.wechat_auth：返回 {enabled, tpl_ids, pending_tpl_ids}（结构契约）', async () => {
    const r = await api(ownerToken, 'notification.wechat_auth', {})
    assert.equal(r.code, 0, `wechat_auth 应成功: ${JSON.stringify(r)}`)
    assert.equal(typeof r.data.enabled, 'boolean')
    assert.ok(Array.isArray(r.data.tpl_ids), 'tpl_ids 应为数组')
    // enabled 取决于【服务进程】的微信凭证（HTTP 走独立进程，进程内 setWxCredentialsSet 读不到；
    // 本地 .env 可能带真实 app_id）→ 此处只断言布尔契约，前端的整块隐藏分支由该布尔驱动。
    // tpl_ids 恒来自 canon 默认值（按 canon 登记顺序：审批进度通知 +  待办提醒 +  单据关注动态提醒；
    assert.deepEqual(r.data.tpl_ids, [APPROVAL_TPL_ID, TASK_EXPIRY_TPL_ID, DOC_FOLLOW_TPL_ID])
    // pending_tpl_ids（订阅真值收归服务端）= 本人未订集合，是授权条显隐与发起入参的唯一判据。
    // 真值行随各 spec 共享库的发送用例增减，故此处只钉「必为已登记模板 ID 的子集」，逐条收敛语义见 wx_subscription_truth.spec。
    assert.ok(Array.isArray(r.data.pending_tpl_ids), 'pending_tpl_ids 应为数组')
    assert.ok(
      r.data.pending_tpl_ids.every((id: string) => r.data.tpl_ids.includes(id)),
      '未订集合只能是已登记集合的子集（不得凭空造模板 ID）',
    )
  })

  test('wechatAuthInfo：app_id 已配置 → enabled=true 且 tpl_ids 含已登记模板 ID', async () => {
    await setWxCredentialsSet()
    try {
      const info = await wechat.wechatAuthInfo()
      assert.equal(info.enabled, true)
      assert.deepEqual(info.tpl_ids, [APPROVAL_TPL_ID, TASK_EXPIRY_TPL_ID, DOC_FOLLOW_TPL_ID])
    } finally {
      await clearWxCredentials()
    }
  })
})
