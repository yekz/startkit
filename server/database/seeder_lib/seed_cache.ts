// database/seeder_lib/seed_cache.ts
// 播种缓存（性能清单①，方案档 `docs/方案/-Japa全量耗时账本与优化清单.md`）：
// 把「独立播种库」从**每轮重跑播种器**（实测 setup 5273 ms）改成**按内容指纹常驻的缓存库**。
//
// 【为什么能缓存】规范播种器 `database/seeders/04_database_seeder.ts` 用确定性 RNG
// （seed 20260902），产出只由四件事决定：播种器源码、模板库结构（computeHash）、模板库里的
// 基准行内容、以及「今天」（造数器按相对当天落日期）。这四项全进指纹 ⇒ 指纹相同＝产物相同，
// 复跑播种器只是把同一批行再写一遍。
//
// 【为什么缓存是安全的】
//   · 缓存库只被**读**（克隆源），写只发生在建库那一刻，且整个「确保缓存＋克隆」窗口套在
//     调用方的 withTemplateLock 里 ⇒ 并发会话不会克隆到半成品；
//   · 每轮仍然得到**自己独占**的 `<套件库>_seed`（从缓存克隆），teardown 照旧 DROP，
//     跨文件数据连坐面与旧路径完全一致（见 seed_integrity.spec.ts 头注「为什么用独立库」）；
//   · 指纹含「今天」，日期一变即重建 ⇒ 不会把昨天的相对日期当成今天用（J5 D7/D10 判据会红）；
//   · 陈旧缓存回收只碰 `seed_tpl_*` 且建库满 36 h 的（同一天建的缓存被人用着的概率＝必然，
//     36 h 地板保证当天在用的那枚不收）；
//   · 建库失败＝抛出，调用方按旧路径兜底（`SEED_CACHE=0` 是同一件事的手工开关，也用于 A/B 取证）。
//
// 【「播种前」锚点从哪来】缓存里已经是**播种后**的状态，不能再从它取 before 值（那是循环论证）。
// 取模板库：旧路径的 before 来自「克隆模板后、播种前」的库，而模板克隆是 `CREATE TABLE LIKE` +
// `INSERT … SELECT *`，逐表整行搬运 ⇒ 两者的 CHECKSUM TABLE / 行数按构造相等。

import { readFileSync, readdirSync } from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { cloneSchemaFrom, computeHash, openConn, TEMPLATE_SCHEMA } from './template_schema.js'

/** 缓存库名前缀（孤儿回收与判据都认这一枚前缀） */
export const SEED_CACHE_PREFIX = 'seed_tpl_'

const __dir = path.dirname(fileURLToPath(import.meta.url))
/** server/ 根（bin/ace.ts 与 node_modules 在此） */
const SERVER_ROOT = path.resolve(__dir, '../..')

const sha = (data: string) => createHash('sha256').update(data).digest('hex')

/**
 * 规范播种器实跑（子进程）。**单源**：播种缓存库与 seed_integrity 守卫的回退路径都走这一条，
 * 两处各写一份命令＝漂移面。
 *
 * 走子进程而不是 in-process `new DatabaseSeeder(db)`：后者会把播种写进 Lucid 池化连接所绑的
 * **套件库**，连坐前序/后序 spec（实测 45 例）。
 */
export function runCanonicalSeeder(targetDb: string, timeoutMs = 240_000): void {
  execFileSync(
    process.execPath,
    ['node_modules/tsx/dist/cli.mjs', 'ace.ts', 'db:seed', '--files=database/seeders/04_database_seeder.ts'],
    {
      cwd: SERVER_ROOT,
      env: { ...process.env, DB_DATABASE: targetDb },
      stdio: 'ignore',
      timeout: timeoutMs,
    },
  )
}

/** 本地日 `YYYY-MM-DD`：造数器的相对日期与 J5/J6 的「今天」同口径，故指纹按天失效 */
function todayYmd(): string {
  const d = new Date()
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * 播种链路源码指纹：`database/seeders/` 与 `database/seeder_lib/` 的全部 .ts
 * （排序后拼接，逐文件全文）。
 *
 * 排除两枚**基座件**（`template_schema.ts`＝建库克隆器、`seed_cache.ts`＝本文件）：它们决定
 * 「怎么建库／怎么缓存」，不决定「播种器产出什么行」。留它们在指纹里，改一次缓存逻辑就作废一次
 * 缓存（自败：开发期每次编辑都触发重建），而产物其实没变。
 */
const DIGEST_EXCLUDED = new Set(['template_schema.ts', 'seed_cache.ts'])
function seederSourceDigest(): string {
  const parts: string[] = []
  for (const relDir of ['database/seeders', 'database/seeder_lib']) {
    const dir = path.join(SERVER_ROOT, relDir)
    let names: string[]
    try {
      names = readdirSync(dir).filter((f) => f.endsWith('.ts') && !DIGEST_EXCLUDED.has(f)).sort()
    } catch {
      names = []
    }
    for (const f of names) {
      try {
        parts.push(`${relDir}/${f}=${readFileSync(path.join(dir, f), 'utf-8')}`)
      } catch {
        parts.push(`${relDir}/${f}=<unreadable>`)
      }
    }
  }
  return sha(parts.join('\n'))
}

export interface SeedCacheAnchors {
  /** 身份/组织基准表（播种器只读）：模板库 CHECKSUM TABLE 值 */
  identityChecksums: Record<string, string>
  /** 运维表（按设计被播种器重灌）：模板库行数 */
  opsCounts: Record<string, number>
}

export interface SeedCacheInfo extends SeedCacheAnchors {
  /** 缓存库名（含播种产物） */
  schema: string
  /** true＝指纹命中，本轮未跑播种器 */
  hit: boolean
  /** 本次 ensure 耗时（命中通常几十毫秒；重建含播种器） */
  elapsed: number
  /** 指纹（诊断用） */
  fp: string
}

async function readAnchors(conn: any, tables: { identity: string[]; ops: string[] }): Promise<SeedCacheAnchors> {
  const marks = tables.identity.map((t) => `\`${TEMPLATE_SCHEMA}\`.\`${t}\``).join(', ')
  const [rows] = await conn.execute(`CHECKSUM TABLE ${marks}`)
  const identityChecksums: Record<string, string> = {}
  for (const r of rows as any[]) {
    identityChecksums[String(r.Table).split('.').pop() as string] = String(r.Checksum ?? '')
  }
  const opsCounts: Record<string, number> = {}
  for (const t of tables.ops) {
    const [c] = await conn.execute(`SELECT COUNT(*) AS n FROM \`${TEMPLATE_SCHEMA}\`.\`${t}\``)
    opsCounts[t] = Number((c as any[])[0]?.n ?? 0)
  }
  return { identityChecksums, opsCounts }
}

/**
 * 确保「已播种的模板缓存库」存在且与当前指纹一致，返回库名与「播种前」锚点。
 *
 * 调用方须自行套 withTemplateLock（并发会话不得同时建同一枚缓存、也不得克隆到半成品）。
 * 播种器实跑失败即抛出，由调用方决定回退路径（本文件不做静默降级）。
 */
export async function ensureSeedCache(tables: { identity: string[]; ops: string[] }): Promise<SeedCacheInfo> {
  const t0 = Date.now()
  const conn = await openConn()
  try {
    const anchors = await readAnchors(conn, tables)
    const day = todayYmd()
    const fp = sha(
      [
        `seeder=${seederSourceDigest()}`,
        `template=${computeHash().total}`,
        `anchors=${JSON.stringify(anchors)}`,
        `day=${day}`,
      ].join('|'),
    ).slice(0, 16)
    const schema = `${SEED_CACHE_PREFIX}${fp}`

    const [metaOk] = await conn.execute(
      `SELECT COUNT(*) AS n FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'seed_meta'`,
      [schema],
    )
    if ((metaOk as any[])[0].n > 0) {
      const [m] = await conn.execute(`SELECT fp, day FROM \`${schema}\`.seed_meta LIMIT 1`)
      const row = (m as any[])[0]
      if (row && String(row.fp) === fp && String(row.day) === day) {
        return { schema, hit: true, elapsed: Date.now() - t0, fp, ...anchors }
      }
    }

    // —— 重建：模板克隆（结构＋基准数据）→ 子进程跑规范播种器 → 落指纹元数据 ——
    // 子进程形态与 seed_integrity.spec.ts 旧路径逐字一致（同 cwd、同 stdio、同 env 注入），
    // 差别只有目标库名＝缓存库。
    await conn.execute(`DROP SCHEMA IF EXISTS \`${schema}\``)
    await cloneSchemaFrom(TEMPLATE_SCHEMA, schema, { dropIfExists: false })
    runCanonicalSeeder(schema)
    await conn.execute(`CREATE TABLE \`${schema}\`.seed_meta (
      id INT PRIMARY KEY AUTO_INCREMENT,
      fp VARCHAR(64) NOT NULL, day VARCHAR(10) NOT NULL, built_at BIGINT NOT NULL
    )`)
    await conn.execute(
      `INSERT INTO \`${schema}\`.seed_meta (fp, day, built_at) VALUES (?, ?, ?)`,
      [fp, day, Date.now()],
    )

    await sweepStaleCaches(conn, schema)
    return { schema, hit: false, elapsed: Date.now() - t0, fp, ...anchors }
  } finally {
    await conn.end().catch(() => {})
  }
}

/**
 * 回收陈旧缓存库：只认 `seed_tpl_*` 前缀，且建库满 36 h 才收。
 *
 * 36 h 地板的理由＝指纹含「今天」⇒ 本轮在用的那枚最多 24 h 龄；并发会话同日共用同一枚，
 * 收它等于拆别人的桥。当前正在用的那枚（`keep`）无条件跳过。
 */
async function sweepStaleCaches(conn: any, keep: string): Promise<void> {
  try {
    const [rows] = await conn.execute(
      // SCHEMATA 没有 CREATE_TIME 列；建库年龄取该库内表的最大 CREATE_TIME（与 bootstrap ③.2 同口径）
      `SELECT TABLE_SCHEMA AS s, TIMESTAMPDIFF(HOUR, MAX(CREATE_TIME), NOW()) AS age
         FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA LIKE ? GROUP BY TABLE_SCHEMA`,
      [`${SEED_CACHE_PREFIX}%`],
    )
    for (const r of rows as any[]) {
      const s = String(r.s)
      if (s === keep) continue
      if (Number(r.age ?? 0) < 36) continue
      await conn.execute(`DROP SCHEMA IF EXISTS \`${s}\``)
      console.log(`[seed_cache] 🧹 回收陈旧播种缓存 ${s}（建库 ${r.age} h）`)
    }
  } catch (e: any) {
    console.warn(`[seed_cache] ⚠️ 陈旧缓存回收未完成（不影响本轮）：${String(e.message).slice(0, 80)}`)
  }
}
