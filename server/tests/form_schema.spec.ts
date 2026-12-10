// tests/form_schema.spec.ts — 表单引擎·表单库集成验收（Phase 1）
//       image maxCount 越界）；发布语义（draft→published、version+1、快照不可变、
//       改名不影响历史版本、重复发布空转拒绝、disabled 不可编辑/发布、disabled→draft 恢复）；
//       权限（非 owner → 403）。
// 纯 HTTP 集成测试：走 POST /api action 协议；数据经 action 自身落库（自足，不依赖其它 spec）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'
import { login } from './helpers'
import { seedOwnerTeam, dropOwnerTeam } from './fixtures/owner-team.js'
import { COPY } from './fixtures/error-copy.js'
import { ERROR_CODES } from '../app/services/util.js'


async function call(token: string, action: string, data: Record<string, unknown>) {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  return (await res.json()) as { code: number; msg: string; data?: any }
}

/** 合法两字段规则（text + single_select） */
function okRules(_name = 'f') {
  return [
    { field: 'clean_status', title: '卫生情况', type: 'single_select', required: true,
      options: [{ label: '已清洁', value: 'clean' }, { label: '未清洁', value: 'dirty' }] },
    { field: 'note', title: '备注', type: 'textarea', required: false },
  ]
}

test.group('表单引擎·表单库', (group) => {
  let ownerToken = ''
  let staffToken = ''
  /** 本档自建店：老板判据单源＝成员表 active owner 行，写死 openid 不再自带老板身份 */
  let teamId = 0

  group.setup(async () => {
    const owner = await login(`fs-owner-${process.pid}-${Date.now()}`, '示例老板')
    ownerToken = owner.data.token
    teamId = (await seedOwnerTeam(`fs店-${process.pid}-${Date.now()}`, owner.data.user_id)).teamId
    // 非 owner：全新用户（无任何店 membership）→ handler 内 assertOwner 拦截 403
    const staff = await login(`fs-staff-${process.pid}-${Date.now()}`, '路人')
    staffToken = staff.data.token
  })

  group.teardown(async () => {
    // 先还原表单库快照再删成员行：本档建的 form_schemas / form_schema_versions 的
    //   created_by 挂在本店席位上（RESTRICT 外键），顺序反了 teardown 直接炸。
    await (await import('./shared_baseline.js')).restoreFormBaseline()
    await dropOwnerTeam(teamId)
  })

  test('结构校验负例：非法 type / options 缺失 / checklist 缺 items / image maxCount 越界', async () => {
    const cases: Array<[any[], RegExp]> = [
      [[{ title: 'A', type: 'ghost_type' }], /type 非法/],
      [[{ title: 'A', type: 'single_select' }], /必须配置非空 options/],
      [[{ title: 'A', type: 'checklist' }], /必须配置非空 items/],
      [[{ title: 'A', type: 'image', maxCount: 99 }], /maxCount 必须是 1~9/],
      [[], /至少需要一个字段/],
      [[{ title: 'A', type: 'checklist', items: [{ title: 'X' }], allRequired: 'yes' }], /allRequired 必须是布尔/],
    ]
    for (const [rules, re] of cases) {
      const r = await call(ownerToken, 'form_schema.save', { name: 'bad', form_rules: rules })
      assert.strictEqual(r.code, 400, `应 400：${JSON.stringify(rules)}`)
      assert.match(r.msg, re, `文案应匹配 ${re}，实际：${r.msg}`)
    }
  })

  test('field/key 自动生成：缺 field → 后端生成 slug 或 fallback；缺 items[].key → 自动生成', async () => {
    // 缺 field / 缺 key / key 非法字符串 → 全部自动补
    const rules = [
      { title: '卫生情况', type: 'single_select', required: true,
        options: [{ label: '已清洁', value: 'clean' }, { label: '未清洁', value: 'dirty' }] },
      { field: 'note', title: '备注', type: 'textarea', required: false }, // 显式 field 保留
      { title: '检查项', type: 'checklist', allRequired: true,
        items: [
          { title: '垃圾桶清理', key: 'bin_clean' }, // 显式 key 保留
          { title: '门锁完好' },                       // 缺 key → 自动生成
          { title: '摄像头正常', key: '' },             // 空 key → 自动生成
        ] },
    ]
    const created = await call(ownerToken, 'form_schema.save', { name: '自动生成', form_rules: rules })
    assert.strictEqual(created.code, 0, JSON.stringify(created))
    // 发布后看快照（已含归一化后的 field/key/allRequired→required）
    const pub = await call(ownerToken, 'form_schema.publish', { id: created.data.id })
    assert.strictEqual(pub.code, 0)
    const ver = await call(ownerToken, 'form_schema.versions', { id: created.data.id })
    const snap = JSON.parse(ver.data[0].form_rules)
    assert.ok(Array.isArray(snap), '快照应为数组')
    // 第 0 条：field 应为 slug（'卫生情况' → 中文 slug fallback → field_1 或 huan_qing 啥的）
    assert.ok(snap[0].field, '自动生成的 field 不能为空')
    assert.ok(/^[A-Za-z]/.test(snap[0].field), `field 应字母开头，实际：${snap[0].field}`)
    // 第 1 条：显式 field 保留
    assert.strictEqual(snap[1].field, 'note')
    // 第 2 条（checklist）：allRequired → 隐式 required=true
    assert.strictEqual(snap[2].required, true, 'allRequired=true → 归一化 required=true')
    for (const it of snap[2].items) {
      assert.ok(it.key, `item key 不能为空（title=${it.title}）`)
      assert.ok(/^[A-Za-z]/.test(it.key), `item key 应字母开头，实际：${it.key}`)
    }
  })

  test('发布语义：draft→published、version+1、快照不可变、改名不影响历史版本', async () => {
    const rules = okRules()
    const created = await call(ownerToken, 'form_schema.save', { name: '交接检查单', form_rules: rules })
    assert.strictEqual(created.code, 0, JSON.stringify(created))
    const id = created.data.id
    assert.strictEqual(created.data.status, 'draft')
    assert.strictEqual(created.data.current_version, 0)

    // 发布 v1
    const pub1 = await call(ownerToken, 'form_schema.publish', { id })
    assert.strictEqual(pub1.code, 0, JSON.stringify(pub1))
    assert.strictEqual(pub1.data.status, 'published')
    assert.strictEqual(pub1.data.current_version, 1)

    // v1 快照存在
    const v1 = await call(ownerToken, 'form_schema.versions', { id })
    assert.strictEqual(v1.code, 0)
    assert.strictEqual(v1.data.length, 1)
    assert.strictEqual(v1.data[0].version, 1)
    assert.strictEqual(v1.data[0].name, '交接检查单')
    const v1Rules = v1.data[0].form_rules

    // 改名 + 加字段 → 草稿变化，v1 快照不变
    const rules2 = [...okRules(), { field: 'extra', title: '附加', type: 'text' }]
    const upd = await call(ownerToken, 'form_schema.save', { id, name: '改名后的表单', form_rules: rules2 })
    assert.strictEqual(upd.code, 0, JSON.stringify(upd))
    const v1again = await call(ownerToken, 'form_schema.versions', { id })
    assert.strictEqual(v1again.data[0].form_rules, v1Rules, 'v1 快照 form_rules 不可变')
    assert.strictEqual(v1again.data[0].name, '交接检查单', 'v1 快照 name 保留发布时旧名')

    // 发布 v2
    const pub2 = await call(ownerToken, 'form_schema.publish', { id })
    assert.strictEqual(pub2.code, 0, JSON.stringify(pub2))
    assert.strictEqual(pub2.data.current_version, 2)
    const v2 = await call(ownerToken, 'form_schema.versions', { id })
    assert.strictEqual(v2.data.length, 2)
    assert.strictEqual(v2.data[0].version, 2, '倒序：首条为 v2')
    assert.strictEqual(v2.data[0].name, '改名后的表单')
  })

  test('重复发布空转拒绝：草稿与最新发布版一致时 publish → 400', async () => {
    const created = await call(ownerToken, 'form_schema.save', { name: '防空转', form_rules: okRules() })
    const id = created.data.id
    const pub = await call(ownerToken, 'form_schema.publish', { id })
    assert.strictEqual(pub.code, 0)
    // 内容未再改动，直接二次发布 → 空转版本，拒绝
    const again = await call(ownerToken, 'form_schema.publish', { id })
    assert.strictEqual(again.code, ERROR_CODES.badRequest, JSON.stringify(again))
    assert.match(again.msg, COPY.form_no_republish)
  })

  test('状态机：published→disable→revertDraft→可编辑；disabled 不可编辑/发布', async () => {
    const created = await call(ownerToken, 'form_schema.save', { name: '状态机', form_rules: okRules() })
    const id = created.data.id
    await call(ownerToken, 'form_schema.publish', { id })
    // disable
    const dis = await call(ownerToken, 'form_schema.disable', { id })
    assert.strictEqual(dis.code, 0)
    assert.strictEqual(dis.data.status, 'disabled')
    // disabled 不可编辑
    const editDisabled = await call(ownerToken, 'form_schema.save', { id, name: 'x', form_rules: okRules() })
    assert.strictEqual(editDisabled.code, 400)
    assert.match(editDisabled.msg, COPY.form_disabled_no_edit)
    // disabled 不可发布
    const pubDisabled = await call(ownerToken, 'form_schema.publish', { id })
    assert.strictEqual(pubDisabled.code, 400)
    assert.match(pubDisabled.msg, COPY.form_disabled_no_publish)
    // revertDraft → draft 可编辑
    const rev = await call(ownerToken, 'form_schema.revertDraft', { id })
    assert.strictEqual(rev.code, 0)
    assert.strictEqual(rev.data.status, 'draft')
    const editDraft = await call(ownerToken, 'form_schema.save', { id, name: '恢复后改名', form_rules: okRules() })
    assert.strictEqual(editDraft.code, 0, JSON.stringify(editDraft))
  })

  test('权限：非 owner 调 form_schema.save → 403', async () => {
    const r = await call(staffToken, 'form_schema.save', { name: '越权', form_rules: okRules() })
    assert.strictEqual(r.code, 403, JSON.stringify(r))
  })
})
