// services/lib/team-snapshot.ts — `teams` 表的进程内 TTL 快照
//
// 为什么需要它：`teams` 表在单请求袋收成单源后仍是查询的大头（同一批店被反复取）；
// 单请求袋只能消掉请求内重复，跨请求的重复靠本进程内 TTL 快照消解。
//
// 三条边界（与 services/lib/grant-rows.ts 的安全边界同族，禁弱化）：
//   ① 只缓存 `teams` 表裸行，禁缓存任何逐人判定结果（防权限语义泄漏）——
//      只存行值、不存「谁可见哪些店」。装载后逐枚 `Object.freeze`，
//      消费方改不动快照，也不会把状态带回下一次判定。
//   ② 传了 `trx`（事务内）既不读也不写快照，一律在该事务上现查——事务里未提交的新店／停店
//      必须先被自己看到，否则同事务的后续判定会读到旧态。
//   ③ 装载失败不降级——DB 报错原样抛，禁把「拿不到快照」折成「空店集」（空集＝全员失明／集体 403）。
//
// 全表形状成立的依据＝本表行数极小，一次装载即可在内存派生
// `auth/visible-teams.ts` 与 `auth/team-access.ts` 全部谓词；装载只 `select` 消费面用到的三列
// （店名 `name` 是剩余读面里唯一的大头，为它把七处「按 id 取店名」的读腿收进袋）。
//
// 失效口径（三层，缺一层即退回「靠 TTL 兜」的陈旧态）：
//   ① 写侧名册（显式）：`controllers/TeamsController.ts` 的 create／disable／enable／del／restore／update 六枚；
//   ② 模型钩子（本文件末段自动挂）：经模型的 create／save／
//      delete 的写全覆盖，含名册之外的写入方（主干 Japa 里 30+ 处建店就不走控制器）。
//   ③ 测试基座直写（`server/tests/bridge/adonis-bridge.mts` 的 rawSeed／rawUpdate／truncateAll）在桥侧补失效。
// 钩子与名册都管不到的两面＝query builder 级批量写（Lucid 批量语句零事件）、直写 SQL（迁移／cron／手工 UPDATE）、
// 跨进程（API 腿 vs cron 子进程／Japa 基座 vs spawn 出的 server 子进程各持一袋）——最后两面陈旧窗口＝TTL 本身，属乙档固有代价。
//
// 应急退路＝`TEAM_SNAPSHOT=0`：全部消费点退回逐点现查。

import Teams from '../../models/Teams.js'

type Tx = any // Lucid Transaction 或 connection client；用 any 避免类型依赖循环

/** 快照行＝`teams` 表消费面三列的只读值。字段名与列名同形（Lucid snake_case 策略）。
 *  不随「店属于哪个人」派生任何判定：租户表没有承载老板的单人列，
 *  「谁是老板」一律读成员行（services/lib/owner-guard.ts）。 */
export interface TeamSnapshotRow {
  id: number
  name: string
  status: string
}

/** TTL＝30 s，取在册先例的最短档（`hotitem/copy.ts` 30 s／`notification.ts` 30 s／`ScheduleFlowListener` 60 s／`ConfigService` 5 min）。
 *  守卫 `tests/test_team_snapshot_guard.py` 把上界钉死在 30 s：抬过即判红，禁无声放宽新鲜度。 */
export const SNAPSHOT_TTL_MS = 30_000

/** 装载列（消费面三列，多一列都不取；守卫 G-SS-8 逐枚点名，加列须同步把消费该列的读腿接进袋） */
const SNAPSHOT_COLUMNS = ['id', 'name', 'status'] as const

interface Snapshot {
  loadedAt: number
  rows: readonly TeamSnapshotRow[]
}

let snapshot: Snapshot | null = null
/** 并发同进程的合流腿：一次装载期间到达的调用共用同一枚 promise，禁各查各的（thundering herd） */
let loading: Promise<readonly TeamSnapshotRow[]> | null = null
const stats = { hits: 0, misses: 0, bypasses: 0 }

function snapshotDisabled(): boolean {
  return process.env.TEAM_SNAPSHOT === '0'
}

async function fetchRows(client?: unknown): Promise<readonly TeamSnapshotRow[]> {
  const qOpts = client ? { client: client as never } : undefined
  const rows = await Teams.query(qOpts).select([...SNAPSHOT_COLUMNS]).exec()
  // 顺序稳定化＝按 id 升序。消费面有顺序敏感点（「首个可见店」那一类取值），
  // 显式升序把它钉成可复现形态，不改判定逻辑。
  const frozen = rows
    .map((r) => Object.freeze({
      id: r.id,
      name: r.name,
      status: r.status,
    }) satisfies TeamSnapshotRow)
    .sort((a, b) => Number(a.id) - Number(b.id))
  return frozen
}

/**
 * 取快照行（内部出口）。
 * 事务腿／关停旗标 ⇒ 现查、不读不写袋（边界②）；其余走 TTL。
 */
async function snapshotRows(trx?: Tx): Promise<readonly TeamSnapshotRow[]> {
  if (trx != null || snapshotDisabled()) {
    stats.bypasses++
    return await fetchRows(trx ?? undefined)
  }
  if (snapshot && Date.now() - snapshot.loadedAt < SNAPSHOT_TTL_MS) {
    stats.hits++
    return snapshot.rows
  }
  stats.misses++
  if (!loading) {
    loading = fetchRows()
      .then((rows) => {
        snapshot = { loadedAt: Date.now(), rows }
        return rows
      })
      .finally(() => {
        loading = null
      })
  }
  return await loading
}

/** 活店全集（`status='active'`）。 */
export async function activeTeamRows(trx?: Tx): Promise<readonly TeamSnapshotRow[]> {
  const rows = await snapshotRows(trx)
  return rows.filter((r) => r.status === 'active')
}

/** 未软删店全集（不带任何谓词），软删 scope 由模型层生效。 */
export async function allTeamRows(trx?: Tx): Promise<readonly TeamSnapshotRow[]> {
  return await snapshotRows(trx)
}

/**
  * 候选 id 里「店为 active」的那几枚（升序）。四处按店判权／取店名的读腿同源走这枚。
 */
export async function activeTeamIdsAmong(ids: number[], trx?: Tx): Promise<number[]> {
  if (!ids.length) return []
  const rows = await teamRowsByIds(ids, trx)
  return rows.filter((r) => r.status === 'active').map((r) => Number(r.id))
}

/** 按 id 集合取行（不含软删店——缺省查询本就带软删 scope，快照同源同 scope）。 */
export async function teamRowsByIds(ids: number[], trx?: Tx): Promise<readonly TeamSnapshotRow[]> {
  const wanted = new Set(ids.map((n) => Number(n)))
  if (!wanted.size) return []
  const rows = await snapshotRows(trx)
  return rows.filter((r) => wanted.has(Number(r.id)))
}

/** 按单枚 id 取行；取不到返回 `null`。 */
export async function teamRowById(id: number, trx?: Tx): Promise<TeamSnapshotRow | null> {
  const hit = (await teamRowsByIds([id], trx))[0]
  return hit ?? null
}

/** 写侧失效：本进程下一次读即重装载。跨进程陈旧由 TTL 兜（见头注）。 */
export function invalidateTeamSnapshot(): void {
  snapshot = null
}

/**
  * 失效上收到 Lucid 模型钩子（守卫 G-SS-13 执法）。
 *
 * 名册认的是「谁写了店」，钩子认的是「经模型写的店」——后者覆盖模型的 create／
 * save／delete 全部实例通路，包含名册之外的写入方。
 * 钩子挂在这里而不是 `models/Teams.ts`：那件是 `tools/gen_db_schema.py` 的生成物，手改下次生成必丢。
 *
 * 覆盖不到的两面（禁当缺陷悄悄改，靠名册显式失效或 TTL 兜）：
 *   ① query builder 级批量 update／delete——Lucid 源码
 *      `orm/base_model/index.js` 只在 `_insert`/`_update`/`_delete` 里 run `after:save`/`after:delete`，
 *      `orm/query_builder/index.js` 仅 run find/fetch/paginate 三枚 ⇒ 批量语句零事件。
 *   ② 直写 SQL（迁移／cron／手工 UPDATE）与跨进程（各进程各持一袋）。
 * Lucid 无 restore 事件；本仓 del/restore 走 `instance.save()`（改写软删列），已被 `after:save` 覆盖。
 *
 * 注册时机＝本模块被 import 时（读侧一旦在场，同进程的写侧就必然共享这枚袋）。
 * `@column()` 装饰器在类定义阶段就调过 `Teams.boot()`（`orm/decorators/index.js`：`Model.boot()` 先于
 * `$addColumn`），故此处 `Teams.after(...)` 拿到的是 boot 内 `$defineProperty` 定义好的 `$hooks`；
 * 禁改到 boot 之前注册（`$hooks` 那时还是 undefined）。
 */
Teams.after('save', () => invalidateTeamSnapshot())
Teams.after('delete', () => invalidateTeamSnapshot())

/** 测试／桥接专用：清袋 ＋ 清计数，禁业务代码调用（守卫 `test_team_snapshot_guard.py` 点名执法）。 */
export function resetTeamSnapshotForTests(): void {
  snapshot = null
  loading = null
  stats.hits = 0
  stats.misses = 0
  stats.bypasses = 0
}

/** 测试／取证专用读数：袋态与三类计数。 */
export function teamSnapshotStatsForTests(): {
  ttlMs: number
  loaded: boolean
  hits: number
  misses: number
  bypasses: number
} {
  return {
    ttlMs: SNAPSHOT_TTL_MS,
    loaded: snapshot !== null,
    hits: stats.hits,
    misses: stats.misses,
    bypasses: stats.bypasses,
  }
}
