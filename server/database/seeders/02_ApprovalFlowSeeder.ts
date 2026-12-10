// server/database/seeders/ApprovalFlowSeeder.ts
// 预置 4 种 Flow Definition（team_id=NULL 全局默认；幂等可重复执行）
import { BaseSeeder } from '@adonisjs/lucid/seeders'
import db from '@adonisjs/lucid/services/db'
import type { FlowDefinition } from '../../app/services/lib/flow-types.js'

//   随域下线，canon `data.capabilities.yaml` 的 domains 清空 ⇒ 本表为空＝零全局默认流程。
//   新 kind 挂入时：① canon capabilities 加 domains.{kind}；② 这里补该型的 FlowDefinition。
export const FLOW_DEFS: Array<{ business_type: string; name: string; def: FlowDefinition }> = []

/** 核心注入逻辑（导出供 database_seeder.ts 复用） */
export async function injectFlows() {
  const now = () => new Date() // 局部定义，避免依赖模块顶层变量（加载时序无关）
  for (const f of FLOW_DEFS) {
    await db.rawQuery('DELETE FROM approval_flows WHERE business_type = ? AND team_id IS NULL', [f.business_type])
    await db.rawQuery(
      `INSERT INTO approval_flows (team_id, business_type, name, version, is_active, definition, created_at, updated_at)
       VALUES (?, ?, ?, 1, 1, ?, ?, ?)`,
      [null, f.business_type, f.name, JSON.stringify(f.def), now(), now()],
    )
    console.log(`  [ApprovalFlowSeeder] ✅ ${f.business_type}: ${f.name}`)
  }
}

export default class extends BaseSeeder {
  override async run() {
    console.log('[ApprovalFlowSeeder] 注入 4 种预置 Flow Definition')
    await injectFlows()
    console.log('[ApprovalFlowSeeder] ✅ 完成')
  }
}
