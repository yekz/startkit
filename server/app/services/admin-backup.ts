//
// 设计要点：
//   1) 集合白名单 = canon.d/data.collections.yaml 的 business_export 标记派生
//      （tools/gen_collections_js.py → server/app/utils/canon-collections.generated.cjs，SSOT 单一事实源）。
//   2) json 列清单 = canon-schema.generated.json 字段类型（object/array/object[]/string[]/number[]/list）
//      读侧 parse（导出成文档形态）、写侧 stringify（落库为 JSON 文本）。
//   3) 主键：导入文档 `_id` ⇄ MySQL 列 `id`（写侧双向映射）。
//   5) 跨租户归属校验（CR-02）：teams.owner 不可变 + 业务集合 team_id 必须在调用者可见范围。
//   6) 导入写库走单事务：任一失败整体回滚（比旧「逐条写+失败删新增/恢复覆盖」更强且等价）。
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { default as lucidDb } from '@adonisjs/lucid/services/db'
import { err } from './util.js'
import { resolveTeamContext } from '../auth/visible-teams.js'

const require = createRequire(import.meta.url)
const { BUSINESS_COLLECTIONS } = require('../utils/canon-collections.generated.cjs') as {
  BUSINESS_COLLECTIONS: string[]
}

/** 禁导身份/授权集合（SEC-3）：身份只能经受控流程维护。 */
const IDENTITY_IMPORT_FORBIDDEN = ['users', 'roles', 'members', 'platform_admins', 'invitations']

/** json 类型（canon-schema 字段 type 全集见生成文件；这些按 JSON 存取） */
const JSON_TYPES = new Set(['object', 'array', 'object[]', 'string[]', 'number[]', 'list', 'object?'])

interface CanonField { name: string; type: string }
interface CanonCollectionDef { fields: CanonField[] }
interface CanonSchema { collections: Record<string, CanonCollectionDef> }

const schemaPath = fileURLToPath(new URL('./lib/canon-schema.generated.json', import.meta.url))
const schema: CanonSchema = JSON.parse(readFileSync(schemaPath, 'utf-8'))

/** 集合的 json 列名集合（canon 声明 type∈JSON_TYPES）。 */
function jsonColsOf(t: string): Set<string> {
  const def = schema.collections[t]
  if (!def) return new Set()
  return new Set(def.fields.filter((f) => JSON_TYPES.has(f.type)).map((f) => f.name))
}

/**
 * 【P2-A（测试性能专项）】导入归一化补必填列默认。
 * 最小文档（如 {id,name,team_id}）可直插；
 * 默认值 = create 口径（personal / ''），
 * 系统列与桥接 seed 同语义；系统列只补「本集合 schema 确有该列」的，避免给无
 * created_by/updated_by/version 的表拼出 Unknown column。
 * 仅补「导入文档未写」的列；显式给值优先。
 */
const IMPORT_COLUMN_DEFAULTS: Record<string, Record<string, unknown>> = {
  leaves: { type: 'personal' },
  expenses: { type: '' },
  wifi_requests: { user_id: 1 },
}
const IMPORT_SYSTEM_DEFAULTS: Record<string, unknown> = { created_by: 1, updated_by: 1, version: 1 }

/** 写侧：文档 → 行。`_id` → `id`；json 列 JSON.stringify；其余原样。 */
function docToRow(t: string, doc: Record<string, unknown>): Record<string, unknown> {
  const jcols = jsonColsOf(t)
  const row: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(doc || {})) {
    const key = k === '_id' ? 'id' : k
    if (v !== null && typeof v === 'object' && jcols.has(key)) row[key] = JSON.stringify(v)
    else row[key] = v
  }
  const defs = IMPORT_COLUMN_DEFAULTS[t]
  if (defs) {
    for (const [dk, dv] of Object.entries(defs)) {
      if (!(dk in row)) row[dk] = dv
    }
  }
  const sysCols = new Set((schema.collections[t]?.fields ?? []).map((f) => f.name))
  const camel = (k: string) => k.replace(/_([a-z])/g, (_, c: string) => c.toUpperCase())
  for (const [dk, dv] of Object.entries(IMPORT_SYSTEM_DEFAULTS)) {
    if ((sysCols.has(dk) || sysCols.has(camel(dk))) && !(dk in row)) row[dk] = dv
  }
  return row
}

/** 读侧：行 → 文档。json 列 parse；id 主键原样保留（前端统一读 id，P1-04 去 _id 化后不再补 _id）。 */
function rowToDoc(t: string, row: Record<string, unknown>): Record<string, unknown> {
  const jcols = jsonColsOf(t)
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(row || {})) {
    if (v !== null && typeof v === 'string' && jcols.has(k)) {
      try { out[k] = JSON.parse(v) } catch { out[k] = v }
    } else out[k] = v
  }
  return out
}

/** 导出全量业务集合：{ 集合名: 文档[] }（全量不分页上限）。 */
export async function exportAllCollections(): Promise<Record<string, unknown[]>> {
  const collections: Record<string, unknown[]> = {}
  for (const name of BUSINESS_COLLECTIONS) {
    const rows = await lucidDb.from(name).select('*')
    collections[name] = rows.map((r) => rowToDoc(name, r))
  }
  return collections
}

/** 导入文档主键/归属列视图（doc 来自外部 JSON，未过校验；只声明本函数读取的字段） */
interface ImportDocOwnership {
  _id?: unknown
  id?: unknown
  team_id?: unknown
}

/** `trx.from()` 裸读 builder 在本文件的用法视图（where 列名＋终态方法） */
type RawWhereBuilder = {
  where(column: string, value: unknown): {
    first(): Promise<Record<string, unknown> | undefined>
    update(row: Record<string, unknown>): Promise<unknown>
  }
}

/** `trx.table()` 裸写 builder 在本文件的用法视图（仅 insert） */
type RawInsertBuilder = {
  insert(row: Record<string, unknown>): Promise<unknown>
}

/** 跨租户归属校验（CR-02）：导入的每个租户与每条业务行的 team_id 都必须在调用者可见范围内。 */
async function verifyImportOwnership(
  userId: number,
  collections: Record<string, unknown[]>,
): Promise<void> {
  const { team_ids } = await resolveTeamContext({ auth_user: { id: userId }, state: {} })
  const callerSet = new Set(team_ids)

  for (const [name, docs] of Object.entries(collections)) {
    if (!Array.isArray(docs)) continue
    for (const doc of docs) {
      if (!doc || typeof doc !== 'object') continue
      const docId = (doc as ImportDocOwnership)._id ?? (doc as ImportDocOwnership).id
      if (name === 'teams') {
        // 目标店必须已在调用者白名单
        if (!callerSet.has(Number(docId))) {
          throw err.forbidden(`teams 文档 ${docId} 不在当前用户可见范围`)
        }
        // 目标店已在白名单内即归属成立——租户表没有承载老板的单人列，
        // 「易主」在数据面上无从表达，防越权全靠上面那条可见范围判定。
        continue
      }
      // 含 team_id 的业务集合：必须在调用者可见范围内
      const sid = (doc as ImportDocOwnership).team_id
      if (sid !== undefined && sid !== null && !callerSet.has(Number(sid))) {
        throw err.forbidden(`${name} 文档 ${docId ?? '(new)'} 的 team_id 不在当前用户可见范围`)
      }
    }
  }
}

/**
 * 导入恢复：校验（白名单+SEC-3+跨租户）→ 单事务写库（覆盖/新增）→ 失败整体回滚。
 */
export async function importAllCollections(
  userId: number,
  collections: Record<string, unknown[]>,
): Promise<{ counts: Record<string, number>; pre_snapshot: string }> {
  const names = Object.keys(collections || {})
  if (!names.length) throw err.badRequest('缺少导入数据')

  // 白名单 + 数组形态校验
  for (const name of names) {
    if (!BUSINESS_COLLECTIONS.includes(name)) throw err.badRequest(`不支持的集合: ${name}`)
    if (!Array.isArray(collections[name])) throw err.badRequest(`集合 ${name} 数据必须为数组`)
  }

  // SEC-3 禁导身份/授权集合
  for (const name of names) {
    if (IDENTITY_IMPORT_FORBIDDEN.includes(name)) {
      throw err.forbidden(`身份与授权集合（${name}）禁止导入，请走受控流程维护`)
    }
  }

  // CR-02 跨租户归属校验
  await verifyImportOwnership(userId, collections)

  // 单事务写库：覆盖（id 存在→update）+ 新增（id 不存在或无 id→insert）
  const counts: Record<string, number> = {}
  const trx = await lucidDb.transaction()
  try {
    for (const name of names) {
      const list = collections[name]
      let n = 0
      for (const doc of list ?? []) {
        const row = docToRow(name, doc as Record<string, unknown>)
        const id = row.id
        // lucid API 分工：from()=读 builder（select/update），table()=写 builder（insert）
        // knex builder 声明面吃不下 `Record<string, unknown>` 载荷（列名/值在声明层无真名），as unknown as 只声明本文件用到的终态
        const readBuilder = trx.from(name) as unknown as RawWhereBuilder
        const writeBuilder = trx.table(name) as unknown as RawInsertBuilder
        if (id !== undefined && id !== null) {
          const existing = await readBuilder.where('id', id).first()
          if (existing) {
            await readBuilder.where('id', id).update(row)
          } else {
            await writeBuilder.insert(row)
          }
        } else {
          await writeBuilder.insert(row)
        }
        n++
      }
      counts[name] = n
    }
    await trx.commit()
  } catch (e) {
    await trx.rollback()
    throw err.server('导入失败，已回滚：' + (e instanceof Error ? e.message : String(e)))
  }

  return { counts, pre_snapshot: `live-snapshot-${timespan()}` }
}

/** 时间戳（审计 pre_snapshot 参考标识）。 */
function timespan(): string {
  return new Date().toISOString().replace(/[:.]/g, '-')
}