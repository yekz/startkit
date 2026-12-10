#!/usr/bin/env node
/**
 * gen-models.mjs
 * 从 canon-schema.generated.json 生成 Lucid Model 骨架。
 *
 * Phase 0 只生成极简骨架（主键 + selfAssignPrimaryKey），@column 装饰器等 Phase 1+ 逐域补。
 *
 * 用法：cd server && node scripts/gen-models.mjs
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const ROOT = join(__dirname, '..')
const SCHEMA_JSON = join(ROOT, 'app/services/lib/canon-schema.generated.json')
const MODELS_DIR = join(ROOT, 'app/models')

function toPascalCase(str) {
  return str
    .split('_')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join('')
}

function genModel(className, _collectionName, _hasTimestamps) {
  return `// ${className}.ts
// 由 scripts/gen-models.mjs 自动生成 — Phase 0 骨架
// @column 装饰器与关系定义待 Phase 1+ 逐域补全
import { BaseModel, column } from '@adonisjs/lucid/orm'

export default class ${className} extends BaseModel {
  /**
   * 文档主键规约：_id 是 genId() 预生成的字符串，
   * Lucid selfAssignPrimaryKey = true 跳过自增，直接用传入值。
   */
  public static selfAssignPrimaryKey = true

  @column({ isPrimary: true })
  declare public _id: string

  // ── 字段 ─────────────────────────────────────────
  //  @column()
  //  declare public name: string
  //
  //  @column.dateTime({ autoCreate: true })
  //  declare public createdAt: DateTime
  //
  //  @column.dateTime({ autoCreate: true, autoUpdate: true })
  //  declare public updatedAt: DateTime
  //
}
`
}

function main() {
  if (!existsSync(SCHEMA_JSON)) {
    console.error(`❌ schema JSON 不存在: ${SCHEMA_JSON}`)
    process.exit(1)
  }

  if (!existsSync(MODELS_DIR)) mkdirSync(MODELS_DIR, { recursive: true })

  const raw = readFileSync(SCHEMA_JSON, 'utf-8')
  const schema = JSON.parse(raw)
  const names = Object.keys(schema.collections).sort()

  console.log(`📦 从 canon-schema.generated.json 加载 ${names.length} 个 collection`)

  for (const name of names) {
    const className = toPascalCase(name)
    const content = genModel(className, name)
    const outPath = join(MODELS_DIR, `${className}.ts`)
    writeFileSync(outPath, content, 'utf-8')
    console.log(`  ✅ ${className}.ts`)
  }

  console.log(`\n🎉 生成完毕：${names.length} 个 Model → ${MODELS_DIR}`)
}

main()
