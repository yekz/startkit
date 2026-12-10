// server/tests/seed_integrity.spec.ts
// 播种完整性与质量线守卫（I1–I6 / J1–J9）
//
// 断言对象＝**规范播种器** database/seeders/04_database_seeder.ts 在本测试库真实落库后的数据
// （MySQL/Lucid 形态）。它原来是一条离线链路：旧 pytest 以 reseed-live.js `--dump` 的文档快照为
// 对象（不连库）。搬到 server Japa 域后，判据全部按关系库当前形态重锚，见下方「移植口径」。
//
//   **锚不同故不重复**：本文件锚＝生产播种器 `04_database_seeder.ts` 的产物（独立库 `<套件库>_seed`
//   真跑真 DROP）；`seed_live_demo.spec.ts` 锚＝套件库内自造 fixture world 的 plan/apply 不变量
//   （不建库、499ms），且后者另有 5 例＝`server/commands/seed_live_demo_schedule.ts` 的唯一测试面。
//
// 【为什么本文件用「独立库」而不是套件库】
//   Japa 建库走模板克隆（tests/bootstrap.ts:302-314）——克隆只带 KEEP_TABLES 的基准数据，
//   业务表在套件起跑时是空的，播种器**不执行**；只有克隆失败的回退分支才跑
//   01_BaselineSeeder/02_ApprovalFlowSeeder 两个（tests/bootstrap.ts:363-369）。
//   本文件的判据对象就是「规范播种器的产物」，故 group.setup 自己造一份：
//   `<套件库>_seed` 独立 schema（模板克隆 → 子进程跑 04_database_seeder）→ teardown DROP。
//   禁改成「在套件库内播种后重置」： 实测该形态会在组内播种报错后把套件库留在
//   半成品态，且 teardown 的 DROP+重克隆会抹掉前序 spec 留给后序 spec 的跨文件数据
//
// 【移植口径（关系化重锚，逐条对齐原断言语义强度）】
//     approval_tasks（business_type / node_seq / node_key / approver_id）→ I6/J7 判据落在该表；
//     → J9 的全局判据在列世界＝`team_id IS NULL`（原文档世界是 `team_id === ''`）；
//   · 必填清单不再手写：canon 运行时元数据 app/services/lib/canon-schema.generated.json
//     单源派生（`required && default==null && 非主键`），主键存在性另设断言；
//   · 身份基准不再来自 fixture 快照：模板克隆带入的 users / teams / members / roles
//     就是当前真相，owner / removed 一律现查（身份域归一后**席位列一律取 members.id**，
//     人员列不再指 users.id——`team_members` / `user_role_teams` 两张旧表已随模型下线删除）。
//
// 【移植即抓出的存量缺陷（已随本批修根，留此备查判据来源）】
//   · J1 task_templates.origin='manual'＝造数越界：两个模板 seeder 手写 manual
//     而 'manual' 属**另一枚**枚举 task_instance_origin（canon 双枚举：data.collections.yaml:3102 与 :3317）；
//     生产 createTemplate 只写 'template'（app/services/TaskService.ts:372）→ 两处改回 'template'；
//     现 pending 只排未来；D27＝变更单可挑到 open 箱（seed_approval.ts 箱池含 2 个 open）→ 池内排除；
//     顺带补上 J8 的 schedule_status 'swapped' 覆盖缺口。
// 【仍挂账的播种覆盖缺口】见下方 SEED_COVERAGE_KNOWN_GAP（Early/SystemCheck＝R-SCHD-4 设计不造，
//   location_type 'other'＝真缺口）。
//
// 并发前提：本文件建 `<套件库>_seed` 独立 schema，跑测时不得与其他连库会话并行
// （含 JAPA_FILES 分片）；库名带本次运行实例后缀，互不撞名。
//
// 播种库来源（① 播种缓存）：默认从常驻缓存库 `seed_tpl_<指纹>` 克隆一份本轮副本；
// 指纹（播种器源码 + 模板库指纹 + 身份基准行 CHECKSUM + 今天）任一变动即重建缓存。
// 旧行为保留为回退口＝`SEED_CACHE=0`（也是缓存路径失败时的自动降级），两条路径的
// 判据对象同一（都是规范播种器 04_database_seeder.ts 的产物）。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import mysql from 'mysql2/promise'
import { getTestDbConfig, withTemplateLock } from './helpers.js'
import { ensureSeedCache, runCanonicalSeeder, type SeedCacheInfo } from '../database/seeder_lib/seed_cache.js'
import { BUILTIN_ROLE_IDS } from '../app/auth/builtin-role-ids.js'
import { KEEP_TABLES } from '../database/seeder_lib/baseline_tables.js'

/** 播种 + 全表扫描的预算（套件全局 timeout=10s，重测试逐个抬；setup 计入首个用例的预算） */
const HEAVY_TIMEOUT_MS = 240_000

/** 身份/组织基准表：造数器全程只读（database/seeder_lib/baseline.ts:5-7「本 seeder 只读不写」） */
const IDENTITY_TABLES = [
  'users', 'teams', 'members', 'roles',
]

/** 原 I1 KEEP 清单里剩下的六张：规范播种器按设计重灌它们
 *  （database/seeder_lib/seed_system.ts:245-253 等），且它们不在当前 KEEP_TABLES 白名单内，
 *  故 I1 的「零写入」反向校验收敛到上面七表，这六表改断「确被重灌」。 */
const RESEEDED_OPS_TABLES = [
  'global_config', 'admin_sessions', 'admin_login_qrs', 'backup_logs', 'error_log',
]

/** 当事人侧字段（I2/I4）：表 → 列 */
const PARTY_FIELDS: Record<string, string[]> = {
  task_instances: ['assignee_id'],
}

/** 用户引用列（I3）：整型列动态发现，JSON 列表列显式登记 */
const USER_REF_FIELDS = [
  'member_id', 'user_id', 'from_user_id', 'to_user_id', 'assignee_id',
  'created_by', 'approver_id', 'reviewed_by', 'operator_id', 'requested_by',
]
/** 系统身份哨兵：id=0 不是 users 行而是约定的「系统操作人」（app/services/util.ts:20 SYSTEM_ACTOR、
 *  app/models/PointsLedger.ts:64「自动扣分为 SYSTEM_ACTOR(0)」）。I3 只放行这一个非用户值。 */
const SYSTEM_ACTOR_ID = 0
const USER_REF_JSON_COLUMNS: Array<[string, string]> = [
  ['task_instances', 'assignee_ids'],
  ['task_templates', 'assignee_ids'],
]

/** 枚举抽查（J1/J8）：表·列 → canon 枚举名 */
const ENUM_CHECKS: Array<{ table: string; column: string; enumKey: string }> = [
  { table: 'task_instances', column: 'status', enumKey: 'task_instance_status' },
  { table: 'task_templates', column: 'origin', enumKey: 'task_template_origin' },
]

/** 关键枚举必须至少被播种覆盖一次（J8） */
const COVERAGE_REQ: Record<string, string[]> = {
  task_instance_status: ['pending', 'submitted', 'verified', 'rejected', 'escalated'],
  task_template_origin: ['template'],
}

/** 造数不变量族的允许违例数（J5）：族名 → 上限，缺省 0＝零容忍。
 *  存在的意义＝把「哪族退了一步」写成显式账，而不是让整条 J5 因一族回归而全表点名；
 *  移植批抓出的 D7/D27/D29 已修根，故此表当前为空。回归时按族抬档须附裁定理由。 */

/** 播种覆盖已知缺口（J8）：`<枚举名> 未覆盖 <值>` 逐条点名。**双向棘轮**：
 *  缺口变多 → 红（新分支测不到）；缺口被修好却仍挂账 → 也红（逼本表同步收敛）。
 *    遇有 record 即跳过——没有任何生产代码把 status 写成 SystemCheck，原注释「由 cron 产出」有误）。
 *    的一等节点「杂物间」，值域三档 room/container/other 全覆盖，故本表删除该条）。 */
const SEED_COVERAGE_KNOWN_GAP: string[] = [
]

/** canon 标 required 但业务允许 NULL 的列（J2 豁免表，原 REQUIRED_NULLABLE 逐条带过来） */
const REQUIRED_NULLABLE: Record<string, Set<string>> = {
  task_templates: new Set(['team_id']),
  task_instances: new Set([
    'completed_at', 'completed_by', 'escalated_at', 'parent_id', 'deleted_at', 'photo_file_id', 'image_url',
  ]),
}

/** 外键映射（J3）：源表·列 → 目标表，`notNull`＝原断言要求该列必有值 */
const FK_CHECKS: Array<{ table: string; column: string; target: string; notNull: boolean }> = [
]

/** J2 扫描范围排除：I1 域内的运维/配置表（原断言对象是「播种文档」，这些表不在旧脚本输出里） */
const J2_SCOPE_EXCLUDED = new Set<string>(RESEEDED_OPS_TABLES)

const canon = JSON.parse(
  readFileSync(fileURLToPath(new URL('../app/services/lib/canon-schema.generated.json', import.meta.url)), 'utf8'),
) as {
  collections: Record<string, { fields: Array<{ name: string; required?: boolean; default?: unknown }> }>
  enums: Record<string, { values: string[] }>
}

/** 独立播种库（`<套件库>_seed`）：group.setup 建、group.teardown DROP；本文件全部 SQL 走它 */
let seedConn: mysql.Connection | null = null
let SEED_DB = ''

async function q<T = any>(sql: string, bindings: any[] = []): Promise<T[]> {
  if (!seedConn) throw new Error('播种库连接未建立（group.setup 未完成）')
  const [rows] = await seedConn.query(sql, bindings)
  return (rows ?? []) as T[]
}

const num = (v: unknown): number => Number(v ?? 0)

async function countOf(table: string): Promise<number> {
  const rows = await q<{ c: number | string }>(`SELECT COUNT(*) AS c FROM \`${table}\``)
  return num(rows[0]?.c)
}

async function tableExists(table: string): Promise<boolean> {
  const rows = await q<{ n: number | string }>(
    'SELECT COUNT(*) AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
    [table],
  )
  return num(rows[0]?.n) > 0
}

async function columnsOf(table: string): Promise<Set<string>> {
  const rows = await q<{ COLUMN_NAME: string }>(
    'SELECT COLUMN_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
    [table],
  )
  return new Set(rows.map((r) => r.COLUMN_NAME))
}

/** 业务表＝非 KEEP 且套件内确有数据的表（原断言对象「播种文档集合」的库侧等价） */
async function seededBusinessTables(): Promise<string[]> {
  const rows = await q<{ TABLE_NAME: string }>(
    'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME',
  )
  const out: string[] = []
  for (const r of rows) {
    const t = r.TABLE_NAME
    if (KEEP_TABLES.has(t) || t === 'template_meta') continue
    if (!canon.collections[t]) continue
    if ((await countOf(t)) === 0) continue
    out.push(t)
  }
  return out
}

/** 老板席位集合（返回 **members.id**）：身份域归一后「是不是老板」单源＝members 里
 *  role_id=内置 owner 档 ∧ status='active'（teams.owner_id 已随 f35eb2917 删除）。 */
async function ownerIds(): Promise<Set<number>> {
  const rows = await q<{ id: number | string }>(
    "SELECT DISTINCT id FROM members WHERE role_id = ? AND status = 'active'",
    [BUILTIN_ROLE_IDS.role_builtin_owner],
  )
  return new Set(rows.map((r) => Number(r.id)))
}

/** 当日（东八区）YYYY-MM-DD */

function parseJsonArray(raw: unknown): number[] {
  if (raw == null) return []
  if (Array.isArray(raw)) return raw.map(Number).filter((n) => Number.isFinite(n))
  if (typeof raw === 'string') {
    if (!raw.trim()) return []
    try {
      const v = JSON.parse(raw)
      return Array.isArray(v) ? v.map(Number).filter((n) => Number.isFinite(n)) : []
    } catch {
      return []
    }
  }
  return []
}



/** 表级行内容指纹（CHECKSUM TABLE 覆盖增删改；库名限定形如 `db`.`table`，取回裸表名） */
async function checksumsOf(tables: string[]): Promise<Record<string, string>> {
  const marks = tables.map((t) => `\`${t}\``).join(', ')
  const rows = await q<{ Table: string; Checksum: number | string | null }>(`CHECKSUM TABLE ${marks}`)
  const out: Record<string, string> = {}
  for (const r of rows) out[String(r.Table).split('.').pop() as string] = String(r.Checksum ?? '')
  return out
}

const fmtList = (items: any[], limit = 10) => JSON.stringify(items.slice(0, limit), null, 1)

/** 服务器级连接（不带默认库）：建/删播种库用——DROP 自己正连着的库虽可行，但把
 *  清理动作绑到「连接还活着」上更脆，故清理一律走这条独立管理连接。 */
async function openAdminConn(): Promise<mysql.Connection> {
  const { host, port, user, password } = getTestDbConfig()
  return mysql.createConnection({ host, port, user, password, multipleStatements: true })
}

/**
 * 「播种前」锚点：身份表 CHECKSUM 与运维表行数。
 * 旧路径在克隆完的播种库上现测；缓存路径取自模板库（按构造等价，见 seed_cache 头注）。
 */
const anchors = { identity: {} as Record<string, string>, ops: {} as Record<string, number> }

async function captureBeforeFromSeedDb(): Promise<void> {
  anchors.identity = await checksumsOf(IDENTITY_TABLES)
  for (const t of RESEEDED_OPS_TABLES) anchors.ops[t] = await countOf(t)
}

/** 旧路径（`SEED_CACHE=0`／缓存失败回退）：克隆模板 → 现测锚点 → 子进程跑规范播种器 */
async function createSeedDbLegacy(): Promise<void> {
  const suiteDb = process.env.DB_DATABASE
  assert.ok(suiteDb, 'DB_DATABASE 缺失（tests/bootstrap.ts 应在最前面注入）')
  SEED_DB = `${suiteDb}_seed`
  await withTemplateLock(async () => {
    const { cloneFromTemplate } = await import('../database/seeder_lib/template_schema.js')
    return cloneFromTemplate(SEED_DB, { dropIfExists: true })
  })
  await openSeedConn()
  await captureBeforeFromSeedDb()
  runCanonicalSeeder(SEED_DB, HEAVY_TIMEOUT_MS)
}

/**
 * 缓存路径（①）：`seed_tpl_<指纹>` 里已是播种产物，本轮只克隆一份自己的副本。
 * 指纹含「今天」与播种器源码 ⇒ 命中即产物相同，省掉整趟播种器（实测 setup 5273 ms）。
 */
let cacheInfo: SeedCacheInfo | null = null
async function createSeedDbCached(): Promise<void> {
  const suiteDb = process.env.DB_DATABASE
  assert.ok(suiteDb, 'DB_DATABASE 缺失（tests/bootstrap.ts 应在最前面注入）')
  SEED_DB = `${suiteDb}_seed`
  await withTemplateLock(async () => {
    const info = await ensureSeedCache({ identity: IDENTITY_TABLES, ops: RESEEDED_OPS_TABLES })
    cacheInfo = info
    const { cloneSchemaFrom } = await import('../database/seeder_lib/template_schema.js')
    // resetAutoIncrement:false ＝源库业务表已有数据，自增计数器由插入的行推进，不该重置
    return cloneSchemaFrom(info.schema, SEED_DB, { dropIfExists: true, resetAutoIncrement: false })
  })
  await openSeedConn()
  anchors.identity = cacheInfo!.identityChecksums
  anchors.ops = cacheInfo!.opsCounts
}

async function openSeedConn(): Promise<void> {
  // dateStrings：DATETIME/DATE 直接落字符串。mysql2 默认返 JS Date，会把本文件判据的
  // 时间口径（east8ToMs 吃 'YYYY-MM-DD HH:mm:ss' / '...Z' 两种文本形态）在半路打断——
  // 且 Date 经 driver 按本地时区还原后，'+08:00' 与 'Z' 两形态的差异就查不出来了。
  seedConn = await mysql.createConnection({ ...getTestDbConfig(), database: SEED_DB, dateStrings: true })
}

/** 删播种库。幂等：库不存在不报错；SEED_DB 未赋值（克隆前就失败）直接返回。 */
async function dropSeedDb(): Promise<void> {
  if (!SEED_DB) return
  const conn = seedConn
  seedConn = null
  if (conn) await conn.end().catch(() => {})
  const admin = await openAdminConn()
  try {
    await admin.query(`DROP DATABASE IF EXISTS \`${SEED_DB}\``)
  } finally {
    await admin.end().catch(() => {})
  }
}

test.group('播种完整性与质量线（I1–I6 / J1–J9）', (group) => {
  /** 播种前的身份表指纹（CHECKSUM TABLE 反映行级增删改） */
  let identityBefore: Record<string, string> = {}
  /** 播种前六张运维表的行数（用于证明「按设计重灌」） */
  let opsBefore: Record<string, number> = {}

  group.setup(async () => {
    // setup 里任何一步失败都要自己收尾：Japa 的 group.run() 在 setup 报错后直接 return，
    // **不会**执行 group.teardown（@japa/core group 实现），留着半成品库既泄 schema 又骗过判据。
    try {
      // 缓存路径优先，失败即原样回退旧路径（本轮不因为缓存把守卫换成「查不到东西」）。
      if ((process.env.SEED_CACHE ?? '1') !== '0') {
        try {
          await createSeedDbCached()
        } catch (e) {
          console.warn('[seed_integrity] ⚠️ 播种缓存路径失败，回退旧路径重跑播种器：', (e as Error).message)
          await dropSeedDb()
          cacheInfo = null
          await createSeedDbLegacy()
        }
      } else {
        await createSeedDbLegacy()
      }
      console.log(
        `[seed_integrity] 🌱 播种库就绪：${SEED_DB}（${cacheInfo ? (cacheInfo.hit ? '缓存命中' : '缓存重建') : '旧路径实跑'}，` +
        `身份基准 ${Object.keys(anchors.identity).length} 表锚点已取）`,
      )

      for (const t of IDENTITY_TABLES) assert.ok(await tableExists(t), `基准表缺失：${t}`)
      identityBefore = anchors.identity
      opsBefore = anchors.ops
    } catch (e) {
      await dropSeedDb()
      throw e
    }
  })

  group.teardown(async () => {
    // 套件库全程未被本文件写过，故无需任何「还原基线」动作——只收自建连接与自建 schema。
    await dropSeedDb()
  })

  test('I0·防空壳：规范播种器确有产出', async () => {
    const expect: Record<string, number> = {
      task_instances: 1, task_templates: 1,
    }
    const empty: string[] = []
    for (const [t, min] of Object.entries(expect)) {
      assert.ok(await tableExists(t), `表缺失：${t}`)
      if ((await countOf(t)) < min) empty.push(t)
    }
    assert.deepEqual(empty, [], `播种空壳表：${empty.join(', ')}`)
  }).timeout(HEAVY_TIMEOUT_MS)

  test('I1·身份/组织表零写入 + 运维表按设计重灌', async () => {
    const identityAfter = await checksumsOf(IDENTITY_TABLES)
    const changed = IDENTITY_TABLES.filter((t) => identityBefore[t] !== identityAfter[t])
    assert.deepEqual(changed, [], `播种改写了身份/组织表：${changed.join(', ')}`)

    const notReseeded: string[] = []
    for (const t of RESEEDED_OPS_TABLES) {
      if ((await countOf(t)) <= opsBefore[t]!) notReseeded.push(`${t}(${opsBefore[t]}→${await countOf(t)})`)
    }
    assert.deepEqual(notReseeded, [], `运维表未按设计重灌：${notReseeded.join(', ')}`)
  }).timeout(HEAVY_TIMEOUT_MS)

  test('I2·owner 绝不站在当事人侧', async () => {
    const owners = await ownerIds()
    assert.ok(owners.size > 0, '基准无 owner——守卫防空壳')
    const binds = [...owners]
    const ph = binds.map(() => '?').join(',')
    const offenders: string[] = []
    for (const [table, fields] of Object.entries(PARTY_FIELDS)) {
      for (const field of fields) {
        const rows = await q<{ id: number | string; v: number | string }>(
          `SELECT id, \`${field}\` AS v FROM \`${table}\` WHERE \`${field}\` IN (${ph})`,
          binds,
        )
        for (const r of rows) offenders.push(`${table}.${field}#${r.id}=${r.v}`)
      }
    }
    assert.deepEqual(offenders, [], `owner 出现在当事人侧：${fmtList(offenders)}`)
  }).timeout(HEAVY_TIMEOUT_MS)

  test('I3·用户引用列全部可解析', async () => {
    // 解析目标＝**members.id**：身份域归一后所有业务人员列（assignee_id / approver_id /
    // created_by / submitted_by / user_id …）的 FK 全部指向 members(id)，users 只剩「一个人一行」，
    // 不再被业务列引用（migration 100_init_mysql_schema.ts 的 foreign() 逐列可查）。
    // 判据随之从「能解析到用户」改为「能解析到席位」——原语义（不悬空）不变。
    const known = new Set((await q<{ id: number | string }>('SELECT id FROM members')).map((r) => Number(r.id)))
    assert.ok(known.size > 0, '基准无席位——守卫防空壳')

    const ph = USER_REF_FIELDS.map(() => '?').join(',')
    const cols = await q<{ TABLE_NAME: string; COLUMN_NAME: string }>(
      'SELECT TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS' +
      ` WHERE TABLE_SCHEMA = DATABASE() AND COLUMN_NAME IN (${ph})` +
      " AND DATA_TYPE IN ('int','bigint','mediumint','smallint','tinyint') ORDER BY TABLE_NAME, COLUMN_NAME",
      USER_REF_FIELDS,
    )
    const bad: string[] = []
    for (const c of cols) {
      const table = c.TABLE_NAME
      // 只检播种器产出的表：KEEP 白名单里的基准数据由 bootstrap 基线快照负责，不在此判。
      // members / users 自身是基准身份表（members.invited_by 指 members），由 I1 零写入守卫覆盖。
      if (KEEP_TABLES.has(table) || table === 'users' || table === 'members') continue
      const rows = await q<{ id: number | string; v: number | string }>(
        'SELECT r.id AS id, r.`' + c.COLUMN_NAME + '` AS v FROM `' + table + '` r' +
        ' LEFT JOIN members m ON m.id = r.`' + c.COLUMN_NAME + '`' +
        ' WHERE r.`' + c.COLUMN_NAME + '` IS NOT NULL AND r.`' + c.COLUMN_NAME + '` <> ? AND m.id IS NULL LIMIT 20',
        [SYSTEM_ACTOR_ID],
      )
      for (const r of rows) bad.push(`${table}.${c.COLUMN_NAME}#${r.id}=${r.v}`)
    }

    for (const [table, column] of USER_REF_JSON_COLUMNS) {
      const rows = await q<{ id: number | string; j: unknown }>(`SELECT id, \`${column}\` AS j FROM \`${table}\``)
      for (const r of rows) {
        for (const uid of parseJsonArray(r.j)) {
          if (!known.has(uid)) bad.push(`${table}.${column}#${r.id}=${uid}`)
        }
      }
    }
    assert.deepEqual(bad, [], `播种引用不存在用户：${fmtList(bad)}`)
  }).timeout(HEAVY_TIMEOUT_MS)

  test('I4·removed 成员不进入当事人集', async () => {
    const removedRows = await q<{ team_id: number | string; id: number | string }>(
      "SELECT team_id, id FROM members WHERE status = 'removed'",
    )
    assert.ok(removedRows.length > 0, '基准无 removed 成员——守卫防空壳')
    const removed = new Map<number, Set<number>>()
    for (const r of removedRows) {
      const sid = Number(r.team_id)
      const set = removed.get(sid) ?? new Set<number>()
      set.add(Number(r.id))
      removed.set(sid, set)
    }

    const hit: string[] = []
    for (const [table, fields] of Object.entries(PARTY_FIELDS)) {
      const cols = await columnsOf(table)
      if (!cols.has('team_id')) continue
      const partyCols = fields.filter((f) => cols.has(f))
      if (!partyCols.length) continue
      const rows = await q<Record<string, unknown>>(
        `SELECT id, team_id, ${partyCols.map((f) => '`' + f + '`').join(', ')} FROM \`${table}\``,
      )
      for (const r of rows) {
        const banned = removed.get(Number(r.team_id))
        if (!banned?.size) continue
        for (const f of partyCols) {
          const v = r[f]
          if (v != null && banned.has(Number(v))) hit.push(`${table}.${f}#${r.id}=${v}（店 ${r.team_id} 已 removed）`)
        }
      }
    }
    assert.deepEqual(hit, [], `removed 成员出现在当事人集：${fmtList(hit)}`)
  }).timeout(HEAVY_TIMEOUT_MS)


  // 由 J2（必填非空）与 task_instances 列约束承载，新 kind 挂入时在此补该域的语义不变量。
  test('J1·枚举取值落在 canon 值域', async () => {
    const bad: string[] = []
    for (const check of ENUM_CHECKS) {
      const enumDef = canon.enums[check.enumKey]
      assert.ok(enumDef, `canon 缺枚举定义：${check.enumKey}`)
      const values = enumDef.values
      const ph = values.map(() => '?').join(',')
      const rows = await q<{ id: number | string; v: string }>(
        `SELECT id, \`${check.column}\` AS v FROM \`${check.table}\`` +
        ` WHERE \`${check.column}\` IS NOT NULL AND \`${check.column}\` NOT IN (${ph}) LIMIT 20`,
        values,
      )
      for (const r of rows) bad.push(`${check.table}.${check.column}#${r.id}=${r.v}（枚举 ${check.enumKey}）`)
    }
    assert.deepEqual(bad, [], `枚举外取值：${fmtList(bad)}`)
  }).timeout(HEAVY_TIMEOUT_MS)

  test('J2·canon 必填列在播种行上非空 + 主键存在', async () => {
    const problems: string[] = []
    const shapeGaps: string[] = []
    for (const table of await seededBusinessTables()) {
      if (J2_SCOPE_EXCLUDED.has(table)) continue
      const columns = await columnsOf(table)
      const nullable = REQUIRED_NULLABLE[table] ?? new Set<string>()
      const required = canon.collections[table]!.fields
        .filter((f) => f.required === true && f.default === null && f.name !== 'id')
        .map((f) => f.name)
      const present = required.filter((name) => columns.has(name))
      // 必填列在库里不存在＝canon↔迁移的形状缺口，归 tests/bootstrap.ts 的 canon 对账闸门管；
      // 本断言只管播种行内容，故单独告警点名，不混进内容违例。
      const absent = required.filter((name) => !columns.has(name))
      if (absent.length) shapeGaps.push(`${table} 缺列：${absent.join(',')}`)

      const sums = present.map((name) => `, SUM(\`${name}\` IS NULL) AS \`${name}\``).join('')
      const [row] = await q<Record<string, number | string | null>>(
        `SELECT SUM(\`id\` IS NULL) AS __pk${sums} FROM \`${table}\``,
      )
      if (num(row?.__pk) > 0) problems.push(`${table} 存在主键为 NULL 的行`)
      for (const name of present) {
        if (nullable.has(name)) continue
        const nulls = num(row?.[name])
        if (nulls > 0) problems.push(`${table}.${name} NULL ${nulls} 行（canon 标必填）`)
      }
    }
    if (shapeGaps.length) console.warn('[seed_integrity] J2 形状层缺口（由 canon 对账闸门裁定）：', shapeGaps)
    assert.deepEqual(problems, [], `必填违例：${fmtList(problems)}`)
  }).timeout(HEAVY_TIMEOUT_MS)

  test('J3·外键引用不悬空', async () => {
    const bad: string[] = []
    for (const fk of FK_CHECKS) {
      if (fk.notNull) {
        const rows = await q<{ id: number | string }>(
          `SELECT id FROM \`${fk.table}\` WHERE \`${fk.column}\` IS NULL LIMIT 20`,
        )
        for (const r of rows) bad.push(`${fk.table}.${fk.column}#${r.id} 为空（应指向 ${fk.target}）`)
      }
      const rows = await q<{ id: number | string; v: number | string }>(
        `SELECT r.id AS id, r.\`${fk.column}\` AS v FROM \`${fk.table}\` r` +
        ` LEFT JOIN \`${fk.target}\` t ON t.id = r.\`${fk.column}\`` +
        ` WHERE r.\`${fk.column}\` IS NOT NULL AND t.id IS NULL LIMIT 20`,
      )
      for (const r of rows) bad.push(`${fk.table}.${fk.column}#${r.id}=${r.v} 引用不存在 ${fk.target}`)
    }
    assert.deepEqual(bad, [], `外键悬空：${fmtList(bad)}`)
  }).timeout(HEAVY_TIMEOUT_MS)





  test('J8·关键枚举取值被播种覆盖', async () => {
    const fieldOf = new Map<string, string>()
    for (const c of ENUM_CHECKS) fieldOf.set(`${c.table}.${c.column}`, c.enumKey)

    const missing: string[] = []
    const seenByEnum = new Map<string, Set<string>>()
    for (const [tableColumn, enumKey] of fieldOf) {
      const [table, column] = tableColumn.split('.')
      const rows = await q<{ v: string | null }>(`SELECT DISTINCT \`${column}\` AS v FROM \`${table}\``)
      const seen = seenByEnum.get(enumKey) ?? new Set<string>()
      for (const r of rows) if (r.v != null) seen.add(r.v)
      seenByEnum.set(enumKey, seen)
    }
    for (const [enumKey, needed] of Object.entries(COVERAGE_REQ)) {
      const seen = seenByEnum.get(enumKey) ?? new Set<string>()
      for (const value of needed) if (!seen.has(value)) missing.push(`${enumKey} 未覆盖 ${value}`)
    }
    const known = new Set(SEED_COVERAGE_KNOWN_GAP)
    const grew = missing.filter((m) => !known.has(m))
    const stale = SEED_COVERAGE_KNOWN_GAP.filter((m) => !missing.includes(m)).map((m) => `已修复仍挂账：${m}`)
    assert.deepEqual([...grew, ...stale], [], `枚举覆盖缺口变动（新增须修播种器，修好须撤挂账）：${fmtList([...grew, ...stale])}`)
  }).timeout(HEAVY_TIMEOUT_MS)


})
