#!/usr/bin/env node
// server/scripts/migrate-approvals.mjs —— A3 审批历史数据迁移
//
// 背景：统一审批引擎落地后，审批任务从旧 4 表（leave_approvals / expense_approvals /
//   本脚本把旧表历史数据一次性灌入 approval_tasks（node_id 魔法数字 9101/9102/9103 → node_seq + node_key 归一化）。
//
// 安全：默认 --dry-run 只预览统计；--confirm 才真写。幂等可重复跑（按 business_type+business_id+node_seq
//   存在性检查，已迁移的节点跳过）。
// 用法：cd server && node scripts/migrate-approvals.mjs [--confirm]
//   依赖 server/.env 的 DB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_DATABASE（dotenv 自动加载）。
import 'dotenv/config'
import mysql from 'mysql2/promise'

const DRY = !process.argv.includes('--confirm')

const conn = await mysql.createConnection({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 3306),
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_DATABASE,
  multipleStatements: true,
})

/** 旧表 node_id → approval_tasks 的 { seq, key }（归一化魔法数字 9101/9102/9103） */
function normNode(businessType, nodeId, nodeName) {
  const id = Number(nodeId)
  if (businessType === 'leave') {
    if (id === 999) return { seq: 999, key: 'withdraw' } // 撤销确认任务
    if (id === 9101) return { seq: 1, key: 'manager' }
    if (id === 9102) return { seq: 2, key: 'supervisor' }
    return { seq: id, key: 'manager' }
  }
  if (businessType === 'expense') return { seq: 1, key: 'finance_owner' } // 旧 expense 固定 node_id=1
  if (businessType === 'swap') {
    const map = { 9101: { seq: 1, key: 'manager' }, 9102: { seq: 2, key: 'counterparty' }, 9103: { seq: 3, key: 'supervisor' } }
    return map[id] || { seq: id, key: 'supervisor' }
  }
  if (businessType === 'stock') {
    const key = String(nodeName || '').includes('区域主管') ? 'supervisor' : 'manager'
    const seq = id >= 9100 && id <= 9199 ? id - 9100 : id
    return { seq, key }
  }
  return { seq: id, key: 'other' }
}

/** 迁移配置：旧表 → 业务类型 + business_id 列 + 查询 SQL */
const SOURCES = [
  {
    businessType: 'leave',
    table: 'leave_approvals',
    bizCol: 'leave_id',
    sql: 'SELECT * FROM leave_approvals',
  },
  {
    businessType: 'expense',
    table: 'expense_approvals',
    bizCol: 'expense_id',
    sql: 'SELECT * FROM expense_approvals',
  },
  {
    businessType: 'swap',
    table: 'shift_swap_approvals',
    bizCol: 'swap_id',
    sql: 'SELECT * FROM shift_swap_approvals',
  },
  {
    businessType: 'stock',
    table: 'change_request_approvals',
    bizCol: 'request_id',
    sql: 'SELECT * FROM change_request_approvals',
  },
]

async function main() {
  // 已存在的节点集合（幂等检查）
  const [existingRows] = await conn.query('SELECT business_type, business_id, node_seq FROM approval_tasks')
  const existing = new Set(existingRows.map((r) => `${r.business_type}:${r.business_id}:${r.node_seq}`))

  const summary = []
  for (const src of SOURCES) {
    const [rows] = await conn.query(src.sql)
    let migrated = 0
    let skipped = 0
    for (const row of rows) {
      const { seq, key } = normNode(src.businessType, row.node_id, row.node_name)
      const bizId = row[src.bizCol]
      if (bizId == null) { skipped++; continue }
      const dedupKey = `${src.businessType}:${bizId}:${seq}`
      if (existing.has(dedupKey)) { skipped++; continue }

      const insert = {
        team_id: row.team_id,
        business_type: src.businessType,
        business_id: bizId,
        node_seq: seq,
        node_key: key,
        node_name: row.node_name || '',
        approver_id: row.approver_id,
        status: row.status || 'pending',
        comment: row.comment,
        review_at: row.review_at,
        transferred_to: row.transferred_to,
        kind: row.kind,
        created_at: row.created_at,
        updated_at: row.updated_at,
      }
      if (!DRY) {
        await conn.query(
          `INSERT INTO approval_tasks
             (team_id, business_type, business_id, node_seq, node_key, node_name,
              approver_id, status, comment, review_at, transferred_to, kind, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [insert.team_id, insert.business_type, insert.business_id, insert.node_seq, insert.node_key,
           insert.node_name, insert.approver_id, insert.status, insert.comment, insert.review_at,
           insert.transferred_to, insert.kind, insert.created_at, insert.updated_at],
        )
      }
      migrated++
    }
    summary.push({ type: src.businessType, total: rows.length, migrated, skipped })
    console.log(`[${src.businessType}] ${src.table}: 共 ${rows.length} 条 → 迁移 ${migrated} / 跳过 ${skipped}`)
  }

  console.log(`\n${DRY ? '[dry-run] 未写库，以上为预览' : '[confirm] 已写入'} 汇总：`)
  for (const s of summary) console.log(`  ${s.type}: +${s.migrated}`)
  await conn.end()
}

main().catch((e) => {
  console.error('[migrate-approvals] 失败:', e.message)
  process.exit(1)
})
