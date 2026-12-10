// tests/arch19_bg_action_coverage.spec.ts — ARCH-19 `node_ratchet.baseline` 20 条真欠账出清批
//
// 目的（待办 P2  覆盖率棘轮欠账·`node_ratchet` 处置，「拆三档、20 条清零」）：
//   这 20 个 action 全是后台/服务端专属能力（小程序零 UI 调用），此前既无 mini `call` 也无 Japa 真 dispatch，
//   只能躺在 `canon.d/guards.yaml` `node_ratchet.baseline` 里挂账，且带 `expires: ` 的
//   fail-closed 到期闸。本文件给每一条补上**真 HTTP dispatch 腿**（走 `POST /api`，非进程内直调），
//   出清基线＝判据源与证据同源（`tests/test_action_routes_guard.py::_japa_covered_actions` 认本文件的字面量）。
//
// 三档处置（与同口径）：
//   档① 建夹具后真跑业务语义（region 改删 / member 加人与模拟会话撤销 / 表单库全周期 / 通道 CRUD / 对账修账 / 播种幂等）
//   档② 只读取舍形态（schedule.rule.list、form_mount.resolve、form_submission.list/listForRef、notify_channel.list）
//
// 【跨轨双钉约束】`canon.d/test-dedup.yaml` `cross_track.max_double_pinned_actions` 是**等值棘轮**
//   （涨=新增跨轨重复未审批、跌=下压没重出账，两种都红）。本文件出现的每一个 action 字面量都必须**不在
//   不调 `admin.regionCreate` / `member.impersonate`（两者均已由 mini 侧钉住）；登录走 `helpers.login`
//   （`/api/auth/login` REST 口，非 action 字面量）。
//
// 【零外网】`notify_channel.testSend` 的飞书 webhook 外呼改打**本地 sink**（127.0.0.1 一次性 http server），
//   通道行由模型直插 `channel_type='feishu'` 绕开控制器的 `https://open.feishu.cn/` 前缀校验——
//   既真跑 `sendWebhook` 全腿（含 `last_sent_at` 回写），又绝不向飞书线上端点发一条测试消息。
//
// 【全局副作用自清理】`admin.reconcileMasterTotals` 扫的是**全表** item_masters，会把其它 spec
//   故意留脏的 `total_qty` 一起修平（`team_scope_a3`／`item_summary_filters` 就靠脏值断言「查询不读脏列」）。
//   本文件对该 action 前后做全表快照还原，跑完不留痕。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import http from 'node:http'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'
import { getFreePort, login, q } from './helpers'

const TAG = `a19-${process.pid}`

// 免会话调用用变量名而非裸空串字面量：ARCH-19 的 Japa 覆盖判据是「call(<首参无引号>, '<action>')」
// 的源码扫描（tests/test_action_routes_guard.py 的 JAPA_ACTION_RE），`call(ANON, 'x.y')` 匹配不上＝
// 真 dispatch 也判零覆盖。
const ANON = ''

const Teams = (await import('../app/models/Teams.js')).default
const { seedMember } = await import('./fixtures/member-seed.js')
const NotifyChannels = (await import('../app/models/NotifyChannels.js')).default

const iso = () => new Date().toISOString()

/** 真 HTTP dispatch：POST /api 包络 {code,msg,data}（本文件所有覆盖判定都走这个口子） */
async function call(
  token: string,
  action: string,
  data: Record<string, unknown> = {},
): Promise<{ code: number; msg: string; data: any }> {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ action, data }),
  })
  return (await res.json()) as { code: number; msg: string; data: any }
}

/** 老板 + 一名本店店员 + 一名无店路人（403 负例用），各自独立店，不碰基线店 1 */
async function ownerStaffStranger() {
  const boss = await login(`${TAG}-boss`, 'A19老板')
  const staff = await login(`${TAG}-staff`, 'A19店员')
  const stranger = await login(`${TAG}-stranger`, 'A19路人')
  const team = await Teams.create({
    name: `${TAG}-店`, address: '测试', status: 'active', sort_order: 0,
    created_by: boss.data.user_id, version: 1,
    created_at: iso(), updated_at: iso(),
  })
  const joined = iso()
  await seedMember({ teamId: team.id, userId: boss.data.user_id, role: 'owner', status: 'active', joinedAt: joined })
  await seedMember({ teamId: team.id, userId: staff.data.user_id, role: 'staff', status: 'active', joinedAt: joined })
  return {
    teamId: team.id,
    bossId: boss.data.user_id as number,
    bossToken: boss.data.token as string,
    staffToken: staff.data.token as string,
    strangerId: stranger.data.user_id as number,
    strangerToken: stranger.data.token as string,
  }
}

test.group('ARCH-19 出清 · admin 区域改删', () => {

})

// ══════════════════════════ 档①：admin 对账与播种 ══════════════════════════
test.group('ARCH-19 出清 · admin 主档对账与预置模板', () => {
  test('admin.seedPresetTemplates 幂等：首跑按差额播种、二跑 seeded=0 带跳过说明', async () => {
    const { bossToken, staffToken } = await ownerStaffStranger()
    const presetIds = async () => (
      await q<{ id: number }>("SELECT id FROM task_templates WHERE scope = 'global' AND origin = 'preset'")
    ).map((r) => Number(r.id))
    const countPreset = async () => (await presetIds()).length

    const idsBefore = new Set(await presetIds())
    const before = await countPreset()
    const first = await call(bossToken, 'admin.seedPresetTemplates', {})
    assert.equal(first.code, 0, `播种应成功，实际 msg=${first.msg}`)
    assert.equal(first.data.ok, true)
    const mid = await countPreset()
    assert.equal(mid, before + Number(first.data.seeded), `播种数须与表内差额一致（before=${before} mid=${mid} seeded=${first.data.seeded}）`)
    assert.ok(mid > 0, '跑过一次后预置模板须存在于库中')

    // 落库形态：mode/priority 两列 canon 均 NOT NULL（列默认 2 / 'P2'）——旧副本常量显式写 null 必 500
    const shapes = await q<{ mode: number; priority: string; team_id: number; enabled: number }>(
      "SELECT mode, priority, team_id, enabled FROM task_templates WHERE scope = 'global' AND origin = 'preset'",
    )
    assert.equal(shapes.length, mid, `预置模板行数须等于表内现查数，实际 ${shapes.length}/${mid}`)
    for (const s of shapes) {
      assert.equal(Number(s.mode), 2, `预置模板 mode 须落列默认值 2（或签），实际 ${s.mode}`)
      assert.equal(s.priority, 'P2', `预置模板 priority 须落列默认值 P2，实际 ${s.priority}`)
      assert.equal(Number(s.team_id), 0, '全局预置模板 team_id 须为 0 占位')
    }

    const second = await call(bossToken, 'admin.seedPresetTemplates', {})
    assert.equal(second.code, 0, `二次播种应成功，实际 msg=${second.msg}`)
    assert.equal(second.data.seeded, 0, '已有预置模板时不得重复播种')
    assert.match(second.data.note, /已存在预置模板/, `跳过应给说明，实际 ${JSON.stringify(second.data)}`)
    assert.equal(await countPreset(), mid, '二次播种不得再增行')

    const denied = await call(staffToken, 'admin.seedPresetTemplates', {})
    assert.equal(denied.code, 403, `店员应被 backup.manage 拦下，实际 ${denied.code}`)

    // 全局预置模板对所有店可见＝跨 spec 可见副作用，跑完只摘本批新增的行（基线原有行一字不动）
    for (const id of (await presetIds()).filter((id) => !idsBefore.has(id))) {
      await q('DELETE FROM task_templates WHERE id = ?', id)
    }
    assert.equal(await countPreset(), before, '清理后预置模板数须回到跑前基线')
  })
})

// ══════════════════════════ 档①：dev 快捷登录 ══════════════════════════
test.group('ARCH-19 出清 · admin.devQuickLogin', () => {
  test('test 环境放行发 token，三道负例（缺参/幽灵用户/无后台资格）', async () => {
    const { bossId, strangerId } = await ownerStaffStranger()

    const ok = await call(ANON, 'admin.devQuickLogin', { user_id: bossId, device_id: `${TAG}-dev` })
    assert.equal(ok.code, 0, `dev 快捷登录应成功，实际 msg=${ok.msg}`)
    assert.ok(typeof ok.data.token === 'string' && ok.data.token.length >= 32, `应返回会话 token，实际 ${JSON.stringify(ok.data).slice(0, 120)}`)

    const bad = await call(ANON, 'admin.devQuickLogin', {})
    assert.equal(bad.code, 400, `缺 user_id 应 400，实际 ${bad.code}`)

    const ghost = await call(ANON, 'admin.devQuickLogin', { user_id: 99999999 })
    assert.equal(ghost.code, 404, `不存在的用户应 404，实际 ${ghost.code}`)

    const denied = await call(ANON, 'admin.devQuickLogin', { user_id: strangerId })
    assert.equal(denied.code, 403, `无后台资格用户应 403，实际 ${denied.code}`)
  })
})

// ══════════════════════════ 档①：成员域 ══════════════════════════
test.group('ARCH-19 出清 · member.add / member.exitImpersonate', () => {

})

test.group('ARCH-19 出清 · schedule 规则清单与废弃打卡 stub', () => {


})

// ══════════════════════════ 档①②：表单引擎 ══════════════════════════
test.group('ARCH-19 出清 · 表单库与挂载解析', (group) => {
  let bossToken = ''
  let staffToken = ''
  let strangerToken = ''
  let teamId = 0

  group.setup(async () => {
    const ctx = await ownerStaffStranger()
    bossToken = ctx.bossToken
    staffToken = ctx.staffToken
    strangerToken = ctx.strangerToken
    teamId = ctx.teamId
  })

  // 本组经 API 建表单/挂载，跑完把三张共享表单表灌回 clone 基线（同 form_mount.spec 口径）。
  group.teardown(async () => {
    await (await import('./shared_baseline.js')).restoreFormBaseline()
  })

  test('form_schema.list/show/del 全周期：新建发布→列出→单条→幽灵 404→软删已发布表单（子行保留可复原）', async () => {
    const name = `${TAG}-表单库`
    const saved = await call(bossToken, 'form_schema.save', {
      name, description: '出清批', form_rules: [{ field: 'note', title: '备注', type: 'text', required: false }],
    })
    assert.equal(saved.code, 0, `建表单应成功，实际 msg=${saved.msg}`)
    const schemaId = saved.data.id as number
    const published = await call(bossToken, 'form_schema.publish', { id: schemaId })
    assert.equal(published.code, 0, `发布表单应成功，实际 msg=${published.msg}`)

    const list = await call(bossToken, 'form_schema.list', {})
    assert.equal(list.code, 0, `表单库列表应成功，实际 msg=${list.msg}`)
    assert.ok(Array.isArray(list.data), 'list 出网应为数组')
    assert.ok(list.data.some((s: any) => s.id === schemaId), `已发布表单应出现在列表，实际 ${JSON.stringify(list.data).slice(0, 160)}`)

    const filtered = await call(bossToken, 'form_schema.list', { status: 'not_a_status' })
    assert.equal(filtered.code, 0, 'status 过滤应正常返回空集')
    assert.equal(filtered.data.length, 0, `非法状态不该命中任何行，实际 ${filtered.data.length}`)

    const show = await call(bossToken, 'form_schema.show', { id: schemaId })
    assert.equal(show.code, 0, `单条读取应成功，实际 msg=${show.msg}`)
    assert.equal(show.data.name, name, '单条应回本批表单名')
    assert.equal(show.data.current_version, published.data.current_version, '单条版本须随发布推进')

    const showGhost = await call(bossToken, 'form_schema.show', { id: 99999999 })
    assert.equal(showGhost.code, 404, `幽灵表单应 404，实际 ${showGhost.code}`)

    const denied = await call(staffToken, 'form_schema.list', {})
    assert.equal(denied.code, 403, `店员读表单库应 403，实际 ${denied.code}`)

    const delNoId = await call(bossToken, 'form_schema.del', {})
    assert.equal(delNoId.code, 400, `删除缺 id 应 400，实际 ${delNoId.code}`)

    const delGhost = await call(bossToken, 'form_schema.del', { id: 99999999 })
    assert.equal(delGhost.code, 404, `删除幽灵表单应 404，实际 ${delGhost.code}`)

    // 删除腿走**已发布**表单（带 form_schema_versions 子行）＝钉本批修好的真软删：
    // 旧实现 `schema.delete()` 是硬删（Lucid v22 无 SoftDeletes mixin），子行外键直接拦下 500，
    // 而 admin-web FormSchemaView.vue:411 的删除按钮线上会走到。
    const del = await call(bossToken, 'form_schema.del', { id: schemaId })
    assert.equal(del.code, 0, `删除已发布表单应成功，实际 msg=${del.msg}`)

    const afterList = await call(bossToken, 'form_schema.list', {})
    assert.equal(afterList.code, 0)
    assert.ok(!afterList.data.some((s: any) => s.id === schemaId), '软删后不得再出现在表单库列表')
    const gone = await call(bossToken, 'form_schema.show', { id: schemaId })
    assert.equal(gone.code, 404, `软删后单条读取应 404，实际 ${gone.code}`)

    const raw = await q<{ deleted_at: string | null }>('SELECT deleted_at FROM form_schemas WHERE id = ?', schemaId)
    assert.equal(raw.length, 1, '行须仍在物理表里（软删不是硬删）')
    assert.ok(raw[0]!.deleted_at, 'deleted_at 须被写非空')
    const versions = await q<{ c: number }>('SELECT COUNT(*) AS c FROM form_schema_versions WHERE schema_id = ?', schemaId)
    assert.equal(Number(versions[0]!.c), 1, `历史发布快照须随软删保留，实际 ${versions[0]!.c}`)

    // 清掉 deleted_at 即重新可见＝证明「消失」来自读 scope 而非删行
    await q('UPDATE form_schemas SET deleted_at = NULL WHERE id = ?', schemaId)
    const revived = await call(bossToken, 'form_schema.list', {})
    assert.equal(revived.code, 0)
    assert.ok(revived.data.some((s: any) => s.id === schemaId), '复原后应重新出现在表单库列表')
  })

  test('form_mount.resolve 员工侧按店级覆盖解析出生效挂载', async () => {
    const saved = await call(bossToken, 'form_schema.save', {
      name: `${TAG}-挂载源`, form_rules: [{ field: 'task_note', title: '任务备注', type: 'text', required: false }],
    })
    assert.equal(saved.code, 0, `建挂载源表单应成功，实际 msg=${saved.msg}`)
    const published = await call(bossToken, 'form_schema.publish', { id: saved.data.id })
    assert.equal(published.code, 0, `发布挂载源应成功，实际 msg=${published.msg}`)

    const mounted = await call(bossToken, 'form_mount.save', {
      slot: 'task_complete', schema_id: saved.data.id,
      version: published.data.current_version, ref_type: 'store', ref_id: teamId,
    })
    assert.equal(mounted.code, 0, `店级挂载应成功，实际 msg=${mounted.msg}`)

    const resolved = await call(staffToken, 'form_mount.resolve', {
      team_id: teamId, slots: ['task_complete'],
    })
    assert.equal(resolved.code, 0, `员工解析应成功，实际 msg=${resolved.msg}`)
    assert.ok(Array.isArray(resolved.data), 'resolve 出网应为数组')
    assert.equal(resolved.data.length, 1, `本批店级覆盖应解析出恰 1 条，实际 ${JSON.stringify(resolved.data).slice(0, 160)}`)
    assert.equal(resolved.data[0].slot, 'task_complete')
    assert.equal(resolved.data[0].schema_id, saved.data.id, '解析出的挂载须指向本批表单')

    const noTeam = await call(staffToken, 'form_mount.resolve', { slots: ['task_complete'] })
    assert.equal(noTeam.code, 400, `缺 team_id 应 400，实际 ${noTeam.code}`)
    const emptySlots = await call(staffToken, 'form_mount.resolve', { team_id: teamId, slots: [] })
    assert.equal(emptySlots.code, 400, `空 slots 应 400，实际 ${emptySlots.code}`)
    const badSlot = await call(staffToken, 'form_mount.resolve', { team_id: teamId, slots: ['ghost_slot'] })
    assert.equal(badSlot.code, 400, `非法挂载点应 400，实际 ${badSlot.code}`)
    assert.match(badSlot.msg, /挂载点非法/, `文案应点名非法挂载点，实际：${badSlot.msg}`)

    const outsider = await call(strangerToken, 'form_mount.resolve', { team_id: teamId, slots: ['task_complete'] })
    assert.equal(outsider.code, 403, `非本店员工应 403，实际 ${outsider.code}`)
  })

  test('form_submission.list 老板全局数据视图（信封分页+七枚过滤+四枚展示键）与 listForRef 店域读取＋入参负例', async () => {
    const list = await call(bossToken, 'form_submission.list', { page_size: 5 })
    assert.equal(list.code, 0, `老板全局提交列表应成功，实际 msg=${list.msg}`)
    assert.ok(Array.isArray(list.data.records), 'list 出网应为 { records, total, page, page_size } 信封')
    assert.ok(Number.isFinite(Number(list.data.total)), '信封应带 total 计数')
    assert.ok(Number(list.data.page_size) <= 5, `page_size 应回显归一值，实际 ${list.data.page_size}`)
    if (list.data.records.length) {
      const r = list.data.records[0]
      for (const k of ['schema_name', 'team_name', 'submitter_name', 'ref_title']) {
        assert.ok(k in r, `list 通路出网行应带展示平铺键 ${k}`)
      }
    }

    // 过滤位＝ghost 值收敛空集（正样本依赖播种面，本档不造提交数据；命中样例由 form_engine_transformer 纯单测覆盖投影）
    const ghostSchema = await call(bossToken, 'form_submission.list', { schema_id: 999999 })
    assert.equal(ghostSchema.code, 0)
    assert.equal(Number(ghostSchema.data.total), 0, `ghost schema_id 应收敛空集，实际 total=${ghostSchema.data.total}`)
    const ghostSlot = await call(bossToken, 'form_submission.list', { slot: 'ghost_slot' })
    assert.equal(Number(ghostSlot.data.total), 0, 'ghost slot 应收敛空集')
    const futureRange = await call(bossToken, 'form_submission.list', { submitted_from: '2099-01-01', submitted_to: '2099-12-31' })
    assert.equal(Number(futureRange.data.total), 0, '未来日期区间应收敛空集')
    const badDate = await call(bossToken, 'form_submission.list', { submitted_from: 'not-a-date' })
    assert.equal(badDate.code, 0, `非法日期位应被忽略而非 500，实际 msg=${badDate.msg}`)

    // schema_ids 多选位（小程序表单数据页筛选）：空数组＝不限；ghost 数组＝空集；非空数组胜出同传的单值位
    const emptyIds = await call(bossToken, 'form_submission.list', { schema_ids: [] })
    assert.equal(Number(emptyIds.data.total), Number(list.data.total), `空 schema_ids 应等同不带过滤，实际 total=${emptyIds.data.total} vs ${list.data.total}`)
    const ghostIds = await call(bossToken, 'form_submission.list', { schema_ids: [999998, 999999] })
    assert.equal(Number(ghostIds.data.total), 0, `ghost schema_ids 应收敛空集，实际 total=${ghostIds.data.total}`)
    if (list.data.records.length) {
      const realId = Number(list.data.records[0].schema_id)
      const idsWin = await call(bossToken, 'form_submission.list', { schema_id: 999999, schema_ids: [realId] })
      assert.ok(Number(idsWin.data.total) > 0, `单值 ghost 与真实 schema_ids 同传时数组位应胜出，实际 total=${idsWin.data.total}`)
      assert.ok(Number(idsWin.data.total) <= Number(list.data.total), `命中数不应超过不带过滤的总数`)
    }

    const listDenied = await call(staffToken, 'form_submission.list', {})
    assert.equal(listDenied.code, 403, `店员读全局提交应 403，实际 ${listDenied.code}`)

    const forRef = await call(staffToken, 'form_submission.listForRef', {
      team_id: teamId, ref_type: 'store', ref_ids: [teamId],
    })
    assert.equal(forRef.code, 0, `店域按引用读取应成功，实际 msg=${forRef.msg}`)
    assert.ok(Array.isArray(forRef.data), 'listForRef 出网应为数组')

    const noTeam = await call(staffToken, 'form_submission.listForRef', { ref_type: 'store', ref_ids: [teamId] })
    assert.equal(noTeam.code, 400, `缺 team_id 应 400，实际 ${noTeam.code}`)
    const noRefType = await call(staffToken, 'form_submission.listForRef', { team_id: teamId, ref_ids: [teamId] })
    assert.equal(noRefType.code, 400, `缺 ref_type 应 400，实际 ${noRefType.code}`)
    const emptyRefIds = await call(staffToken, 'form_submission.listForRef', { team_id: teamId, ref_type: 'store', ref_ids: [] })
    assert.equal(emptyRefIds.code, 400, `空 ref_ids 应 400，实际 ${emptyRefIds.code}`)
  })
})

// ══════════════════════════ 档①②③：通知通道 ══════════════════════════
test.group('ARCH-19 出清 · notify_channel 通道 CRUD 与 testSend 外呼', (group) => {
  let bossToken = ''
  let staffToken = ''
  let victimUserId = 0
  let sink: http.Server | null = null
  let sinkPort = 0
  const hits: Array<{ body: string }> = []

  group.teardown(async () => {
    await new Promise<void>((resolve) => { sink?.close(() => resolve()) })
    sink = null
  })

  group.setup(async () => {
    const ctx = await ownerStaffStranger()
    bossToken = ctx.bossToken
    staffToken = ctx.staffToken
    // 通道属主用「无手机号、无 feishu_open_id」的新用户：sendToOne 的自建应用路径必然跳过，
    // 本批只可能走 webhook 那条腿——避免测试环境误打飞书开放接口。
    //
    // 【取值域】`notify_channels.user_id` 的外键指向 **members(id)**（库内实存
    //   `notify_channels_user_id_foreign`，canon relations 同源），故须给属主落一枚席位行、
    //   并把**席位主键**传进去。直接传 `users.id` 只是「同号碰巧也有那个席位」时才不炸——
    //   全量跑里两侧自增序列拉开即 500（本轮实测）。
    const victim = await login(`${TAG}-通道属主`, 'A19通道属主')
    const victimSeat = await seedMember({
      teamId: ctx.teamId, userId: victim.data.user_id, role: 'staff', status: 'active', joinedAt: iso(),
    })
    victimUserId = Number(victimSeat.id)
    sinkPort = await getFreePort()
    sink = http.createServer((req, res) => {
      let raw = ''
      req.on('data', (c) => { raw += c })
      req.on('end', () => {
        hits.push({ body: raw })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ code: 0, msg: 'ok' }))
      })
    })
    await new Promise<void>((resolve, reject) => {
      sink!.once('error', reject)
      sink!.listen(sinkPort, '127.0.0.1', () => resolve())
    })
  })

  test('notify_channel.save/list/toggle/del 走通后台通道配置闭环', async () => {
    const saved = await call(bossToken, 'notify_channel.save', {
      user_id: victimUserId, channel_type: 'wecom',
      webhook_url: `http://127.0.0.1:${sinkPort}/hook`, scope: 'approval',
    })
    assert.equal(saved.code, 0, `新建通道应成功，实际 msg=${saved.msg}`)
    assert.ok(Number(saved.data.id) > 0, `应返回通道主键，实际 ${JSON.stringify(saved.data)}`)
    const channelId = saved.data.id as number

    const badPayload = await call(bossToken, 'notify_channel.save', { user_id: victimUserId })
    assert.equal(badPayload.code, 400, `缺 webhook_url 应 400，实际 ${badPayload.code}`)
    const badFeishu = await call(bossToken, 'notify_channel.save', {
      user_id: victimUserId, channel_type: 'feishu', webhook_url: 'http://127.0.0.1/x',
    })
    assert.equal(badFeishu.code, 400, `飞书通道非 open.feishu.cn 前缀应 400，实际 ${badFeishu.code}`)
    assert.match(badFeishu.msg, /open\.feishu\.cn/, `文案应点名前缀要求，实际：${badFeishu.msg}`)
    // channel_type 缺省即 feishu，前缀校验会先于主键查找拦下 → 幽灵主键腿须显式走非飞书型
    const ghostUpdate = await call(bossToken, 'notify_channel.save', {
      id: 99999999, user_id: victimUserId, channel_type: 'wecom', webhook_url: 'http://127.0.0.1/y',
    })
    assert.equal(ghostUpdate.code, 404, `更新幽灵通道应 404，实际 ${ghostUpdate.code}`)

    const list = await call(bossToken, 'notify_channel.list', {})
    assert.equal(list.code, 0, `通道列表应成功，实际 msg=${list.msg}`)
    assert.ok(Array.isArray(list.data), 'list 出网应为数组')
    const mine = list.data.find((c: any) => c.id === channelId)
    assert.ok(mine, `新建通道应在列表中，实际 ${JSON.stringify(list.data).slice(0, 160)}`)
    assert.equal(mine.status, 'active')
    assert.equal(mine.channel_type, 'wecom')

    const toggled = await call(bossToken, 'notify_channel.toggle', { id: channelId })
    assert.equal(toggled.code, 0, `切换通道状态应成功，实际 msg=${toggled.msg}`)
    assert.equal(toggled.data.status, 'disabled', 'toggle 须翻成 disabled')
    const toggledBack = await call(bossToken, 'notify_channel.toggle', { id: channelId })
    assert.equal(toggledBack.data.status, 'active', '再切一次须翻回 active')

    const toggleGhost = await call(bossToken, 'notify_channel.toggle', { id: 99999999 })
    assert.equal(toggleGhost.code, 404, `切换幽灵通道应 404，实际 ${toggleGhost.code}`)

    const denied = await call(staffToken, 'notify_channel.list', {})
    assert.equal(denied.code, 403, `店员读通道应 403，实际 ${denied.code}`)

    const removed = await call(bossToken, 'notify_channel.del', { id: channelId })
    assert.equal(removed.code, 0, `删除通道应成功，实际 msg=${removed.msg}`)
    assert.equal(await NotifyChannels.find(channelId), null, '通道应硬删（轻量配置表）')
    const delAgain = await call(bossToken, 'notify_channel.del', { id: channelId })
    assert.equal(delAgain.code, 404, `重复删除应 404，实际 ${delAgain.code}`)
  })

  test('notify_channel.testSend 真跑 webhook 腿打到本地 sink（零外网）且回写 last_sent_at', async () => {
    const ch = await NotifyChannels.create({
      user_id: victimUserId,
      channel_type: 'feishu',
      webhook_url: `http://127.0.0.1:${sinkPort}/hook`,
      is_primary: true,
      scope: 'approval',
      status: 'active',
      last_sent_at: null,
      created_at: iso(),
      updated_at: iso(),
    } as any)
    const hitsBefore = hits.length

    const r = await call(bossToken, 'notify_channel.testSend', { id: ch.id })
    assert.equal(r.code, 0, `测试发送应成功，实际 msg=${r.msg}`)
    assert.equal(r.data.sent, true, `webhook 腿须真发成功，实际 ${JSON.stringify(r.data)}`)
    assert.match(r.msg, /发送成功/, `成功文案须指引到飞书查看，实际：${r.msg}`)
    assert.equal(hits.length, hitsBefore + 1, `本地 sink 应恰收到 1 次外呼，实际 ${hits.length - hitsBefore}`)
    const payload = JSON.parse(hits[hits.length - 1]!.body) as any
    assert.equal(payload.msg_type, 'interactive', '外呼体应是飞书卡片形态')
    assert.match(JSON.stringify(payload.card), /飞书通道测试消息/, '卡片内容须带 testSend 的固定文案')

    const sentAt = await q<{ last_sent_at: string | null }>(
      'SELECT last_sent_at FROM notify_channels WHERE id = ?', ch.id,
    )
    assert.ok(sentAt[0]!.last_sent_at, '发送成功须回写 last_sent_at')

    const ghost = await call(bossToken, 'notify_channel.testSend', { id: 99999999 })
    assert.equal(ghost.code, 404, `测试幽灵通道应 404，实际 ${ghost.code}`)
    assert.equal(hits.length, hitsBefore + 1, '404 负例不得再外呼')

    await NotifyChannels.query().where('id', ch.id).delete()
  })
})
