// server/tests/tenant_config_layers.spec.ts — 配置三层覆盖（平台级 / 租户级 / 租户覆盖平台）
//
// 老板 2026-11-09 裁定：33 个配置项分为平台级（单一值）与租户级（可覆盖）。
// 本组钉四件事：
// ① canon 的 scope 经生成物透传到 ConfigService，租户级集合就是老板确认的 7 项；
// ② 租户写入只落 tenant_configs，平台值不受影响；configGetFor 优先返回租户值；
// ③ 删除租户覆盖即恢复继承平台值（configDelete 传 teamId）；
// ④ 平台级键拒绝租户层写入——否则租户页一保存就改掉所有租户的值。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './factory_helper.js'

const tenantOnlyName = 'tenant-only-name'
const platformProjectName = '示例项目'
const PLATFORM_ONLY_MSG = /平台级/

const Teams = (await import('../app/models/Teams.js')).default
const TenantConfigs = (await import('../app/models/TenantConfigs.js')).default
const { CONFIG_KEYS } = await import('../app/services/lib/canon-config.generated.js')
const {
  configGet, configGetFor, configSet, configDelete, configListWithValues, clearConfigCache,
} = await import('../app/services/ConfigService.js')

const nowISO = () => new Date().toISOString()

/** 老板确认的租户可覆盖集合（canon scope=tenant 的键）。 */
const TENANT_SCOPED_KEYS = [
  'approval.remind_throttle_ms',
  'task.escalate_enabled',
  'task.max_reject',
  'task.max_verify_history',
  'task.deadline_hours',
  'system.default_theme',
  'system.list_activity_count',
]

test.group('配置三层覆盖', (group) => {
  let teamId = 0

  group.setup(async () => {
    const team = await Teams.create({
      name: `配置分层测试店-${Date.now()}`,
      address: '测试路1号',
      status: 'active',
      sort_order: 0,
      created_by: 1,
      version: 1,
      created_at: nowISO(),
      updated_at: nowISO(),
    })
    teamId = Number(team.id)
    clearConfigCache()
  })

  group.teardown(async () => {
    await TenantConfigs.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
    clearConfigCache()
  })

  test('canon scope 透传：租户级恰好 7 项，其余为平台级', () => {
    const tenantKeys = CONFIG_KEYS.filter((k) => k.scope === 'tenant').map((k) => k.key).sort()
    assert.deepEqual(tenantKeys, [...TENANT_SCOPED_KEYS].sort(), 'canon scope=tenant 集合漂移（老板 2026-11-09 口径）')
    const platformKey = CONFIG_KEYS.find((k) => k.key === 'system.project_name')
    assert.ok(platformKey, 'system.project_name 必须注册')
    assert.notEqual(platformKey.scope, 'tenant', '项目名是平台级：所有租户共用同一个品牌位')
  })

  test('租户写入只落 tenant_configs，平台值不变，读侧优先租户值', async () => {
    const platformBefore = await configGet('task.max_reject')
    await configSet('task.max_reject', '7', null, teamId)

    const row = await TenantConfigs.query().where('team_id', teamId).where('config_key', 'task.max_reject').first()
    assert.ok(row, '租户覆盖行必须落 tenant_configs')
    assert.equal(await configGetFor('task.max_reject', teamId), 7, '租户层读侧应命中覆盖值')
    assert.equal(await configGet('task.max_reject'), platformBefore, '平台值不得被租户写入污染')
  })

  test('列表带层级与覆盖状态：已覆盖 → tenant / tenant_overridden=true', async () => {
    await configSet('system.list_activity_count', '5', null, teamId)
    const list = await configListWithValues(teamId)
    const hit = list.find((c) => c.key === 'system.list_activity_count')
    assert.ok(hit, '列表必须包含该键')
    assert.equal(hit.scope, 'tenant')
    assert.equal(hit.source, 'tenant')
    assert.equal(hit.current, 5)
    assert.equal(hit.tenant_overridden, true)
    assert.equal(hit.platform_value, 3, '平台值仍为 canon 默认 3')

    const inherited = list.find((c) => c.key === 'task.escalate_enabled')
    assert.ok(inherited)
    assert.equal(inherited.scope, 'tenant')
    assert.equal(inherited.tenant_overridden, false)
    assert.notEqual(inherited.source, 'tenant', '未覆盖的租户级键应显示继承来源')
  })

  test('删除租户覆盖 → 恢复继承平台值', async () => {
    await configSet('task.max_reject', '9', null, teamId)
    assert.equal(await configGetFor('task.max_reject', teamId), 9)

    await configDelete('task.max_reject', 0, teamId)
    assert.equal(await configGetFor('task.max_reject', teamId), 3, '删覆盖后应回落到平台默认 3')
    const row = await TenantConfigs.query().where('team_id', teamId).where('config_key', 'task.max_reject').first()
    assert.equal(row, null, '覆盖行必须删除')
  })

  test('平台级键拒绝租户层写入', async () => {
    await assert.rejects(
      () => configSet('system.project_name', tenantOnlyName, null, teamId),
      PLATFORM_ONLY_MSG,
    )
    assert.equal(await configGet('system.project_name'), platformProjectName)
  })

  // 2026-11-09 接入读取：task.deadline_hours 原先零消费方，现作为「新建模板未显式
  // 指定 deadline_hours」时的默认值来源（模板列仍逐条覆盖，运行期逾期判定读模板列）。
  test('task.deadline_hours 接入读取：租户覆盖后取租户值，删除后回落默认 4', async () => {
    const { taskDeadlineHours } = await import('../app/services/ConfigService.js')
    assert.equal(await taskDeadlineHours(teamId), 4, '未覆盖时应继承 canon 默认 4')
    await configSet('task.deadline_hours', '6', null, teamId)
    assert.equal(await taskDeadlineHours(teamId), 6, '租户覆盖必须生效')
    await configSet('task.deadline_hours', '0', null, teamId)
    assert.equal(await taskDeadlineHours(teamId), 0, '0 是合法值（到期即逾期）')
    await configDelete('task.deadline_hours', 0, teamId)
    assert.equal(await taskDeadlineHours(teamId), 4, '删覆盖后应回落默认 4')
  })
})
