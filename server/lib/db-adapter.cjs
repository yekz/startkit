// 零改动就能落到 SQLite 上。
// 设计原则：返回格式保持 {data: [...]}, {_id: 'xxx'}, {total: n}（调用方按此形状读取）

'use strict'

const { DatabaseSync } = require('node:sqlite')
const { resolve, dirname } = require('node:path')
const { mkdirSync, existsSync } = require('node:fs')

// ============ 初始化数据库 ============
// 定位 server/tmp/dev.sqlite（相对本文件：lib/ → ../tmp = server/tmp）
const DB_DIR = resolve(__dirname, '../tmp')
if (!existsSync(DB_DIR)) mkdirSync(DB_DIR, { recursive: true })

const dbPath = process.env.DB_PATH || resolve(DB_DIR, 'dev.sqlite')
let _db = null

function getDb() {
  if (!_db) {
    _db = new DatabaseSync(dbPath)
    _db.exec('PRAGMA journal_mode=WAL;')
    _db.exec('PRAGMA foreign_keys=ON;')
    console.log(`[sqlite] connected to ${dbPath}`)
  }
  return _db
}

// 缓存：表名 → 已知列名集合（避免每次都 PRAGMA）
const _tableColsCache = new Map()

function ensureColumns(tableName, dataObj) {
  if (!dataObj || typeof dataObj !== 'object') return
  const db = getDb()
  
  // 读当前列
  let existing = _tableColsCache.get(tableName)
  if (!existing) {
    existing = new Set(db.prepare(`PRAGMA table_info("${tableName}")`).all().map(c => c.name))
    _tableColsCache.set(tableName, existing)
  }
  
  // 检查需要新增的列
  const toAdd = []
  for (const key of Object.keys(dataObj)) {
    if (!existing.has(key)) {
      toAdd.push(key)
      existing.add(key)
    }
  }
  
  if (toAdd.length > 0) {
    for (const col of toAdd) {
      try {
        db.exec(`ALTER TABLE "${tableName}" ADD COLUMN "${col}" TEXT`)
        console.log(`[adapter] auto-add column ${tableName}.${col}`)
      } catch (e) {
        // SQLite 不支持某些 ALTER（如重命名列），但我们只 ADD，应该不会挂
      }
    }
  }
}

const command = {
  in(arr) { return { $in: arr } },
  nin(arr) { return { $nin: arr } },
  gt(v) { return { $gt: v } },
  gte(v) { return { $gte: v } },
  lt(v) { return { $lt: v } },
  lte(v) { return { $lte: v } },
  eq(v) { return { $eq: v } },
  neq(v) { return { $neq: v } },
  and(...args) { return { $and: args.flat() } },
  or(...args) { return { $or: args.flat() } },
  exists(v) { return { $exists: v } },
}

function buildWhereSql(whereObj, params, depth = 0) {
  if (!whereObj || typeof whereObj !== 'object' || Object.keys(whereObj).length === 0) {
    return { sql: '', params: [] }
  }

  const parts = []

  for (const [key, value] of Object.entries(whereObj)) {
    if (key === '$and' && Array.isArray(value)) {
      const subParts = []
      const subParams = []
      for (const sub of value) {
        const r = buildWhereSql(sub, subParams, depth + 1)
        if (r.sql) { subParts.push(r.sql); subParams.push(...r.params) }
      }
      if (subParts.length) {
        parts.push('(' + subParts.join(' AND ') + ')')
        params.push(...subParams)
      }
      continue
    }
    if (key === '$or' && Array.isArray(value)) {
      const subParts = []
      const subParams = []
      for (const sub of value) {
        const r = buildWhereSql(sub, subParams, depth + 1)
        if (r.sql) { subParts.push(r.sql); subParams.push(...r.params) }
      }
      if (subParts.length) {
        parts.push('(' + subParts.join(' OR ') + ')')
        params.push(...subParams)
      }
      continue
    }

    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const ops = Object.keys(value)
      if (ops.length === 1 && ops[0].startsWith('$')) {
        const op = ops[0]
        const val = value[op]
        const col = `"${key}"`
        switch (op) {
          case '$in':
            if (Array.isArray(val) && val.length) {
              parts.push(`${col} IN (${val.map(() => '?').join(',')})`)
              params.push(...val)
            }
            break
          case '$nin':
            if (Array.isArray(val) && val.length) {
              parts.push(`${col} NOT IN (${val.map(() => '?').join(',')})`)
              params.push(...val)
            }
            break
          case '$gt': parts.push(`${col} > ?`); params.push(val); break
          case '$gte': parts.push(`${col} >= ?`); params.push(val); break
          case '$lt': parts.push(`${col} < ?`); params.push(val); break
          case '$lte': parts.push(`${col} <= ?`); params.push(val); break
          case '$eq': parts.push(`${col} = ?`); params.push(val); break
          case '$neq': parts.push(`${col} != ?`); params.push(val); break
          case '$exists':
            if (val) parts.push(`${col} IS NOT NULL`)
            else parts.push(`${col} IS NULL`)
            break
          default:
            parts.push(`${col} = ?`)
            params.push(JSON.stringify(value))
        }
        continue
      }
    }

    parts.push(`"${key}" = ?`)
    params.push(value)
  }

  return { sql: parts.join(' AND '), params }
}

// ============ 集合对象（链式 API） ============
class CollectionRef {
  constructor(tableName) {
    this._table = tableName
    this._wheres = []
    this._limit = null
    this._skip = 0
    this._sort = null
  }

  where(filter) {
    if (filter && typeof filter === 'object' && Object.keys(filter).length) {
      this._wheres.push({ filter })
    }
    return this
  }

  limit(n) { this._limit = n; return this }
  skip(n) { this._skip = n; return this }

  orderBy(field, direction = 'ASC') {
    if (!this._sort) this._sort = []
    this._sort.push({ field, direction: String(direction).toUpperCase() === 'DESC' ? 'DESC' : 'ASC' })
    return this
  }

  async get() {
    const db = getDb()
    let sql = `SELECT * FROM "${this._table}"`
    const allParams = []
    const whereParts = []

    for (const { filter } of this._wheres) {
      const r = buildWhereSql(filter, allParams)
      if (r.sql) whereParts.push(r.sql)
    }
    if (whereParts.length) sql += ' WHERE ' + whereParts.join(' AND ')
    if (this._sort && this._sort.length) {
      sql += ' ORDER BY ' + this._sort.map(s => `"${s.field}" ${s.direction}`).join(', ')
    }
    if (this._skip > 0 || this._limit !== null) {
      sql += ` LIMIT ${this._limit ?? -1} OFFSET ${this._skip}`
    }

    const stmt = db.prepare(sql)
    const rows = allParams.length ? stmt.all(...allParams) : stmt.all()
    return { data: rows }
  }

  async count() {
    const db = getDb()
    let sql = `SELECT COUNT(*) as c FROM "${this._table}"`
    const allParams = []
    const whereParts = []

    for (const { filter } of this._wheres) {
      const r = buildWhereSql(filter, allParams)
      if (r.sql) whereParts.push(r.sql)
    }
    if (whereParts.length) sql += ' WHERE ' + whereParts.join(' AND ')

    const stmt = db.prepare(sql)
    const row = allParams.length ? stmt.get(...allParams) : stmt.get()
    return { total: row?.c ?? 0 }
  }

  async add(payload) {
    const db = getDb()
    const data = payload?.data || payload
    if (!data || typeof data !== 'object') throw new Error('add(): data must be object')

    ensureColumns(this._table, data)

    const cols = Object.keys(data)
    const placeholders = cols.map(() => '?')
    const values = cols.map(c => {
      const v = data[c]
      if (v === undefined) return null
      if (v === null) return null
      if (typeof v === 'object') return JSON.stringify(v)
      return v
    })

    const sql = `INSERT INTO "${this._table}" (${cols.map(c => `"${c}"`).join(',')}) VALUES (${placeholders.join(',')})`
    const stmt = db.prepare(sql)
    const result = stmt.run(...values)

    const id = data._id || String(result.lastInsertRowid)
    return { _id: id }
  }

  doc(id) { return new DocumentRef(this._table, id) }
  aggregate() { return new AggregateRef(this._table) }

  async createCollection() { return null }

  // aggregate() 的 .match() 链式里需要用 command，这里 expose
  get command() { return command }
}

// ============ 单个文档操作 ============
class DocumentRef {
  constructor(tableName, id) {
    this._table = tableName
    this._id = id
  }

  async get() {
    const db = getDb()
    const stmt = db.prepare(`SELECT * FROM "${this._table}" WHERE _id = ?`)
    const row = stmt.get(this._id)
    return { data: row || null }
  }

  async update(payload) {
    const db = getDb()
    const data = payload?.data || payload
    if (!data || typeof data !== 'object') throw new Error('update(): data must be object')

    ensureColumns(this._table, data)

    const cols = Object.keys(data)
    const placeholders = cols.map(c => `"${c}" = ?`)
    const values = cols.map(c => {
      const v = data[c]
      if (v === undefined) return null
      if (v === null) return null
      if (typeof v === 'object') return JSON.stringify(v)
      return v
    })
    values.push(this._id)

    const sql = `UPDATE "${this._table}" SET ${placeholders.join(', ')} WHERE _id = ?`
    const stmt = db.prepare(sql)
    const result = stmt.run(...values)
    return { updated: result.changes }
  }

  async set(payload) {
    const db = getDb()
    const data = payload?.data || payload || {}
    data._id = this._id

    ensureColumns(this._table, data)

    const cols = Object.keys(data)
    const placeholders = cols.map(c => `"${c}" = ?`)
    const values = cols.map(c => {
      const v = data[c]
      if (v === undefined) return null
      if (v === null) return null
      if (typeof v === 'object') return JSON.stringify(v)
      return v
    })

    const sql = `UPDATE "${this._table}" SET ${placeholders.join(', ')} WHERE _id = ?`
    const stmt = db.prepare(sql)
    const result = stmt.run(...values)

    if (result.changes === 0) {
      const colNames = cols.map(c => `"${c}"`).join(',')
      const ph = cols.map(() => '?').join(',')
      const ins = db.prepare(`INSERT INTO "${this._table}" (${colNames}) VALUES (${ph})`)
      ins.run(...values)
    }
    return { updated: 1 }
  }

  async remove() {
    const db = getDb()
    const stmt = db.prepare(`DELETE FROM "${this._table}" WHERE _id = ?`)
    const result = stmt.run(this._id)
    return { deleted: result.changes }
  }
}

// ============ aggregate 简化版 ============
class AggregateRef {
  constructor(tableName) {
    this._table = tableName
    this._match = null
    this._sort = null
    this._group = null
    this._limit = null
  }
  match(filter) { this._match = filter; return this }
  sort(s) { this._sort = s; return this }
  group(s) { this._group = s; return this }
  limit(n) { this._limit = n; return this }

  async end() {
    if (this._match && !this._group) {
      const col = new CollectionRef(this._table)
      if (this._sort) {
        const f = Object.keys(this._sort)[0]
        const d = Object.values(this._sort)[0] === -1 ? 'DESC' : 'ASC'
        col.orderBy(f, d)
      }
      if (this._limit) col.limit(this._limit)
      const res = await col.where(this._match).get()
      return { list: res.data }
    }
    return { list: [] }
  }
}

// ============ 顶层 database 对象 ============
class Database {
  constructor() {
    this.command = command
    this._colCache = {}
    this._env = process.env.ENV || 'test'
  }
  collection(name) {
    // 如果已带 ENV 前缀（如 test_users / prod_users）直接用
    // 如果裸名（如 users）自动加前缀
    const tableName = name.startsWith(this._env + '_') ? name : `${this._env}_${name}`
    if (!this._colCache[tableName]) this._colCache[tableName] = new CollectionRef(tableName)
    return this._colCache[tableName]
  }
  createCollection(name) { return Promise.resolve() }
}

module.exports = { Database, createDatabase: () => { getDb(); return new Database() }, getCommand: () => command }
module.exports.Database = Database
module.exports.command = command
