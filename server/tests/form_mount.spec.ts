// tests/form_mount.spec.ts — 表单引擎·挂载配置器集成验收（Phase 1）
// 覆盖：下拉引用校验（仅 published 可挂、version ≤ current_version 且快照存在、slot 白名单）；
//       同 slot 全局默认唯一负例；挂载点不可变更；店级覆盖全局回退；enabled=false 视同未挂载；
//       删除店级覆盖回退全局；权限（非 owner → 403）。
// 解析语义（resolveMount）经 form_mount.list 间接验证 + service 直调（HTTP 无 resolve 端点；
// resolve 是员工侧读取面，此处以 list + DB 状态断言钉死行为）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { BASE_URL } from './bootstrap.js'
import './factory_helper.js'
import { login } from './helpers'
import { seedOwnerTeam, dropOwnerTeam } from './fixtures/owner-team.js'
import { COPY } from './fixtures/error-copy.js'
import { ERROR_CODES } from '../app/services/util.js'

/** 现役唯一挂载点（canon `form_mount_slot` 唯一值） */
const SLOT = 'task_complete'

const FormMounts = (await import('../app/models/FormMounts.js')).default

async function call(token: string, action: string, data: Record<string, unknown>) {
  const res = await fetch(`${BASE_URL}/api`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: JSON.stringify({ action, data }),
  })
  return (await res.json()) as { code: number; msg: string; data?: any }
}

/** 建一个已发布表单（自足 helper），返回 { id, version } */
async function publishedSchema(token: string, name: string) {
  const rules = [{ field: 'note', title: '备注', type: 'text', required: false }]
  const c = await call(token, 'form_schema.save', { name, form_rules: rules })
  assert.strictEqual(c.code, 0, JSON.stringify(c))
  const p = await call(token, 'form_schema.publish', { id: c.data.id })
  assert.strictEqual(p.code, 0, JSON.stringify(p))
  return { id: c.data.id, version: p.data.current_version }
}

test.group('表单引擎·挂载配置器', (group) => {
  let ownerToken = ''
  let staffToken = ''
  /** 本档自建店（原先写死 `TEAM_1 = 1` 吃基线库预置店，模板克隆后该行不存在） */
  let TEAM_1 = 0

  group.setup(async () => {
    // 本 spec 只测单个挂载点的全局默认唯一性与回退顺序，故清空该挂载点的既有行
    // （BaselineSeeder 预置的挂载会让「新建全局默认」直接撞 409）。
    // 禁 `FormMounts.query().delete()` 抹全表——其它挂载点的种子挂载会被连坐清掉，
    const { borrowSlotMounts } = await import('./form_mount_seed.js')
    await borrowSlotMounts(SLOT)
    const owner = await login(`fm-owner-${process.pid}-${Date.now()}`, '示例老板')
    ownerToken = owner.data.token
    // 老板判据单源＝成员表 active owner 行（见 services/lib/owner-guard）⇒ 必须自播席位行
    TEAM_1 = (await seedOwnerTeam(`fm店-${process.pid}-${Date.now()}`, owner.data.user_id)).teamId
    const staff = await login(`fm-staff-${process.pid}-${Date.now()}`, '路人')
    staffToken = staff.data.token
  })

  // 本 spec 的用例经 API 建挂载/表单且不清，跑完把 form_mounts 灌回 clone 原始基线，
  // 免得残留挂载与停用种子行影响下游 spec（如 PunchService 按 slot 解析）。
  group.teardown(async () => {
    // 本档**经 API 建过表单**（form_schema.save → form_schemas + form_schema_versions，
    //   created_by/created_at 里挂的是本店席位行）。只还原 form_mounts 会把那两张表的行留下，
    //   随后 `dropOwnerTeam` 删成员行即撞 `form_schema_versions_created_by_foreign`
    //   （RESTRICT）——红在 teardown 里，掩盖真实用例结论。故三张表一并还原（默认全集）。
    await (await import('./shared_baseline.js')).restoreFormBaseline()
    await dropOwnerTeam(TEAM_1)
  })

  test('下拉引用校验：slot 白名单 / 仅 published 可挂 / version 越界与快照缺失', async () => {
    const { id, version } = await publishedSchema(ownerToken, '挂载-已发布')
    const cases: Array<[Record<string, unknown>, RegExp]> = [
      [{ slot: 'ghost_slot', schema_id: id, version }, /挂载点非法/],
      [{ slot: SLOT, schema_id: 999999, version: 1 }, /表单不存在/],
    ]
    for (const [data, re] of cases) {
      const r = await call(ownerToken, 'form_mount.save', data)
      assert.strictEqual(r.code, 400, JSON.stringify(r))
      assert.match(r.msg, re, `文案应匹配 ${re}，实际：${r.msg}`)
    }
    // draft 表单不可挂
    const draft = await call(ownerToken, 'form_schema.save', { name: '挂载-草稿', form_rules: [{ field: 'a', title: 'A', type: 'text' }] })
    const rDraft = await call(ownerToken, 'form_mount.save', { slot: SLOT, schema_id: draft.data.id, version: 1 })
    assert.strictEqual(rDraft.code, 400)
    assert.match(rDraft.msg, COPY.form_mount_only_published)
    // version 超过 current_version
    const rVer = await call(ownerToken, 'form_mount.save', { slot: SLOT, schema_id: id, version: version + 5 })
    assert.strictEqual(rVer.code, 400)
    assert.match(rVer.msg, /版本号非法/)
    // version=0 非法
    const rZero = await call(ownerToken, 'form_mount.save', { slot: SLOT, schema_id: id, version: 0 })
    assert.strictEqual(rZero.code, 400)
    assert.match(rZero.msg, /版本号非法/)
  })

  test('同 slot 全局默认唯一：重复新建 → 409；编辑自身除外；挂载点不可变更', async () => {
    const { id, version } = await publishedSchema(ownerToken, '挂载-全局唯一')
    const slot = SLOT
    const first = await call(ownerToken, 'form_mount.save', { slot, schema_id: id, version })
    assert.strictEqual(first.code, 0, JSON.stringify(first))
    // 同 slot 再建全局默认 → 冲突
    const dup = await call(ownerToken, 'form_mount.save', { slot, schema_id: id, version })
    assert.strictEqual(dup.code, 409, JSON.stringify(dup))
    // 编辑自身（换表单）→ 放行
    const { id: id2, version: v2 } = await publishedSchema(ownerToken, '挂载-全局唯一2')
    const edit = await call(ownerToken, 'form_mount.save', { id: first.data.id, slot, schema_id: id2, version: v2 })
    assert.strictEqual(edit.code, 0, JSON.stringify(edit))
    assert.strictEqual(edit.data.schema_id, id2)
    // 复现同一守卫（save() 的 row.slot !== slot 分支）。店级 ref_id 取无挂载的 77，避开 dup 前置拦截。
    const legacy = await FormMounts.create({
      slot: 'handover_content', ref_type: 'store', ref_id: 77, ordinal: 0,
      schema_id: id2, version: v2, enabled: true,
      created_by: 1, updated_by: 1, created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    } as any)
    const changeSlot = await call(ownerToken, 'form_mount.save', {
      id: legacy.id, slot, ref_type: 'store', ref_id: 77, schema_id: id2, version: v2,
    })
    assert.strictEqual(changeSlot.code, ERROR_CODES.badRequest, JSON.stringify(changeSlot))
    assert.match(changeSlot.msg, COPY.mount_slot_immutable)
  })

  test('店级覆盖 + 回退：同 slot 店级与全局共存，list 双可见；删店级回退全局', async () => {
    const g = await publishedSchema(ownerToken, '挂载-回退全局')
    const s = await publishedSchema(ownerToken, '挂载-回退店级')
    const slot = SLOT
    // 先清掉可能残留的本 slot 配置（其他用例可能已建全局）
    const before = await call(ownerToken, 'form_mount.list', {})
    for (const row of (before.data || []).filter((r: any) => r.slot === slot)) {
      await call(ownerToken, 'form_mount.delete', { id: row.id })
    }
    const gRes = await call(ownerToken, 'form_mount.save', { slot, schema_id: g.id, version: g.version })
    assert.strictEqual(gRes.code, 0, JSON.stringify(gRes))
    const sRes = await call(ownerToken, 'form_mount.save', { slot, ref_type: 'store', ref_id: TEAM_1, schema_id: s.id, version: s.version })
    assert.strictEqual(sRes.code, 0, JSON.stringify(sRes))
    // 店级 list：全局 + 本店覆盖各一条
    const list = await call(ownerToken, 'form_mount.list', { team_id: TEAM_1 })
    assert.strictEqual(list.code, 0)
    const rows = (list.data || []).filter((r: any) => r.slot === slot)
    assert.strictEqual(rows.length, 2, '应同时可见全局默认与店级覆盖')
    // 白名单投影：表单名以平铺单键 schema_name 出网（list 侧 preload('formSchema') 拍平）
    assert.ok(rows.every((r: any) => typeof r.schema_name === 'string' && r.schema_name), 'list 每行应带非空 schema_name')
    // 关系键彻底剔掉：formSchema / form_schema 恒不出网
    assert.ok(rows.every((r: any) => !('formSchema' in r) && !('form_schema' in r)), 'list 行内不得出现 formSchema/form_schema 键')
    // 删店级 → 回退只剩全局
    const del = await call(ownerToken, 'form_mount.delete', { id: sRes.data.id })
    assert.strictEqual(del.code, 0)
    const after = await call(ownerToken, 'form_mount.list', { team_id: TEAM_1 })
    const afterRows = (after.data || []).filter((r: any) => r.slot === slot)
    assert.strictEqual(afterRows.length, 1)
    assert.strictEqual(afterRows[0].schema_id, g.id)
  })

  test('enabled=false 视同未挂载：list 可见但 enabled 位为 false（解析侧按未挂载处理）', async () => {
    const { id, version } = await publishedSchema(ownerToken, '挂载-停用')
    const slot = SLOT
    // 清理残留
    const before = await call(ownerToken, 'form_mount.list', {})
    for (const row of (before.data || []).filter((r: any) => r.slot === slot)) {
      await call(ownerToken, 'form_mount.delete', { id: row.id })
    }
    const created = await call(ownerToken, 'form_mount.save', { slot, schema_id: id, version, enabled: false })
    assert.strictEqual(created.code, 0, JSON.stringify(created))
    assert.strictEqual(created.data.enabled, false)
    // resolveMount 语义直调 service（HTTP 无端点；解析正确性属服务端行为）
    const { resolveMount } = await import('../app/services/FormMountService.js')
    const m = await resolveMount(slot, TEAM_1)
    assert.strictEqual(m, null, 'enabled=false 应解析为未挂载')
    // 改回 enabled=true → 可解析
    const on = await call(ownerToken, 'form_mount.save', { id: created.data.id, slot, schema_id: id, version, enabled: true })
    assert.strictEqual(on.code, 0)
    const m2 = await resolveMount(slot, TEAM_1)
    assert.ok(m2 && m2.schema_id === id, 'enabled=true 应解析命中')
  })

  test('解析顺序：本店覆盖 → 全局默认（service 直调）', async () => {
    const g = await publishedSchema(ownerToken, '解析-全局')
    const s = await publishedSchema(ownerToken, '解析-店级')
    const slot = SLOT
    const before = await call(ownerToken, 'form_mount.list', {})
    for (const row of (before.data || []).filter((r: any) => r.slot === slot)) {
      await call(ownerToken, 'form_mount.delete', { id: row.id })
    }
    const savedGlobal = await call(ownerToken, 'form_mount.save', { slot, schema_id: g.id, version: g.version })
    assert.strictEqual(savedGlobal.code, 0, JSON.stringify(savedGlobal))
    const { resolveMount } = await import('../app/services/FormMountService.js')
    // 无店级覆盖 → 回退全局
    const fallback = await resolveMount(slot, TEAM_1)
    assert.ok(fallback && fallback.ref_type === 'global' && fallback.ref_id === null && fallback.schema_id === g.id)
    // 建店级覆盖（另一家店）→ 该店命中覆盖，本档店仍走全局
    // `form_mounts.ref_id` 是**多态引用列**（ref_type 决定指向哪张表），无外键 ⇒ 这里不必真建店；
    // 但绝不能用写死的小整数：本档店 id 由自建店动态分配（基线库只有 team 1 时它会拿到 2），
    // 旧写法 `ref_id: 2` 会与本档店撞号，把「另一家店的覆盖」写成「自己的覆盖」。
    const OTHER_TEAM = TEAM_1 + 99991
    const savedTeam = await call(ownerToken, 'form_mount.save', { slot, ref_type: 'store', ref_id: OTHER_TEAM, schema_id: s.id, version: s.version })
    assert.strictEqual(savedTeam.code, 0, JSON.stringify(savedTeam))
    const hit = await resolveMount(slot, OTHER_TEAM)
    assert.ok(hit && hit.ref_type === 'store' && hit.ref_id === OTHER_TEAM && hit.schema_id === s.id, `team ${OTHER_TEAM} 应命中店级覆盖`)
    const still = await resolveMount(slot, TEAM_1)
    assert.ok(still && still.ref_type === 'global', `team ${TEAM_1} 应仍回退全局默认，实际 ${JSON.stringify(still && { ref_type: still.ref_type, ref_id: still.ref_id, slot: still.slot })}`)
  })

  test('权限：非 owner 调 form_mount.save / list → 403', async () => {
    const r1 = await call(staffToken, 'form_mount.save', { slot: SLOT, schema_id: 1, version: 1 })
    assert.strictEqual(r1.code, 403, JSON.stringify(r1))
    const r2 = await call(staffToken, 'form_mount.list', {})
    assert.strictEqual(r2.code, 403, JSON.stringify(r2))
  })
})
