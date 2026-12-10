// tests/approval_tasks_kind_default.spec.ts — 批L·T3 红线：approval_tasks.kind 的 **DDL 默认值**必须与 canon 值域同字面
//
// 缺陷（[ 待办十七行与派工单](../docs/方案/-待办十七行与派工单.md) §六 T3，
//   「按默认批」＝走 make:migration 改 DDL 默认值）：
//   迁移 100 给 `kind` 落的是历史字面 `'审批处理'`（`server/database/migrations/100_init_mysql_schema.ts:1178`），
//   而 canon 口径（`canon.d/data.collections.yaml` 该列 desc）与写入端（`FlowEngine.ts` 建单 `kind: 'approval'`）
//   用的是 `approval`。批F 已把 `rebuildApprovalChain` 的清链谓词改成**排除式**（只跳 `cc`），
//   「退回后旧节点永远挂 pending」的后果当场已消；本档守的是**残口本身**：默认值不改，凡不带 `kind`
//   的落库（运维直插、旧夹具、将来新写入端漏写）就继续产**值域外行**，读侧只能靠
//   `ask-context.ts` 的 `whereNull('kind') OR kind='approval'` 兜着。修法＝迁移把默认值改为 `approval`。
//
// 存量取证（生产只读实查，ECS `app` 库）：`approval_tasks` 共 1 行且 `kind='approval'`，
//   `kind` 非 `approval` 且 `status='pending'` = **0 行** ⇒ 无存量回填需求，本批只改默认值。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import './factory_helper.js'
import db from '@adonisjs/lucid/services/db'

const Teams = (await import('../app/models/Teams.js')).default
const Users = (await import('../app/models/Users.js')).default
const ApprovalTasks = (await import('../app/models/ApprovalTasks.js')).default

const CANON_KIND = 'approval'

test.group('approval_tasks.kind DDL 默认值口径（T3 红线）', (group) => {
  const businessId = 950000 + (Date.now() % 50000)
  let teamId = 0
  let ownerId = 0

  group.setup(async () => {
    const u = await Users.create({ openid: `t3-kind-${Date.now()}`, nickname: 'T3默认值', display_name: 'T3默认值' } as any)
    ownerId = u.id
    const team = await Teams.create({
      name: `T3默认值店-${Date.now()}`, address: 'x', status: 'active', sort_order: 0, created_by: ownerId, version: 1,
    } as any)
    teamId = team.id
  })

  group.teardown(async () => {
    await ApprovalTasks.query().where('business_type', 'leave').where('business_id', businessId).delete()
    const Members = (await import('../app/models/Members.js')).default
    await Members.query().where('team_id', teamId).delete()
    await Teams.query().where('id', teamId).delete()
    await Users.query().where('id', ownerId).delete()
  })

  test('活库 information_schema 里 kind 的 COLUMN_DEFAULT 等于 canon 值 approval', async () => {
    const [rows] = await db.rawQuery(
      `SELECT COLUMN_DEFAULT AS d FROM information_schema.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'approval_tasks' AND COLUMN_NAME = 'kind'`,
    )
    const actual = (rows as Array<{ d: string | null }>)[0]?.d
    assert.equal(
      actual, CANON_KIND,
      `kind 的 DDL 默认值必须是 canon 值域里的 approval（修复前＝历史值「审批处理」⇒ 不带 kind 的落库产值域外行）`,
    )
  })

  test('不带 kind 直插一行，落库值即 approval（默认值真在生效，而非读侧兜 NULL）', async () => {
    const [res] = await db.rawQuery(
      `INSERT INTO approval_tasks (team_id, business_type, business_id, node_seq, node_key, node_name, status)
        VALUES (?, 'leave', ?, 1, 't3-n1', 'T3默认值节点', 'pending')`,
      [teamId, businessId],
    )
    const id = Number((res as { insertId: number }).insertId)
    assert.ok(id > 0, '直插应拿到 insertId')
    const row = await ApprovalTasks.find(id)
    assert.equal(row?.kind, CANON_KIND,
      `省略 kind 的落库必须拿到 approval（修复前＝「审批处理」，是 canon 值域外的第四种值）`)
  })
})
