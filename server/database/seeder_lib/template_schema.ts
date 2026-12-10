// database/seeder_lib/template_schema.ts
// 测试加速：模板库克隆（CREATE TABLE LIKE）替代 migration:fresh + seed（23.7s → 1.6s，14.8x 加速）
//
// 原理：MySQL 8.0 Windows 版不支持 CREATE SCHEMA dst LIKE src，但逐表 CREATE TABLE dst LIKE src
// 是元数据级复制（含索引/自增ID/引擎/字符集），速度极快。再配合 INSERT INTO dst SELECT * FROM src
// 拷贝 KEEP_TABLES 的基准数据。
//
// Hash 校验：三项 SHA256 确保模板库与 SSOT 同步
//   STRUCT_HASH = hash(canon.d/data.collections.yaml + 100_init_mysql_schema.ts 的 CREATE TABLE 段)
//   SEED_HASH   = hash(BaselineSeeder.ts 的 TEAMS/ROLES/USERS 常量数组)
//   KEEP_HASH   = hash(baseline_tables.ts)
// 模板库不匹配 → 自动 rebuild（从 dev 库重 clone + 重新灌基准数据）
//
// 消费方：
//   - server/tests/bootstrap.ts（Japa 测试启动时 cloneFromTemplate）
//   - server/tests/bridge/adonis-bridge.mts（resetDb 时 clone 业务表）
//
// 相关：baseline_tables.ts（KEEP_TABLES 权威来源）

import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { FRAMEWORK_TABLES, KEEP_TABLES } from './baseline_tables.js'

export const TEMPLATE_SCHEMA = 'app_template'
const SOURCE_SCHEMA = 'app_dev'

export interface CloneOptions {
  /** 如果目标库已存在是否先 DROP（默认 true） */
  dropIfExists?: boolean
  /** 只克隆表结构不拷贝数据（默认 false，会拷贝 KEEP_TABLES 数据） */
  structureOnly?: boolean
  /**
   * 是否把非 KEEP_TABLES 的表 AUTO_INCREMENT 重置为 1（默认 true）。
   * 源库**已有业务数据**时置 false：自增计数器已由插入的行推进，重置没有意义，
   * 而播种缓存库（seed_cache）克隆正属于这一类。
   */
  resetAutoIncrement?: boolean
  /** 额外跳过的表名（内置 `template_meta`／`seed_meta`） */
  skipTables?: string[]
}

// ── 连接工具 ─────────────────────────────────────────────────────────────────

let _mysqlModule: any = null
async function getMysql() {
  if (!_mysqlModule) _mysqlModule = (await import('mysql2/promise')).default
  return _mysqlModule
}

/** 建立到 MySQL 的原始连接（不绑定 database，模板库克隆需要跨库操作） */
export async function openConn() {
  const mysql = await getMysql()
  return mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    multipleStatements: true,
  })
}

/**
 * 跨步并行跑逐表作业（②：137 表串行改分批）。
 *
 * 每表三条语句（CREATE TABLE LIKE / INSERT…SELECT / ALTER AUTO_INCREMENT）都是独立往返，
 * 串行即在单连接上把 137× 网络+引擎开销排队。DDL 与 INSERT…SELECT 在不同连接上可并行，
 * 故按跨步（stride）切片分到 N 条连接：第 i 条连接处理 items[i], items[i+N], …
 *
 * N = CLONE_CONNS（默认 4，钳在 1..8；置 1 即完全回到串行旧行为，留作对照与排障口）。
 * 约束：
 *   - `FOREIGN_KEY_CHECKS` 是**会话级**变量，新连接不继承基连接的设置，故每条都要单独置 0；
 *   - 跨步而非连续切片：单表耗时不均（有数据的基准表慢、空表快），跨步让慢表散布各片，避免一片独大；
 *   - 每表 try/catch 与告警口径不变（单表失败仍只点名不中断）；
 *   - 额外连接在 finally 里关闭，异常路径不泄漏。
 */
const CLONE_CONNS = Math.max(1, Math.min(8, Number(process.env.CLONE_CONNS ?? 4) || 1))

async function runStrided<T>(
  items: T[],
  baseConn: any,
  worker: (conn: any, item: T) => Promise<void>,
): Promise<void> {
  const n = Math.min(CLONE_CONNS, items.length)
  if (n <= 1) {
    for (const item of items) await worker(baseConn, item)
    return
  }
  const extra: any[] = []
  try {
    for (let i = 1; i < n; i++) {
      const c = await openConn()
      await c.execute('SET FOREIGN_KEY_CHECKS=0')
      extra.push(c)
    }
    const conns = [baseConn, ...extra]
    await Promise.all(
      conns.map(async (c, idx) => {
        // i 由循环条件保证小于 items.length；缺项显式跳过而非断言
        for (let i = idx; i < items.length; i += conns.length) {
          const item = items[i]
          if (item === undefined) continue
          await worker(c, item)
        }
      }),
    )
  } finally {
    for (const c of extra) await c.end().catch(() => {})
  }
}

// ── 外键重建 ────────────────────────────────────────────────────────────────
//
// CREATE TABLE ... LIKE 是元数据级复制（含索引/自增/引擎/字符集），但**不复制外键**
// （实测：FK_CHECKS=0 与 =1 下均不复制）。app 有 147 个外键，克隆链
// app → app_template → test_japa_* 两级都用 LIKE，若不同步外键，测试库将永久失去
// 引用完整性校验——夹具里的假 team_id / owner_id / schema_id 永远暴露不出来（C-3）。
//
// 故两级克隆后都须显式重建外键。要点：
//   - 元数据源 = INFORMATION_SCHEMA（含 DELETE_RULE/UPDATE_RULE，不硬编码规则，
//     跟随迁移演化）；
//   - 按表聚合为批量 ALTER，减少往返（147 FK → ~64 条 ALTER）；
//   - 先 DROP 目标库既有外键再 ADD，保证幂等（重复调用不报 duplicate key name）；
//   - 全程 FK_CHECKS=0：ADD FOREIGN KEY 会校验存量行，而克隆数据的行序不保证
//     满足 teams↔users 这类环状引用，须关校验（app 存量已实测 0 孤儿行）。

interface FkDef {
  table: string
  column: string
  refTable: string
  refColumn: string
  constraintName: string
  deleteRule: string
  updateRule: string
}

async function readForeignKeys(conn: any, schema: string): Promise<FkDef[]> {
  const [rows] = await conn.execute(
    `SELECT k.TABLE_NAME AS t, k.COLUMN_NAME AS c, k.CONSTRAINT_NAME AS cn,
            k.REFERENCED_TABLE_NAME AS rt, k.REFERENCED_COLUMN_NAME AS rc,
            r.DELETE_RULE AS dr, r.UPDATE_RULE AS ur
       FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE k
       JOIN INFORMATION_SCHEMA.REFERENTIAL_CONSTRAINTS r
         ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA
        AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
      WHERE k.TABLE_SCHEMA = ? AND k.REFERENCED_TABLE_NAME IS NOT NULL
      ORDER BY k.TABLE_NAME, k.CONSTRAINT_NAME`,
    [schema],
  )
  return (rows as any[]).map((r) => ({
    table: r.t,
    column: r.c,
    refTable: r.rt,
    refColumn: r.rc,
    constraintName: r.cn,
    deleteRule: r.dr,
    updateRule: r.ur,
  }))
}

/** 把 sourceSchema 的全量外键重建到 targetSchema，返回成功 ADD 的外键数 */
async function syncForeignKeys(conn: any, targetSchema: string, sourceSchema: string): Promise<number> {
  const fks = await readForeignKeys(conn, sourceSchema)
  if (fks.length === 0) return 0

  // 幂等：先清掉目标库已有外键
  const existing = await readForeignKeys(conn, targetSchema)
  if (existing.length > 0) {
    await conn.execute('SET FOREIGN_KEY_CHECKS=0')
    for (const fk of existing) {
      try {
        await conn.execute(
          `ALTER TABLE \`${targetSchema}\`.\`${fk.table}\` DROP FOREIGN KEY \`${fk.constraintName}\``,
        )
      } catch {
        /* 目标库缺该表时忽略 */
      }
    }
    await conn.execute('SET FOREIGN_KEY_CHECKS=1')
  }

  // 按表聚合 → 每表一条批量 ALTER
  const byTable = new Map<string, FkDef[]>()
  for (const fk of fks) {
    const list = byTable.get(fk.table)
    if (list) list.push(fk)
    else byTable.set(fk.table, [fk])
  }

  let added = 0
  await conn.execute('SET FOREIGN_KEY_CHECKS=0')
  try {
    for (const [table, list] of byTable) {
      const clauses = list
        .map(
          (fk) =>
            `ADD CONSTRAINT \`${fk.constraintName}\` FOREIGN KEY (\`${fk.column}\`) ` +
            `REFERENCES \`${fk.refTable}\` (\`${fk.refColumn}\`) ` +
            `ON DELETE ${fk.deleteRule} ON UPDATE ${fk.updateRule}`,
        )
        .join(', ')
      try {
        await conn.execute(`ALTER TABLE \`${targetSchema}\`.\`${table}\` ${clauses}`)
        added += list.length
      } catch (e: any) {
        console.log(`  ⚠️ FK ${table}: ${e.message.slice(0, 80)}`)
      }
    }
  } finally {
    await conn.execute('SET FOREIGN_KEY_CHECKS=1')
  }
  return added
}

// ── Hash 计算 ───────────────────────────────────────────────────────────────

function sha256(data: string): string {
  return createHash('sha256').update(data).digest('hex').slice(0, 16)
}

/**
 * KEEP_TABLES 的数据指纹。
 * 三项 hash 全看文件（迁移文本／canon／seeder 常量）：源库的基准数据被重播、清空或补行时一字不变
 * ⇒ 模板照旧被判「最新」。实证＝灌完基准种子后模板不重建，29 枚用例红、看着像修链没生效，
 * 只能人工 DROP 模板库。取**行数**而非整表校验和：KEEP 面是配置表、行数变化即最有力信号，逐表 COUNT 成本可忽略。
 */
async function computeKeepDataSig(conn: any): Promise<string> {
  const parts: string[] = []
  for (const t of [...KEEP_TABLES].sort()) {
    try {
      const [rows] = await conn.execute(`SELECT COUNT(*) AS n FROM \`${SOURCE_SCHEMA}\`.\`${t}\``)
      parts.push(`${t}:${(rows as any[])[0]?.n ?? 0}`)
    } catch {
      // KEEP 名单里有历史遗留表（如 `knex_migrations`）在现链上不存在 ⇒ 记为 absent 而不是抛错
      parts.push(`${t}:absent`)
    }
  }
  return sha256(parts.join('|'))
}

/** 从文件提取表名和列定义片段（只取 CREATE TABLE 段，跳过 migration 事务包装） */
function extractSchemaSnippet(filePath: string): string {
  try {
    const content = readFileSync(filePath, 'utf-8')
    // Adonis schema 用 knex 风格 `this.schema.createTable(...)`（非 SQL CREATE TABLE），
    // 正则匹配不到 → 曾 fallback 截前 50KB —— 100_init 超 50KB 后**末尾新增表不进 hash**，
    // 模板库永不 rebuild（notifications 表实证）。改全文参与 hash：任何表/列变化
    // 都触发模板 rebuild（幂等 ~1.6s，正确性优先于极微的 hash 计算开销）。
    const match = content.match(/(CREATE TABLE[^}]*?ENGINE[^;]*;)/gs)
    return match ? match.join('\n') : content
  } catch {
    return ''
  }
}

/** 从 BaselineSeeder.ts 提取常量数组文本 */
function extractSeederArrays(filePath: string): string {
  try {
    const content = readFileSync(filePath, 'utf-8')
    // 匹配 const TEAMS/ROLES/USER_REGIONS: [...] 数组
    const match = content.match(/(const\s+\w+\s*:\s*(?:readonly\s+)?\[[\s\S]*?\])/g)
    if (!match) return ''
    return match.join('\n').slice(0, 30000)
  } catch {
    return ''
  }
}

/** 计算三项 hash，组合成一个指纹 */
export function computeHash(): { struct: string; seed: string; keep: string; total: string } {
  // 从本文件位置推 repo root（template_schema.ts 在 server/database/seeder_lib/）
  const __dir = path.dirname(fileURLToPath(import.meta.url))
  const root = path.resolve(__dir, '../../..')
  const structFile = path.join(root, 'canon.d/data.collections.yaml')
  const schemaFile = path.join(root, 'server/database/migrations/100_init_mysql_schema.ts')
  const seederFile = path.join(root, 'server/database/seeders/01_BaselineSeeder.ts')
  const keepFile = path.join(root, 'server/database/seeder_lib/baseline_tables.ts')

  const struct = sha256(extractSchemaSnippet(structFile) + extractSchemaSnippet(schemaFile))
  const seed = sha256(extractSeederArrays(seederFile))
  const keep = sha256(readFileSync(keepFile, 'utf-8'))
  const total = sha256(`struct=${struct}|seed=${seed}|keep=${keep}`)

  return { struct, seed, keep, total }
}

// ── 模板库构建 ─────────────────────────────────────────────────────────────

/** 从 app 克隆全表结构 + KEEP_TABLES 基准数据到 app_template */
export async function buildTemplateSchema(force = false): Promise<void> {
  const conn = await openConn()
  const hash = computeHash()

  try {
    // 检查模板库是否存在且 hash 匹配
    const [exists] = await conn.execute(
      `SELECT COUNT(*) as n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ?`,
      [TEMPLATE_SCHEMA],
    )
    const [metaExists] = await conn.execute(
      `SELECT COUNT(*) as n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'template_meta'`,
      [TEMPLATE_SCHEMA],
    )

    if (!force && exists[0].n > 0 && metaExists[0].n > 0) {
      // 取 `*` 而非点名列：老模板库的 template_meta 没有 data_sig 列，点名 SELECT 会直接抛错；
      // 缺列时读到 undefined ≠ 现算值 ⇒ 自然触发一次 rebuild 补齐。
      const [meta] = await conn.execute(`SELECT * FROM \`${TEMPLATE_SCHEMA}\`.template_meta LIMIT 1`)
      const m = (meta as any[])[0]
      if (m && m.struct_hash === hash.struct && m.seed_hash === hash.seed && m.keep_hash === hash.keep) {
        const dataSig = await computeKeepDataSig(conn)
        if (m.data_sig !== dataSig) {
          console.log(
            `[template_schema] ⚠️ hash 匹配但基准数据指纹漂移 (模板 ${String(m.data_sig || 'none').slice(0, 8)} vs 源 ${dataSig.slice(0, 8)})，强制 rebuild`,
          )
        } else {
        // hash 只覆盖结构与基准数据，不覆盖外键——模板库可能是外键重建引入前建的，
        // 此时 hash 匹配但外键缺失。补一道计数自校验：缺外键则强制 rebuild。
        // 以下为原外键自校验（hash 与数据指纹都过时才走到这里）
        const [srcFk] = await conn.execute(
          `SELECT COUNT(*) as n FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
            WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL`,
          [SOURCE_SCHEMA],
        )
        const [tplFk] = await conn.execute(
          `SELECT COUNT(*) as n FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
            WHERE TABLE_SCHEMA = ? AND REFERENCED_TABLE_NAME IS NOT NULL`,
          [TEMPLATE_SCHEMA],
        )
        if ((tplFk as any)[0].n < (srcFk as any)[0].n) {
          console.log(
            `[template_schema] ⚠️ hash 匹配但外键缺失 (模板 ${(tplFk as any)[0].n} < 源 ${(srcFk as any)[0].n})，强制 rebuild`,
          )
        } else {
          console.log(`[template_schema] ✅ 模板库已是最新 (hash=${hash.total.slice(0, 8)}, FK=${(tplFk as any)[0].n})，跳过 rebuild`)
          return
        }
        }
      } else {
        console.log(`[template_schema] ⚠️ 模板库 hash 不匹配 (struct: ${m?.struct_hash || 'none'} vs ${hash.struct})，rebuild`)
      }
    } else {
      console.log(`[template_schema] 🆕 模板库不存在，新建 (force=${force})`)
    }

    // DROP + CREATE
    await conn.execute(`DROP SCHEMA IF EXISTS \`${TEMPLATE_SCHEMA}\``)
    await conn.execute(`CREATE SCHEMA \`${TEMPLATE_SCHEMA}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`)

    // 从 app 克隆全表结构
    const t0 = Date.now()
    const [tables] = await conn.execute(
      `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA='${SOURCE_SCHEMA}' ORDER BY TABLE_NAME`,
    )
    await conn.execute('SET FOREIGN_KEY_CHECKS=0')
    let built = 0
    await runStrided((tables as any[]).map((r) => r.TABLE_NAME as string), conn, async (c, TABLE_NAME) => {
      try {
        await c.execute(
          `CREATE TABLE \`${TEMPLATE_SCHEMA}\`.\`${TABLE_NAME}\` LIKE \`${SOURCE_SCHEMA}\`.\`${TABLE_NAME}\``,
        )
        built++
      } catch (e: any) {
        console.log(`  ⚠️ CREATE TABLE ${TABLE_NAME}: ${e.message.slice(0, 60)}`)
      }
    })
    await conn.execute('SET FOREIGN_KEY_CHECKS=1')
    console.log(`[template_schema] 📐 结构克隆: ${Date.now() - t0}ms, ${built}/${tables.length} 表`)

    // 拷贝基准数据（KEEP_TABLES 里有真实数据的那些）
    const t1 = Date.now()
    for (const table of KEEP_TABLES) {
      if (FRAMEWORK_TABLES.includes(table)) continue // 框架表不拷贝（是空表或有自动生成逻辑）
      try {
        const [r] = await conn.execute(
          `INSERT INTO \`${TEMPLATE_SCHEMA}\`.\`${table}\` SELECT * FROM \`${SOURCE_SCHEMA}\`.\`${table}\``,
        )
        if ((r as any).affectedRows > 0) {
          console.log(`  ✅ ${table}: ${(r as any).affectedRows} rows`)
        }
      } catch (e: any) {
        console.log(`  ⚠️ ${table}: ${e.message.slice(0, 60)}`)
      }
    }
    console.log(`[template_schema] 📦 数据拷贝: ${Date.now() - t1}ms`)

    // —— 外键重建（必须在数据拷贝之后）——
    // 若提前到数据拷贝前，teams↔users 环状引用会让基准数据 INSERT 被拒
    // （ER_NO_REFERENCED_ROW_2），模板库数据变空 → 克隆出的测试库也空（实测）。
    const t3 = Date.now()
    const fkAdded = await syncForeignKeys(conn, TEMPLATE_SCHEMA, SOURCE_SCHEMA)
    console.log(`[template_schema] 🔗 外键重建: ${fkAdded} 个 (${Date.now() - t3}ms)`)

    // 写入 template_meta（模板库自身的 hash 记录）
    await conn.execute(`CREATE TABLE \`${TEMPLATE_SCHEMA}\`.template_meta (
      id INT PRIMARY KEY AUTO_INCREMENT,
      struct_hash VARCHAR(32), seed_hash VARCHAR(32), keep_hash VARCHAR(32), data_sig VARCHAR(32),
      built_at BIGINT NOT NULL,
      note VARCHAR(256)
    )`)
    await conn.execute(
      `INSERT INTO \`${TEMPLATE_SCHEMA}\`.template_meta (struct_hash, seed_hash, keep_hash, data_sig, built_at, note)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [hash.struct, hash.seed, hash.keep, await computeKeepDataSig(conn), Date.now(), `Auto-built from ${SOURCE_SCHEMA}`],
    )

    console.log(`[template_schema] ✅ 模板库就绪: ${built} 表, hash=${hash.total.slice(0, 8)}, 总耗时=${Date.now() - t0}ms`)
  } finally {
    await conn.end()
  }
}

// ── 模板克隆到测试库 ────────────────────────────────────────────────────────

/** 从 app_template 克隆结构 + 基准数据到目标测试库 */
export async function cloneFromTemplate(
  targetSchema: string,
  opts: CloneOptions = {},
): Promise<{ tables: number; elapsed: number; fkAdded: number }> {
  const { dropIfExists = true, structureOnly = false } = opts
  const conn = await openConn()

  try {
    // 先确保模板库存在
    const [tplExists] = await conn.execute(
      `SELECT COUNT(*) as n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ?`,
      [TEMPLATE_SCHEMA],
    )
    if (!tplExists[0].n) {
      console.log(`[template_schema] 模板库不存在，先 buildTemplateSchema()`)
      await buildTemplateSchema()
    }

    // 查 hash 自动 rebuild（即使调用方没显式 build）
    const [metaExists] = await conn.execute(
      `SELECT COUNT(*) as n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'template_meta'`,
      [TEMPLATE_SCHEMA],
    )
    if (metaExists[0].n > 0) {
      const hash = computeHash()
      const [meta] = await conn.execute(
        `SELECT struct_hash, seed_hash, keep_hash FROM \`${TEMPLATE_SCHEMA}\`.template_meta LIMIT 1`,
      )
      const m = (meta as any[])[0]
      if (m && (m.struct_hash !== hash.struct || m.seed_hash !== hash.seed || m.keep_hash !== hash.keep)) {
        console.log(`[template_schema] hash 已漂移，自动 rebuild`)
        await conn.end()
        await buildTemplateSchema(true)
        const conn2 = await openConn()
        // 递归调用会无限循环，直接用新 conn 继续
        return _cloneInternal(conn2, targetSchema, { dropIfExists, structureOnly })
      }
    }

    return await _cloneInternal(conn, targetSchema, { dropIfExists, structureOnly })
  } catch (e) {
    await conn.end().catch(() => {})
    throw e
  }
}

/**
 * 从**任意**源库克隆结构与数据到目标库（不做模板 hash 对账，也不触发模板重建）。
 *
 * 消费方＝播种完整性守卫（tests/seed_integrity.spec.ts）：播种缓存库 `seed_tpl_*` 的业务表
 * 已有数据，克隆须整表搬（含数据）且不重置 AUTO_INCREMENT（行已推进计数器）。
 */
export async function cloneSchemaFrom(
  sourceSchema: string,
  targetSchema: string,
  opts: CloneOptions = {},
): Promise<{ tables: number; elapsed: number; fkAdded: number }> {
  const conn = await openConn()
  try {
    const [src] = await conn.execute(
      `SELECT COUNT(*) as n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ?`,
      [sourceSchema],
    )
    if (!src[0].n) throw new Error(`源库不存在：${sourceSchema}`)
    return await _cloneInternal(conn, targetSchema, opts, sourceSchema)
  } catch (e) {
    await conn.end().catch(() => {})
    throw e
  }
}

async function _cloneInternal(
  conn: any,
  targetSchema: string,
  opts: CloneOptions,
  sourceSchema: string = TEMPLATE_SCHEMA,
) {
  const { dropIfExists, structureOnly, resetAutoIncrement = true } = opts
  const skip = ['template_meta', 'seed_meta', ...(opts.skipTables ?? [])]
  const t0 = Date.now()

  if (dropIfExists) {
    await conn.execute(`DROP SCHEMA IF EXISTS \`${targetSchema}\``)
  }
  await conn.execute(`CREATE SCHEMA \`${targetSchema}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`)

  // 逐表 CREATE TABLE LIKE + INSERT（基准数据）
  const [tables] = await conn.execute(
    `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = '${sourceSchema}'` +
    ` AND TABLE_NAME NOT IN (${skip.map((t) => `'${t}'`).join(',')}) ORDER BY TABLE_NAME`,
  )

  await conn.execute('SET FOREIGN_KEY_CHECKS=0')
  await runStrided((tables as any[]).map((r) => r.TABLE_NAME as string), conn, async (c, TABLE_NAME) => {
    try {
      await c.execute(
        `CREATE TABLE \`${targetSchema}\`.\`${TABLE_NAME}\` LIKE \`${sourceSchema}\`.\`${TABLE_NAME}\``,
      )
      if (!structureOnly) {
        // 拷贝数据（KEEP_TABLES 有数据，业务表是空的）
        await c.execute(
          `INSERT INTO \`${targetSchema}\`.\`${TABLE_NAME}\` SELECT * FROM \`${sourceSchema}\`.\`${TABLE_NAME}\``,
        )
        // 自增 ID 重置（让后续业务表 INSERT 从 1 开始）
        if (resetAutoIncrement && TABLE_NAME !== 'template_meta') {
          // 只对业务表重置 AUTO_INCREMENT，基准表不重置（保持 BaselineSeeder 的真实 ID）
          if (!KEEP_TABLES.has(TABLE_NAME as any)) {
            await c.execute(`ALTER TABLE \`${targetSchema}\`.\`${TABLE_NAME}\` AUTO_INCREMENT = 1`)
          }
        }
      }
    } catch (e: any) {
      console.log(`  ⚠️ clone ${TABLE_NAME}: ${e.message.slice(0, 60)}`)
    }
  })
  await conn.execute('SET FOREIGN_KEY_CHECKS=1')

  // 外键重建（克隆循环之后：循环内 INSERT 依赖 FK_CHECKS=0 才不受行序约束）
  let fkAdded = 0
  if (!structureOnly) {
    fkAdded = await syncForeignKeys(conn, targetSchema, sourceSchema)
    const pruned = await pruneDanglingTemplateMounts(conn, targetSchema)
    if (pruned) {
      console.log(`[template_schema] 🧹 摘除悬空 task_template 挂载 ${pruned} 行（见函数注释）`)
    }
  }

  const elapsed = Date.now() - t0
  const [cnt] = await conn.execute(
    `SELECT COUNT(*) as n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = '${targetSchema}'`,
  )
  return { tables: cnt[0].n, elapsed, fkAdded }
}

/**
 * 摘除「`ref_type='task_template'` 而目标模板行在本库不存在」的悬空挂载，返回摘除行数。
 *
 * 为什么必须摘：`form_mounts` 在 KEEP_TABLES 内（挂载基线行随模板库整批带数据、连主键 id 一起走），
 * `task_templates` 不在 KEEP（本库克隆后 0 行、AUTO_INCREMENT 重置为 1）。于是种子挂载的 `ref_id`
 * 指向的模板行在克隆库里并不存在，而本轮 spec 自建的模板会从 1 起逐号占用这些 id——挂载按
 * `ref_type + ref_id` 精确匹配（FormSubmissionService.resolveMounts），撞号即把「本无挂载」的模板
 * 解析成带核验表单。实测：`task_complete` 种子挂载 ref_id=14，套件的建模板条数把它撞上后
 * `task.submit` 走 attach 腿报 400「今日对账表上传」必填，红点随前置 spec 条数漂移、单跑必绿。
 *
 * 只摘 task_template 层：`global`／`team`／`approval_flow` 层的引用目标（teams、approval_flows）
 * 同在 KEEP_TABLES 内、id 随克隆保真，不构成悬空。
 *
 * SQL 形态＝单表 `DELETE ... WHERE ref_id NOT IN (SELECT id ...)`：跨库连接未选默认库，
 * 多表 `DELETE m FROM a m LEFT JOIN b t` 会被 MySQL 拒以 `No database selected`（实测）。
 *
 * 表缺失或查询失败（结构不齐的旧模板库、structureOnly 路径）按 0 行处理并留痕——
 * 本函数是夹具卫生，不得反过来打断建库腿。
 */
export async function pruneDanglingTemplateMounts(conn: any, targetSchema: string): Promise<number> {
  try {
    const [res] = await conn.execute(
      `DELETE FROM \`${targetSchema}\`.\`form_mounts\`` +
      ` WHERE ref_type = 'task_template'` +
      ` AND ref_id NOT IN (SELECT id FROM \`${targetSchema}\`.\`task_templates\`)`,
    )
    return Number(res?.affectedRows ?? 0)
  } catch (e: any) {
    console.log(`  ⚠️ prune 悬空挂载跳过: ${String(e?.message ?? e).slice(0, 60)}`)
    return 0
  }
}

// ── 业务表重置（给 bridge truncateAll 用） ───────────────────────────────────

/**
 * 重置目标库的业务表（清数据 + 重置自增 ID），保留 KEEP_TABLES 的基准数据。
 * 比逐表 DELETE + ALTER 快不了多少，但**保证表结构与模板库一致**（如果 migration 加了新列）。
 *
 * @param targetSchema 要重置的库名（通常是当前测试库）
 * @param onlyBusiness 如果 true 只处理非 KEEP_TABLES（默认 true）
 */
export async function resetBusinessTables(
  targetSchema: string,
  onlyBusiness = true,
): Promise<{ truncated: number; elapsed: number }> {
  const conn = await openConn()
  const t0 = Date.now()

  try {
    const [tables] = await conn.execute(
      `SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = '${targetSchema}' ORDER BY TABLE_NAME`,
    )
    const targets = onlyBusiness
      ? (tables as any[]).map(t => t.TABLE_NAME).filter(t => !KEEP_TABLES.has(t) && t !== 'template_meta')
      : (tables as any[]).map(t => t.TABLE_NAME).filter(t => t !== 'template_meta')

    await conn.execute('SET FOREIGN_KEY_CHECKS=0')
    for (const table of targets) {
      try {
        await conn.execute(`DELETE FROM \`${targetSchema}\`.\`${table}\``)
        await conn.execute(`ALTER TABLE \`${targetSchema}\`.\`${table}\` AUTO_INCREMENT = 1`)
      } catch (e: any) {
        // 忽略空表或无自增列的表
      }
    }
    await conn.execute('SET FOREIGN_KEY_CHECKS=1')

    const elapsed = Date.now() - t0
    return { truncated: targets.length, elapsed }
  } finally {
    await conn.end()
  }
}
