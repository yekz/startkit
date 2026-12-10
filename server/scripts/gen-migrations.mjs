#!/usr/bin/env node
/**
 * gen-migrations.mjs
 * 从 canon-schema.generated.json 生成 Lucid migration 文件。
 *
 * 设计约束（已D6/D8）：
 *   - 表名 = collection 名（去掉 test_/prod_ 前缀，独立 DB_FILE 隔离环境）
 *   - 主键统一 `_id TEXT PRIMARY KEY`（文档主键规约）
 *   - 迁移文件名用 naturalSort（001_create_xxx_table.ts, ...）
 *   - 字段类型映射：
 *       string  → table.string()
 *       number  → table.float()
 *       boolean → table.boolean()
 *       object/array → table.json()（better-sqlite3 底层 TEXT + JSON 序列化）
 *       date    → table.date()
 *
 * 用法：cd server && node scripts/gen-migrations.mjs
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')
const SCHEMA_JSON = join(ROOT, 'app/services/lib/canon-schema.generated.json')
const MIGRATIONS_DIR = join(ROOT, 'database/migrations')

// ── 字段类型映射 ────────────────────────────────────────────
function normalizeType(rawType) {
  // canon schema 里有些类型带后缀：string? / string[] / object[]
  // 规范化为基础类型 + 可选标记
  let isArray = false
  let isOptional = false
  let t = rawType
  if (t.endsWith('[]')) { isArray = true; t = t.slice(0, -2) }
  if (t.endsWith('?'))  { isOptional = true; t = t.slice(0, -1) }
  return { base: t, isArray, isOptional }
}

function fieldToColumn(field) {
  const { type, required } = field
  const { base, isArray } = normalizeType(type)
  const nullable = !required // schema.required=true → NOT NULL

  // canon schema 里有些字段名是嵌套路径（settings.audit_rules）——点号在 SQLite 里非法
  // 替换为下划线
  const name = field.name.replace(/\./g, '_')

  // _id 主键单独处理（在 createTable 里统一声明）
  if (name === '_id') return null

  // array 或 object 类型 → 一律 json 列
  if (isArray || base === 'object' || base === 'array') {
    return `table.json('${name}')${nullable ? '.nullable()' : ''}`
  }

  let call
  switch (base) {
    case 'string':
      call = `table.string('${name}')`
      break
    case 'number':
      call = `table.float('${name}')`
      break
    case 'boolean':
      call = `table.boolean('${name}')`
      break
    case 'date':
      call = `table.date('${name}')`
      break
    default:
      console.warn(`  ⚠️  未知类型 "${type}" (field: ${name})，降级为 string`)
      call = `table.string('${name}')`
  }

  if (nullable) call += '.nullable()'
  return call
}

// ── 生成单个 migration 文件内容 ────────────────────────────
function genMigration(collectionName, rawFields, seq) {
  // canon schema 可能有重复列（比如 created_at 出现两次）——去重保首个
  const seen = new Set()
  const fields = rawFields.filter((f) => {
    if (seen.has(f.name)) {
      console.warn(`  ⚠️  collection "${collectionName}": 跳过重复字段 "${f.name}"`)
      return false
    }
    seen.add(f.name)
    return true
  })

  const columnLines = fields
    .map(fieldToColumn)
    .filter(Boolean)
    .map((l) => `    ${l}`)

  // 主键声明：无论 schema 里是否显式列了 _id，都确保在最前面
  const pkLine = `    table.string('_id', 24).primary()`
  columnLines.unshift(pkLine)

  const up = `  async up() {
    this.schema.createTable('${collectionName}', (table) => {
${columnLines.join('\n')}
    })
  }`

  const down = `  async down() {
    this.schema.dropTable('${collectionName}')
  }`

  const className = toPascalCase(collectionName) + 'Table'

  return `// ${String(seq).padStart(3, '0')}_create_${collectionName}_table.ts
// 由 scripts/gen-migrations.mjs 自动生成 — 勿手动编辑
import { BaseSchema } from '@adonisjs/lucid/schema'

export default class ${className} extends BaseSchema {
${up}

${down}
}
`
}

function toPascalCase(str) {
  return str
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('')
}

// ── 主流程 ────────────────────────────────────────────────
function main() {
  if (!existsSync(SCHEMA_JSON)) {
    console.error(`❌ schema JSON 不存在: ${SCHEMA_JSON}`)
    console.error('   请先在仓库根目录跑 `python tools/canon_orchestrator.py --all`')
    process.exit(1)
  }

  if (!existsSync(MIGRATIONS_DIR)) mkdirSync(MIGRATIONS_DIR, { recursive: true })

  const raw = readFileSync(SCHEMA_JSON, 'utf-8')
  const schema = JSON.parse(raw)
  const collections = schema.collections

  const names = Object.keys(collections).sort()

  console.log(`📦 从 canon-schema.generated.json 加载 ${names.length} 个 collection`)

  let written = 0
  for (let i = 0; i < names.length; i++) {
    const name = names[i]
    const seq = i + 1
    const fields = collections[name].fields || []
    const content = genMigration(name, fields, seq)

    const filename = `${String(seq).padStart(3, '0')}_create_${name}_table.ts`
    const outPath = join(MIGRATIONS_DIR, filename)
    writeFileSync(outPath, content, 'utf-8')
    written++
    console.log(`  ✅ ${filename}  (${fields.length} fields)`)
  }

  console.log(`\n🎉 生成完毕：${written} 个 migration 文件 → ${MIGRATIONS_DIR}`)
  console.log(`\n👉 下一步：cd server && npx tsx ace.ts migration:run`)
}

main()
