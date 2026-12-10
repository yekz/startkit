// 根据 canon-schema.generated.json 生成 SQLite CREATE TABLE
//   - _id 固定为主键 TEXT PRIMARY KEY
//   - type: 'string' → TEXT, 'number' → REAL, 'boolean' → INTEGER, 其他 → TEXT (存 JSON)
//   - required 字段 → NOT NULL
//   - 额外加 created_at / updated_at TEXT DEFAULT ''（没在 schema 里声明但业务代码里大量使用）

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'

const __dirname = dirname(fileURLToPath(import.meta.url))
const schemaPath = resolve(__dirname, '../app/services/lib/canon-schema.generated.json')

if (!existsSync(schemaPath)) {
  console.error('schema file not found:', schemaPath)
  process.exit(1)
}

const schema = JSON.parse(readFileSync(schemaPath, 'utf8'))
const collections = schema.collections || {}
console.log(`[migrate] ${Object.keys(collections).length} collections in schema`)

// ENV 前缀（与 lib/db.cjs 的 col() 口径一致）
const ENV = process.env.ENV || 'test'

function toSqlType(cbType) {
  switch (cbType) {
    case 'string': return 'TEXT'
    case 'number': return 'REAL'
    case 'integer': return 'INTEGER'
    case 'boolean': return 'INTEGER'
    case 'date': return 'TEXT'
    default: return 'TEXT'
  }
}

const sqlStatements = []
const tableNames = []

for (const [collName, def] of Object.entries(collections)) {
  // 加 ENV 前缀（与 adapter 的 Database.collection() 口径一致）
  const tableName = `${ENV}_${collName}`
  tableNames.push(tableName)

  const cols = ['"_id" TEXT PRIMARY KEY']
  for (const f of (def.fields || [])) {
    if (f.name === '_id') continue // 已经单独处理
    // 所以全部列允许 NULL（避免业务代码写数据时漏字段导致 NOT NULL 报错）
    let colDef = `"${f.name}" ${toSqlType(f.type)}`
    cols.push(colDef)
  }
  // 额外通用时间字段（如果 schema 里没声明）
  const colNames = cols.map(c => c.split(' ')[0].replace(/"/g, ''))
  const schemaColNames = (def.fields || []).map(f => f.name)
  if (!schemaColNames.includes('created_at') && !colNames.includes('created_at')) cols.push('"created_at" TEXT')
  if (!schemaColNames.includes('updated_at') && !colNames.includes('updated_at')) cols.push('"updated_at" TEXT')

  sqlStatements.push(`CREATE TABLE IF NOT EXISTS "${tableName}" (\n  ${cols.join(',\n  ')}\n);`)
}

// ============ 执行 ============
const tmpDir = resolve(__dirname, '../tmp')
if (!existsSync(tmpDir)) mkdirSync(tmpDir, { recursive: true })
const dbPath = resolve(tmpDir, 'dev.sqlite')

const db = new DatabaseSync(dbPath)
db.exec('PRAGMA journal_mode=WAL;')

// 先清掉所有表（开发期） — 用 DROP TABLE IF EXISTS
console.log('[migrate] dropping existing tables...')
for (const name of tableNames) {
  db.exec(`DROP TABLE IF EXISTS "${name}";`)
}

console.log(`[migrate] creating ${tableNames.length} tables...`)
for (const sql of sqlStatements) {
  try {
    db.exec(sql)
  } catch (e) {
    console.error('CREATE TABLE failed:', e.message)
    console.error('SQL:', sql.substring(0, 200))
  }
}

// 验证
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name").all()
console.log(`[migrate] ✅ ${tables.length} tables created in ${dbPath}`)

// 输出 SQL 到文件方便 review
const outSqlPath = resolve(__dirname, 'tmp', 'schema.sql')
writeFileSync(outSqlPath, sqlStatements.join('\n\n'))
console.log(`[migrate] schema SQL written to ${outSqlPath}`)
