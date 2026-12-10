// 从线上备份 JSON 导入 SQLite
// 用法：ENV=prod|test node server/scripts/import-from-backup.mjs
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

const ENV = process.env.ENV || 'test'
const PREFIX = `${ENV}_`
const ROOT = resolve(import.meta.dirname, '../..')
const backupFile = process.argv[2] || resolve(ROOT, 'outputs/backup-live-20260826-1935.json')

if (!backupFile) { console.error('usage: node import-from-backup.mjs [backup.json]'); process.exit(1) }
console.log(`[import] backup=${backupFile}`)
console.log(`[import] target ENV=${ENV}, table prefix=${PREFIX}`)

const backup = JSON.parse(readFileSync(backupFile, 'utf8'))
const db = new DatabaseSync(resolve(import.meta.dirname, '../tmp/dev.sqlite'))

// 每个 collection → SQLite table 全量 replace
function importCollection(collName, rows) {
  const table = `${PREFIX}${collName}`
  
  // 确保表存在（如果迁移没建这个集合）
  try {
    db.exec(`CREATE TABLE IF NOT EXISTS "${table}" ("_id" TEXT PRIMARY KEY)`)
  } catch (e) {
    console.error(`  CREATE TABLE ${table} failed: ${e.message}`)
    return 0
  }
  
  // 清空旧数据
  db.exec(`DELETE FROM "${table}"`)
  
  if (!rows || rows.length === 0) return 0
  
  // 先确保所有列都存在
  const existing = new Set(db.prepare(`PRAGMA table_info("${table}")`).all().map(c => c.name))
  const columns = new Set()
  for (const row of rows) for (const k of Object.keys(row)) columns.add(k)
  for (const col of columns) {
    if (!existing.has(col)) {
      db.exec(`ALTER TABLE "${table}" ADD COLUMN "${col}" TEXT`)
      existing.add(col)
    }
  }
  
  // 批量插入（每 500 条一批，手动事务）
  let done = 0
  const BATCH = 500
  for (let i = 0; i < rows.length; i += BATCH) {
    const batch = rows.slice(i, i + BATCH)
    const cols = [...columns]
    const placeholders = cols.map(() => '?').join(',')
    const stmt = db.prepare(`INSERT INTO "${table}" (${cols.map(c => `"${c}"`).join(',')}) VALUES (${placeholders})`)
    db.exec('BEGIN TRANSACTION')
    for (const row of batch) {
      const values = cols.map(c => {
        const v = row[c]
        if (v === undefined || v === null) return null
        if (typeof v === 'object') return JSON.stringify(v)
        return String(v)
      })
      stmt.run(...values)
    }
    db.exec('COMMIT')
    done += batch.length
  }
  return done
}

let total = 0
for (const [collName, rows] of Object.entries(backup)) {
  const n = importCollection(collName, rows)
  if (n > 0) console.log(`  ${collName} → ${PREFIX}${collName}: ${n} rows`)
  total += n
}

console.log(`\n[import] ✅ 完成：${total} rows across ${Object.keys(backup).length} collections → ${ENV} SQLite`)
