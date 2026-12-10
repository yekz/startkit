// tests/bridge/adonis-bridge.mts —— 桥（新后端侧，进程内直调）
//
// 为什么在这里：仓库根没有 node_modules，只有 server/ 下能解析 @adonisjs/* 与 @app/common，
// 故桥源码必须落在 server/ 内；用 .mts 扩展名可避开 server/tsconfig.json 的
// "include": ["**/*.ts"]（不匹配 .mts），不进 tsc --noEmit 的 lint 面。
//
// 进程内直调 + 同库（2026-09-03 拍板：坚持 MySQL + 异步化）：
//   历史上桥的**断言侧**（db.all/seed/clear）用 better-sqlite3 同步 API 直读一个独立的
//   SQLite 文件，而**业务侧**（Lucid）跑在 MySQL —— 两库分裂导致 seed 的数据对业务不可见、
//   业务写的数据对断言不可见。已拍板把断言侧改走与业务侧**同一个 MySQL**（Lucid 持有的
//   `db`），因此本桥的 syncAll/truncateAll/rawSeed/rawUpdate 全部改为**异步**（mysql2 无同步
//   接口），test-db.js facade（旧名 sqlite-db.js）与 90 个测试文件的调用点随之 async-ify。
//   schema 由 MySQL 迁移（migration:fresh）建好；本桥 init 时从 information_schema 预载
//   表/列/类型元数据，保留列归一/嵌套字段展平/软删归一/canon 类型投影等既有逻辑。
//
// 运行前提（由 scripts/run-miniprogram-tests.sh 统一设置，勿手工拼命令）：
//   1) TSX_TSCONFIG_PATH 必须指向 server/tsconfig.json —— tsx 从 cwd 读 tsconfig，
//      仓库根没有 tsconfig 时装饰器转译会失败（实测：Decorators are not valid here ×10）。
//   2) NODE_ENV=test + DB_DATABASE 指向测试库（由 L1 唯一化统一带随机后缀，经
//      migration:fresh 建好并跑完迁移）。
//   3) node --import tsx/dist/loader.mjs 启动，CJS 测试文件用动态 import() 加载本模块。
//   4) 必须在 node:test 的 after() 钩子里调 shutdown()，否则进程跑完用例不退出。

import { normalizeDateTime } from '@app/common'
function normalizeDate(v: unknown): unknown {
  if (typeof v !== 'string' || !v) return v
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) return v
  const dt = normalizeDateTime(v)
  return typeof dt === 'string' ? dt.slice(0, 10) : v
}

import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, dirname, relative, resolve, sep } from 'node:path'
import { setApp } from '@adonisjs/core/services/app'
import { Database } from '@adonisjs/lucid/database'
import { Logger } from '@adonisjs/core/logger'
import { Emitter } from '@adonisjs/core/events'
import { BaseModel, SnakeCaseNamingStrategy, Adapter } from '@adonisjs/lucid/orm'
import { FRAMEWORK_TABLES, KEEP_TABLES } from '../../database/seeder_lib/baseline_tables.js'

// ── BridgeInitStrategy：FakeApp（standalone Lucid，~265ms）vs Ignitor（~704ms）──────────
// 默认用 FakeApp（2026-09-04 发现）：造一个最小 fake Application 实例 + setApp() 覆盖
// 全局单例，手动注册 Lucid Database + mock container。所有 services/* 模块（db/emitter/logger）
// 都能正常工作。比完整 Ignitor boot 快 ~2.7x（38ms vs 530ms init 时间）。
// 设置环境变量 M5_BRIDGE_USE_IGNITOR=1 可回退到完整 Ignitor boot（兼容 fallback）。
const __USE_IGNITOR = process.env.M5_BRIDGE_USE_IGNITOR === '1'

// ── 元数据文件缓存（跨进程共享，2026-09-04 优化）───────────────────────────────────
// node --test --test-isolation=process 让 90 个 .test.js 各 fork 独立子进程，
// 每个子进程都要跑两次 information_schema 查询（TABLES + COLUMNS）。
// 缓存 key = DB_DATABASE（每次 run 唯一 test_japa_<hex>，不会跨 run 误复用）。
// 缓存文件落在 server/tmp/，跨平台兼容（Windows/macOS/Linux 都是正常文件操作）。
// 文件位置：server/tests/bridge/adonis-bridge.mts → 往上 3 层 = server/
const __REPO_ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))))
function _metaCachePath(): string {
  const db = process.env.DB_DATABASE || 'default'
  const tmpDir = join(__REPO_ROOT, 'tmp')
  if (!existsSync(tmpDir)) mkdirSync(tmpDir, { recursive: true })
  return join(tmpDir, `m5-meta-${db}.json`)
}

function _metaCacheLoad(): { tables: string[]; cols: Record<string, Record<string, string>> } | null {
  try {
    const p = _metaCachePath()
    if (!existsSync(p)) return null
    return JSON.parse(readFileSync(p, 'utf-8'))
  } catch {
    return null
  }
}

function _metaCacheSave(data: { tables: string[]; cols: Record<string, Record<string, string>> }): void {
  try {
    writeFileSync(_metaCachePath(), JSON.stringify(data))
  } catch {
    // 缓存写失败不阻塞 init（可能权限问题/磁盘满），降级正常查 MySQL
  }
}

// ── 观测面·第十五批：DB 往返计数（必须先于 init 段声明）───────────────────
// 为什么要它：`invoke` 位在全腿是第二大头（采样合计 273.0s／n14478＝18.9ms/枚），
// 本批把它拆成身份腿（`resolveActor` 那枚 `users` 查询）与控制器腿（注册表解析＋鉴权链＋
// handler）后，控制器腿占 **九成以上**，但「这 12–27ms 是几枚 SQL 往返 × 每枚几毫秒」
// 还是黑箱——而这一层归因决定下一步该动谁：往返枚数多＝业务查询形状问题（动生产码，本批授权不含），
// 每枚都贵＝索引/服务器侧，框架税高＝动桥。
//
// 通路选择（两头都试过，只有这条真执法）：
//   ① `performance_schema.events_statements_summary_by_digest` 按库名对账＝**本机不可用**：
//      `Performance_schema_digest_lost` 现查 3,478 万条（多会话同机 hammer 下摘要表被冲爆），
//      跑完一轮再查该库的 digest 行数＝0，读数无从归属。
//   ② Lucid 的 `db:query` 事件＝可用但要两把钥匙：`QueryReporter` 只有在连接配置
//      `debug: true` **且** emitter 上真有监听者时才起 `hrtime` 并 emit（见
//      `node_modules/@adonisjs/lucid/build/src/query_reporter/index.js::initStartTime`），
//      而桥的 `FAKE_DB_CONFIG` 把 `debug` 关死。故本批按下面的双闸把它**有条件**翻开，
//      并把监听者挂在桥自建的那个 `Emitter` 单例上（与 `Database` 用的是同一个实例）。
// 双闸都不在场时整段短路：不开 debug、不挂监听者，Japa 与生产侧一字不变。
//
// ⚠️ 第二道闸（本批现查决定，禁合并回一道）：`MP_COST_MARK` 由 runner **恒设**
// （scripts/run-miniprogram-tests.sh 把成本采集当缺省），而本段的成本随**语句枚数**走——
// 单档实测一枚 workbench 跑就有 30,504 枚语句（其中 19,963 枚落在请求段）。若只挂 `MP_COST_MARK`，
// 等于给每一趟门禁都加上「每枚 SQL 起一次 hrtime ＋ emit 一遍」的固定税。
// 故语句级计数另要 `MP_DB_STAT=1`（下钻趟显式开），缺省门禁只付得起请求级的四段拆分。
const _dbStatEnabled = process.env.MP_DB_STAT === '1' && !!process.env.MP_COST_MARK
// maxSql＝最慢那一枚语句的 SQL 前缀（2026-10-16 补，待办 P3「brg:db.slowest 只落毫秒」行）：
// 单看「最慢 15 ms」判不出值不值得追，带上语句名才能对着 EXPLAIN 立项。
const _SLOWEST_SQL_MAX = 160
const _DB_STAT = { n: 0, ms: 0, max: 0, maxSql: '' }
// 请求段（`invoke`）内的 DB 往返归属：`_INV.depth > 0` 时执行的语句记到请求账上，
// 一枚语句只计一次（并发交叠的请求共享同一枚计数器，不做「delta 相减」那种会重复计数的算法）。
// 两列形状沿用第十三批 `truncate.deleteTables` 的口径：**ms 列放枚数、n 列放次数**。
const _INV = { calls: 0, depth: 0, queries: 0, qms: 0 }
// ── 观测面·第十六批段①：把「16.5 枚/请求」这个平均值点到动作上 ─────────────
// 第十五批的榜只到「哪个 action 花多少毫秒」（`brg:act:<action>`），拆不出「哪个 action 发几枚 SQL」。
// 均值 16.5 既可能来自「一枚动作发 60 枚」＋另一枚发 3 枚，也可能全体齐平——两种形状的修法完全不同
// （前者＝N+1 消环，后者＝批量接口/预加载），故必须按动作出账。
// 归属算法＝**栈顶归属**：语句记给「最后进入且仍未退出」的那枚请求。选它而不是 delta 相减，
// 因为交叠请求下 delta 会把同枚语句重复计给每一层（总数虚高、无法对账）；栈顶归属保证
// **各动作枚数之和 == `brg:invoke.dbQueries`**（守恒可自证，见守卫 test_bridge_statement_counter_is_double_gated）。
// 代价写明：并发交叠时归属偏向「后进者」，单动作枚数有偏，但档位级串行（`MP_SHARD=1`、
// 每用例请求顺序 await）下偏差为零——本榜只在串行下钻趟读，读数旁必附守恒等式。
const _ACTQ: Record<string, { q: number; n: number }> = {}
const _ACT_STACK: string[] = []

/** 该行归属的被测文件（相对仓库根）；与 `P` 行第 5 段同形，无 argv[1] 时为 `-`。 */
function _selfRel(): string {
  return process.argv[1]
    ? relative(process.cwd(), resolve(process.argv[1])).split(sep).join('/')
    : '-'
}

/** 最慢语句的 SQL 前缀：截断即可、不作结论；制表/换行一律压成空格（P 行是 TSV，禁嵌入列分隔）。 */
function _sqlPrefix(sql: unknown): string {
  const s = typeof sql === 'string' ? sql : ''
  return s.replace(/[\t\r\n]+/g, ' ').trim().slice(0, _SLOWEST_SQL_MAX)
}

if (_dbStatEnabled) {
  process.on('exit', () => {
    try {
      const self = _selfRel()
      appendFileSync(
        resolve(process.env.MP_COST_MARK as string),
        `P\tbrg:db.queries\t${Math.round(_DB_STAT.ms)}\t${_DB_STAT.n}\t${self}\n`,
      )
      // 最慢一枚单独出账：均次会被「大量 0.1ms 的 SELECT」拉平，看不出「某条重查询」。
      // 第 6 列＝该枚语句的 SQL 前缀（2026-10-16 补）：只有毫秒时「15 ms 值不值得追」判不出，
      // 带上语句名才能直接对上 EXPLAIN。消费方按行读，P 行仍被成本表整行忽略（只收 S/E）。
      appendFileSync(
        resolve(process.env.MP_COST_MARK as string),
        `P\tbrg:db.slowest\t${Math.round(_DB_STAT.max)}\t1\t${self}\t${_DB_STAT.maxSql}\n`,
      )
      // 请求段专属两行：一枚请求平均几条 SQL（ms 列＝语句枚数、n 列＝请求数）＋ 这些语句合计多久
      appendFileSync(
        resolve(process.env.MP_COST_MARK as string),
        `P\tbrg:invoke.dbQueries\t${_INV.queries}\t${_INV.calls}\t${self}\n`,
      )
      appendFileSync(
        resolve(process.env.MP_COST_MARK as string),
        `P\tbrg:invoke.dbMs\t${Math.round(_INV.qms)}\t${_INV.calls}\t${self}\n`,
      )
      // 按动作名的往返榜（第十六批段①）：ms＝该动作归到的语句枚数、n＝该动作的请求枚数。
      for (const action of Object.keys(_ACTQ)) {
        appendFileSync(
          resolve(process.env.MP_COST_MARK as string),
          `P\tbrg:actq:${action}\t${_ACTQ[action].q}\t${_ACTQ[action].n}\t${self}\n`,
        )
      }
      // 守恒自证行：各动作枚数之和 ↔ 请求段总枚数（不等＝归属漏计，读数即作废）
      const sumQ = Object.values(_ACTQ).reduce((s, a) => s + a.q, 0)
      appendFileSync(
        resolve(process.env.MP_COST_MARK as string),
        `P\tbrg:actq.sum\t${sumQ}\t${_INV.queries}\t${self}\n`,
      )
    } catch {
      /* 计时落盘失败绝不影响测试判定 */
    }
  })
}

// ── globalThis 单例守卫 ──────────────────────────────────────────────
// 问题：tsx 可能因 ESM URL 规范化差异/缓存失效，对本 .mts 文件重复触发顶层执行。
// 每次顶层执行 = Ignitor init/boot + 连接池 + 元数据预载全跑一遍。多测试文件串行 = 多次 init。
// 解决：进程级 globalThis 缓存，所有副作用只执行一次。
const __GT = globalThis as any
const __KEY = '__m5BridgeInit__'
let app: any, db: any, handle: any
let tableList: string[]
let colCache: Map<string, Set<string>>
let typeCache: Map<string, Map<string, string>>
let __droppedColumns: Map<string, Set<string>>

if (__GT[__KEY]) {
  // ── 已初始化：从进程级缓存取回所有单例 ──
  const g = __GT[__KEY]
  app = g.app
  db = g.db
  handle = g.handle
  tableList = g.tableList
  colCache = g.colCache
  typeCache = g.typeCache
  __droppedColumns = g.__droppedColumns
} else {
  // ── 首次初始化：执行所有副作用，然后挂到 globalThis ──
  // 必须在任何 Model 首次查询前设置：Lucid 的列元数据在首次 boot 时就缓存
  ;(BaseModel as any).namingStrategy = new SnakeCaseNamingStrategy()

  if (__USE_IGNITOR) {
    // ── 策略 A：完整 Ignitor boot（~704ms）──
    // M5_BRIDGE_USE_IGNITOR=1 时启用。真实容器 + 真实 config + 真实 provider lifecycle。
    // 比 FakeApp 慢，但零风险。
    const { Ignitor } = await import('@adonisjs/core')
    app = new Ignitor(new URL('../../', import.meta.url)).createApp('web')
    await app.init()
    await app.boot()

    const { default: _db } = await import('@adonisjs/lucid/services/db')
    db = _db
    const h = await import('../../app/controllers/ApiController.js')
    handle = h.handle
  } else {
    // ── 策略 B：FakeApp standalone Lucid（~265ms，2.7x faster）──
    // 造一个最小 fake Application + setApp() 覆盖全局单例，
    // 手动构造 Lucid Database + mock container，然后触发 app.booted() 让
    // services/db、services/emitter、services/logger 等自动注册完成。
    // 不加载任何真实 provider/preload。

    const BOOTED: Function[] = []
    const emitter = new Emitter()
    const logger = new Logger({ name: 'bridge', level: 'fatal' })

    const FAKE_DB_CONFIG: any = {
      connection: 'mysql',
      connections: {
        mysql: {
          client: 'mysql2',
          connection: {
            host: process.env.DB_HOST || '127.0.0.1',
            port: Number(process.env.DB_PORT || 3306),
            user: process.env.DB_USER,
            password: process.env.DB_PASSWORD,
            database: process.env.DB_DATABASE || 'app',
            timezone: '+08:00',
            dateStrings: true,
            charset: 'utf8mb4',
            decimalNumbers: true,
          },
          pool: {
            min: 2,
            max: 10,
            acquireTimeoutMillis: 60000,
            afterCreate: (conn: any, done: any) => {
              try {
                conn.query(
                  "SET SESSION sql_mode = 'NO_ENGINE_SUBSTITUTION,NO_ZERO_IN_DATE,NO_ZERO_DATE'",
                  (err: Error | null) => done(err)
                )
              } catch (e: any) {
                done(e)
              }
            },
          },
          migrations: { naturalSort: true },
          // 观测面·第十五批：`debug` 是 Lucid `QueryReporter` 的总闸（详见文件头那段），
          // 只在成本采集在场时翻开；logger 等级＝fatal，翻开也不会打印任何查询行。
          debug: _dbStatEnabled,
        },
      },
    }

    // 造 fake Application
    const fakeApp: any = {
      booted: async (cb?: Function) => {
        if (cb) BOOTED.push(cb)
        // 立即 flush 所有注册的回调（模拟 Ignitor boot 生命周期）
        while (BOOTED.length) {
          const c = BOOTED.shift()!
          try {
            await c()
          } catch {
            /* 单个 provider 失败不影响整体 boot */
          }
        }
      },
      config: {
        get: (key: string) => {
          if (key === 'database') return FAKE_DB_CONFIG
          // 其他 config key 返回 undefined（模拟不存在）
          return undefined
        },
      },
      container: {
        _cache: new Map(),
        _factories: new Map(),
        singleton: (token: any, factory: any) => {
          fakeApp.container._factories.set(token, factory)
        },
        make: async (token: any) => {
          // 1. 真实 singletons（注册过 factory）
          if (fakeApp.container._factories.has(token)) {
            if (fakeApp.container._cache.has(token)) {
              return fakeApp.container._cache.get(token)
            }
            const instance = await fakeApp.container._factories.get(token)(fakeApp.container.make)
            fakeApp.container._cache.set(token, instance)
            return instance
          }
          // 2. Fake singletons（services/emitter, services/logger 等需要但没注册 factory）
          if (token === 'emitter') return emitter
          if (token === 'logger') return logger
          if (typeof token === 'string') {
            // 别让未知 token 炸掉整个 boot——某些 provider register 了 Alias 但我们没 boot 那些 provider
            return undefined
          }
          // class token 但没 factory——跳过
          return undefined
        },
        alias: () => {},
      },
      terminate: async () => {
        try {
          await lucidDb.manager.closeAll()
        } catch {
          /* ignore */
        }
      },
    }

    setApp(fakeApp)

    // 构造 Lucid Database + 注册 singleton（模拟 Lucid provider register）
    const lucidDb = new Database(FAKE_DB_CONFIG, logger as any, emitter as any)
    fakeApp.container.singleton(Database, async () => lucidDb)
    fakeApp.container.alias('lucid.db', Database)

    // 观测面·第十五批：每枚真正执行的 SQL 经 `QueryReporter` emit 到同一个 emitter，
    // 这里只累加（枚数／毫秒／最慢一枚），不参与任何判定。`duration` 是 `process.hrtime()`
    // 元组（秒, 纳秒余数），换算成 ms。事件名与载荷形状读自
    // `node_modules/@adonisjs/lucid/build/src/query_reporter/index.js`（eventName='db:query'）。
    if (_dbStatEnabled) {
      ;(emitter as any).on('db:query', (q: any) => {
        const d = Array.isArray(q?.duration) ? q.duration[0] * 1e3 + q.duration[1] / 1e6 : 0
        _DB_STAT.n += 1
        _DB_STAT.ms += d
        if (d > _DB_STAT.max) {
          _DB_STAT.max = d
          _DB_STAT.maxSql = _sqlPrefix(q?.sql)
        }
        if (_INV.depth > 0) {
          _INV.queries += 1
          _INV.qms += d
          const top = _ACT_STACK[_ACT_STACK.length - 1]
          if (top !== undefined) _ACTQ[top].q += 1
        }
      })
    }

    // lock.manager 注册（B2 补位 2026-09-06）：UserController 绑定爆破防护消费
    // @adonisjs/lock（services/main.js 的 app.booted 回调 make('lock.manager')）。
    // FakeApp 未 boot lock provider → lockManager undefined → locks.createLock 报错
    // （user.bind 401 修复前被「未登录」掩盖，修复后成为真实红区）。与 config/lock.ts
    // 同语义：database store + migration 101 建的 locks 表；knexStore 直连测试库。
    // 注意：不绕 configProvider（其 store.resolver(fakeApp) 里 make('lucid.db') 是 no-op
    //   alias → 拿不到 db），直接镜像 lock_provider database store 的解析逻辑。
    fakeApp.container.singleton('lock.manager', async () => {
      const { Verrou } = await import('@verrou/core')
      const { knexStore } = await import('@verrou/core/drivers/knex')
      // manager.get 返回的是 pending 连接对象（state=pending，connection 未建立）→
      // 须显式 connect 才能拿到 rawConnection.connection.client（knexStore 直连测试库）
      const connectionName = lucidDb.primaryConnectionName || 'mysql'
      const conn = lucidDb.manager.get(connectionName)
      if (!conn || conn.state !== 'connected') await lucidDb.manager.connect(connectionName)
      const rawConnection = lucidDb.getRawConnection(connectionName)
      return new Verrou({
        default: 'database',
        stores: {
          database: { driver: knexStore({ connection: rawConnection.connection.client, tableName: 'locks', autoCreateTable: false }) },
        },
      })
    })

    // BaseModel adapter（模拟 Lucid provider boot）
    BaseModel.useAdapter(new Adapter(lucidDb as any))

    db = lucidDb

    // import ApiController（services/db 等通过 fakeApp.booted 立即 resolve）
    const h = await import('../../app/controllers/ApiController.js')
    handle = h.handle
  }

  // ── 元数据预载：表 / 列 / 声明类型 ──
  // 业务侧与断言侧同指一个 MySQL 测试库。
  // 优先从文件缓存加载（跨进程共享，省 2×information_schema 查询/子进程）。
  // 缓存 miss 时正常查 MySQL 并写缓存；结构变了（DB_DATABASE 唯一 → 新 hash）自动失效。
  // 注意：sql_mode 放宽已迁移到 server/config/database.ts 的 pool.afterCreate，
  // 每个新连接自动 SET。这里不再手动 SET（2026-09-04 优化）。

  const CACHED = _metaCacheLoad()
  const META_EXCLUDE = new Set(FRAMEWORK_TABLES)
  if (CACHED) {
    // ── 缓存命中：直接反序列化（tableList 是数组；colCache/typeCache 是 Object → Map）──
    tableList = CACHED.tables.filter((n) => !META_EXCLUDE.has(n))
    colCache = new Map<string, Set<string>>()
    typeCache = new Map<string, Map<string, string>>()
    for (const [t, cols] of Object.entries(CACHED.cols)) {
      colCache.set(t, new Set(Object.keys(cols)))
      typeCache.set(t, new Map(Object.entries(cols)))
    }
    if (tableList.length === 0) {
      throw new Error(
        `[bridge] 测试库（${process.env.DB_DATABASE || '(DB_DATABASE 未设置)'}）为空：缓存 0 张业务表。\n` +
          `  缓存文件: ${_metaCachePath()}，可能是旧 run 残留（可手动删除重试）。`
      )
    }
  } else {
    // ── 缓存未命中：正常查 MySQL information_schema ──
    const [metaRows] = await db.rawQuery(
      "SELECT TABLE_NAME AS name FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()"
    )
    const allTables: string[] = (metaRows ?? []).map((r: any) => r.name as string)
    tableList = allTables.filter((n) => !META_EXCLUDE.has(n))

    if (tableList.length === 0) {
      throw new Error(
        `[bridge] 测试库（${process.env.DB_DATABASE || '(DB_DATABASE 未设置)'}）为空：0 张业务表。\n` +
          `  · 请确认模板克隆已先完成（run-miniprogram-tests.sh 会自动建库并克隆）。`
      )
    }

    const [colRows] = await db.rawQuery(
      "SELECT TABLE_NAME AS t, COLUMN_NAME AS c, DATA_TYPE AS ty FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE()"
    )
    colCache = new Map<string, Set<string>>()
    typeCache = new Map<string, Map<string, string>>()
    const colsObj: Record<string, Record<string, string>> = {}
    for (const r of colRows ?? []) {
      const t = r.t as string
      const c = r.c as string
      const ty = r.ty as string
      let cs = colCache.get(t)
      if (!cs) colCache.set(t, (cs = new Set()))
      cs.add(c)
      let tm = typeCache.get(t)
      if (!tm) { typeCache.set(t, (tm = new Map())); colsObj[t] = {} }
      tm.set(c, ty)
      colsObj[t][c] = ty
    }

    _metaCacheSave({ tables: allTables, cols: colsObj })

    // 冷路径只为读 information_schema 建过一次连接池。若不在此处释放，池内的空闲
    // MySQL 连接（及其 reaping 定时器）会一直挂在事件循环上，子进程永远无法自然排空：
    // `tests/miniprogram/bridge/index.js` 的收尾挂在 process 'beforeExit'，而 beforeExit
    // 只在循环排空时才触发 → 池永不关闭 → node:test 的 per-file 子进程永不退出 →
    // 父 runner 一直等 → 分片/串行入口双双卡到超时（2026-11-08 本机实测）。
    // 释放后状态与「缓存命中」一致（无池）；后续业务查询按需重建，故对用例无影响。
    try { await (db as any).manager?.closeAll?.() } catch { /* 释放失败不阻塞 init */ }
  }

  __droppedColumns = new Map<string, Set<string>>()

  // 挂到 globalThis —— 任何后续 import 都从这里取，不再重新 init
  __GT[__KEY] = { app, db, handle, tableList, colCache, typeCache, __droppedColumns }
}

/** 集合名 → 表名：去掉 test_/prod_ 前缀。 */
function tableName(name: string): string {
  return String(name || '').replace(/^(test|prod)_/, '')
}

/**
 * 测试侧直写库＝绕过 app 写路径的缓存失效点（与同文件 `truncateAll` 里那行 `clearConfigCache()` 同口径）。
 *
 * `services/lib/store-snapshot.ts` 的 `stores` 进程内袋（效率审计 §三十二·候选丁乙）只认写侧名册
 * （StoresController 六枚 ＋ admin-region 两枚）的显式失效。桥这边的 `rawSeed`（整集合 DELETE+INSERT）、
 * `rawUpdate`、`truncateAll`（每用例清库）全是**直写**，不经那八枚 action ⇒ 不补失效就把上一批店留给
 * 下一条请求。实测（2026-10-16）：开袋跑 `page-driven-item` 等五档＝7 枚红，逐枚都是跨店可见性断言
 * （`item.summary` 租户聚合／店级私有开关／兄弟店读写口／`transfer.apply`），关袋同五档 227 passed。
 */
async function invalidateTeamSnapshotIf(table: string): Promise<void> {
  if (table !== 'stores') return
  const { invalidateTeamSnapshot } = await import('../../app/services/lib/team-snapshot.js')
  invalidateTeamSnapshot()
}

/** 业务表清单（排除信息表与框架表；元数据预载缓存）。 */
export function syncTables(): string[] {
  return tableList ? [...tableList] : []
}

/**
 * 列元数据缓存（预载于 init，运行期不变；每次 seed 都查 information_schema 太慢）。
 */
function columnsOf(t: string): Set<string> {
  let s = colCache.get(t)
  if (!s) {
    s = new Set()
    colCache.set(t, s)
  }
  return s
}

// 声明类型缓存（表 → 列名 → MySQL data_type），供 seed 失败诊断 + datetime/date 写侧归一用。

function typeOf(t: string, c: string): string {
  let m = typeCache.get(t)
  if (!m) {
    m = new Map()
    typeCache.set(t, m)
  }
  return m.get(c) || '?'
}

/** 声明类型的可读串（诊断用）。 */
function declType(t: string, c: string): string {
  return typeOf(t, c)
}

function jsonish(v: any): string {
  if (v === null) return 'NULL'
  const js = v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v
  let s: string
  try {
    s = typeof v === 'string' ? v : JSON.stringify(v)
  } catch {
    s = String(v)
  }
  if (s && s.length > 60) s = s.slice(0, 60) + '…'
  return `${js}:${s}`
}

/**
 * 被丢弃的列（表 → 列名集合），仅供诊断。
 */
export { __droppedColumns }

/** 归一化列名：文档主键 `_id` → 关系型主键 `id`。 */
function colName(k: string): string {
  return k === '_id' ? 'id' : k
}

/**
 * canon 里的「嵌套字段」清单：canon 写 `settings.audit_rules`（点号在列名里非法），
 * migration 落成 `settings_audit_rules` 平铺下划线列（见 scripts/gen-migrations.mjs:46）。
 */
const NESTED_FIELDS: ReadonlyArray<{ table: string; path: string; col: string }> = [
  { table: 'stores', path: 'settings.audit_rules', col: 'settings_audit_rules' },
]

/** 表 → 嵌套字段定义（按表预分组，避免每次 seed 都线性扫）。 */
const NESTED_BY_TABLE: Map<string, typeof NESTED_FIELDS> = (() => {
  const m = new Map<string, typeof NESTED_FIELDS>()
  for (const f of NESTED_FIELDS) {
    const arr = m.get(f.table) ?? []
    arr.push(f)
    m.set(f.table, arr)
  }
  return m
})()

/**
 * 归一化值：数组/对象落 JSON 字符串（模型把这类列声明为 string|null）；
 * boolean 落 0/1（MySQL tinyint 无 boolean 语义，物理值 0/1）。
 */
function normVal(v: any): any {
  if (v !== null && typeof v === 'object') return JSON.stringify(v)
  if (typeof v === 'boolean') return v ? 1 : 0
  return v
}

/**
 * 表级 seed 默认值（2026-08-31）：MySQL 迁移没给某些业务状态列设 DEFAULT，fixture 也不写
 * 这些列 → seed 后是 NULL。但 Service 查询用 `where('status', '!=', 'cancelled')` 过滤，
 * NULL != 'cancelled' 返回 NULL（UNKNOWN），整条行被 WHERE 丢弃。这里给 seed 补默认值。
 */
const TABLE_DEFAULTS: Record<string, Record<string, any>> = {
  schedules: { status: 'normal' },
  items: { status: 'in_stock', quantity: 1 },
  locations: { type: 'room' },
  expenses: { type: '' },
  leaves: { type: 'personal' },
  wifi_requests: { user_id: 1 },
}

/**
 * 系统列（审计/乐观锁）NOT NULL 无默认的全局兜底：`created_by` / `updated_by` / `version`。
 * 语义：缺失 = 系统默认（对齐旧端 create 流的 version:1 / created_by=操作人）。
 */
const SYSTEM_DEFAULTS: Record<string, unknown> = { created_by: 1, updated_by: 1, version: 1 }

/** MySQL 中需要 datetime 归一的 data_type。 */
const DT_TYPES = new Set(['datetime', 'timestamp'])
const DATE_TYPES = new Set(['date'])

/**
 * 文档 → 行：改名 + 按真实表列过滤；canon 嵌套字段展平成平铺列。
 * 只保留表里存在的列，缺列的字段记入 __droppedColumns。表级默认值在此应用。
 * datetime/date 列写侧归一：fixture 写 `2026-09-01T00:00:00+08:00` 这类 ISO 串，
 * 而 MySQL DATETIME 只收 `YYYY-MM-DD HH:MM:SS`，故按列类型跑 normalizeDateTime/normalizeDate。
 */
function toRow(t: string, doc: Record<string, any>): Record<string, any> {
  const cols = columnsOf(t)
  const out: Record<string, any> = {}
  const defs = TABLE_DEFAULTS[t]
  for (const [k, v] of Object.entries(doc || {})) {
    const ck = colName(k)
    if (!cols.has(ck)) {
      if (flattenNested(t, ck, v, out)) continue
      let s = __droppedColumns.get(t)
      if (!s) __droppedColumns.set(t, (s = new Set()))
      s.add(k)
      continue
    }
    const dt = typeOf(t, ck)
    let nv = normVal(v)
    // 新基建 MySQL：datetime/date 列拒接数字毫秒/秒时间戳（旧 SQLite 宽松）。
    // 桥层归一化此前只处理 string（第 245 行 typeof nv === 'string'），漏了 fixture
    // 常写的 `expires_at: Date.now() + 3600000` 这种 number → DATETIME 直接炸。
    // 在 string 归一化前先把 datetime/date 列的 number 时间戳（毫秒/秒兼容）转 ISO。
    if (typeof nv === 'number' && (DT_TYPES.has(dt) || DATE_TYPES.has(dt))) {
      // 秒级时间戳（10 位）补 1000 统一转毫秒
      const ms = nv > 1e12 ? nv : nv * 1000
      nv = new Date(ms).toISOString()
    }
    if (typeof nv === 'string') {
      if (DT_TYPES.has(dt)) nv = normalizeDateTime(nv)
      else if (DATE_TYPES.has(dt)) nv = normalizeDate(nv)
    }
    out[ck] = nv
  }
  if (defs) {
    for (const [dk, dv] of Object.entries(defs)) {
      if (cols.has(dk) && !(dk in out)) out[dk] = normVal(dv)
    }
  }
  for (const [dk, dv] of Object.entries(SYSTEM_DEFAULTS)) {
    if (cols.has(dk) && !(dk in out)) out[dk] = normVal(dv)
  }
  // 审计时间戳兜底：fixture 常不写 created_at/updated_at，而 MySQL datetime 列
  // NOT NULL 无默认 → 缺列直接 1364 报错。缺失时补当前东八区时间（与 Japa factory 同耗时序）。
  if (cols.has('created_at') && !('created_at' in out)) {
    out.created_at = DT_TYPES.has(typeOf(t, 'created_at')) ? normalizeDateTime(new Date().toISOString()) : normalizeDate(new Date().toISOString())
  }
  if (cols.has('updated_at') && !('updated_at' in out)) {
    out.updated_at = DT_TYPES.has(typeOf(t, 'updated_at')) ? normalizeDateTime(new Date().toISOString()) : normalizeDate(new Date().toISOString())
  }
  if (t === 'stores' && !(out.created_by != null) && out.owner_id != null) {
    out.created_by = out.owner_id
  }
  // 软删写侧归一：fixture 惯写 `deleted: true`，但 M5 后多数表已无 `deleted` 布尔列
  // （仅余 deleted_at）——该字段在上面的列过滤循环里会被当作未知列丢弃，out.deleted 不存在，
  // 故这里必须回看原始 doc（doc.deleted），否则 deleted:true 的种子行静默变成未删（实测踩坑：
  if (cols.has('deleted_at') && !('deleted_at' in out) && (!!out.deleted || doc.deleted === true)) {
    out.deleted_at = DT_TYPES.has(typeOf(t, 'deleted_at')) ? '2026-09-01 00:00:00' : '2026-09-01'
  }
  return out
}

/** 展平一个嵌套字段：命中返回 true，未命中返回 false。 */
function flattenNested(t: string, topKey: string, v: any, out: Record<string, any>): boolean {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  const defs = NESTED_BY_TABLE.get(t)
  if (!defs) return false
  let hit = false
  for (const d of defs) {
    const [parent, leaf] = d.path.split('.')
    if (parent !== topKey) continue
    if (!(leaf in (v as Record<string, any>))) continue
    out[d.col] = normVal((v as Record<string, any>)[leaf])
    hit = true
  }
  return hit
}

/** 读侧还原：把平铺列回填成嵌套对象。 */
function expandNested(t: string, row: Record<string, any>): void {
  const defs = NESTED_BY_TABLE.get(t)
  if (!defs) return
  for (const d of defs) {
    if (!(d.col in row)) continue
    const [parent, leaf] = d.path.split('.')
    const raw = row[d.col]
    let val: any = raw
    if (typeof raw === 'string' && raw !== '') {
      try {
        val = JSON.parse(raw)
      } catch {
        val = raw
      }
    }
    if (!row[parent] || typeof row[parent] !== 'object') row[parent] = {}
    row[parent][leaf] = val
  }
}

/**
 * 裁判 = canon 语义类型（object/array → JSON 解析，boolean → 布尔归一），不做越界推断。
 */
const CANON_JSON_TYPES: ReadonlySet<string> = new Set([
  'object', 'object[]', 'object?',
  'array', 'string[]', 'number[]', 'list',
])
const CANON_BOOL_TYPES: ReadonlySet<string> = new Set(['boolean', 'bool'])
const CANON_NUMBER_TYPES: ReadonlySet<string> = new Set([
  'integer', 'number', 'int', 'float', 'double', 'bigint', 'numeric', 'decimal',
])

// canon 语义类型表（集合 → 字段 → 类型）。单一事实源 = canon.d/data.collections.yaml。
const CANON_FIELD_TYPES: ReadonlyMap<string, ReadonlyMap<string, string>> = (() => {
  const m = new Map<string, Map<string, string>>()
  try {
    const p = fileURLToPath(new URL('../../app/services/lib/canon-schema.generated.json', import.meta.url))
    const j = JSON.parse(readFileSync(p, 'utf8'))
    for (const [c, def] of Object.entries((j as any).collections || {})) {
      const fm = new Map<string, string>()
      for (const f of (def as any).fields || []) if (f && f.name) fm.set(f.name, f.type)
      m.set(c, fm)
    }
  } catch {
    // canon 读不到 → 退化成「不做任何投影」，与改造前行为一致。
  }
  return m
})()

type ProjKind = 'json' | 'bool'

const projCache = new Map<string, Map<string, ProjKind>>()
function projectionsOf(t: string): Map<string, ProjKind> | undefined {
  if (projCache.has(t)) return projCache.get(t)
  const types = CANON_FIELD_TYPES.get(t)
  const m = new Map<string, ProjKind>()
  if (types) {
    const cols = columnsOf(t)
    for (const [c, ty] of types) {
      if (!cols.has(c)) continue
      if (CANON_JSON_TYPES.has(ty)) m.set(c, 'json')
      else if (CANON_BOOL_TYPES.has(ty)) m.set(c, 'bool')
    }
  }
  projCache.set(t, m)
  return m
}

function fromCanonJson(v: unknown): unknown {
  if (typeof v !== 'string') return v
  const s = v.trim()
  if (s === '' || (s[0] !== '{' && s[0] !== '[')) return v
  try {
    return JSON.parse(s)
  } catch {
    return v
  }
}

function fromCanonBool(v: unknown): unknown {
  if (v === null || v === undefined) return v
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0
  if (typeof v === 'string') {
    const s = v.trim().toLowerCase()
    if (s === '' || s === 'false' || s === 'null' || s === 'undefined') return false
    const n = Number(s)
    if (Number.isFinite(n)) return n !== 0
    return true
  }
  return v
}

/**
 * 异步读整表（对齐 MockDb.all）。走 Lucid `db`（与业务侧同一 MySQL）。
 *
 * 读侧**不做 `_id` 投影**（P1-04 后三端 + 测试断言统一读 `id`，双键窗口已拔）。
 * 写侧 `colName()` 仍归一化 `_id`→`id`，兼容 MockDb 生成的主键形状。
 * canon 嵌套字段还原 + object/array JSON 解析 + boolean 列布尔归一。
 * dateStrings:true → datetime 读回即 `YYYY-MM-DD HH:MM:SS` 串；decimalNumbers:true → 数字。
 */
export async function syncAll(name: string): Promise<any[]> {
  const t = tableName(name)
  const proj = projectionsOf(t)
  const types = CANON_FIELD_TYPES.get(t)
  const cols = columnsOf(t)
  const rows = await db.from(t).select('*')
  return (rows ?? []).map((r: any) => {
    if (!r) return r
    if (proj && proj.size) {
      for (const [c, kind] of proj) {
        if (!(c in r)) continue
        r[c] = kind === 'json' ? fromCanonJson(r[c]) : fromCanonBool(r[c])
      }
    }
    if (types) {
      for (const [c, ty] of types) {
        if (!(c in r)) continue
        if (typeof r[c] !== 'string') continue
        if (!CANON_NUMBER_TYPES.has(ty)) continue
        const s = r[c] as string
        if (/^-?\d+(\.0+)?$/.test(s)) {
          const n = Number(s)
          if (Number.isFinite(n)) r[c] = n
        }
      }
    }
    // 软删读侧归一（P2-13 收口）：判删标准统一 deleted_at。
    if (cols.has('deleted_at') && 'deleted_at' in r) {
      r.deleted = !!r.deleted_at
    }
    expandNested(t, r)
    return r
  })
}

/**
 * 清所有业务表（保留 KEEP_TABLES：基准表 + 框架表 + approval_flows）。
 * 语义 = resetToBaseline：清业务数据，保留 BaselineSeeder 灌好的身份/店铺/角色。
 *
 * R8 修复：FK check 放进 transaction 内，SET 与 DELETE 在同一连接上。
 * 原实现用 db.rawQuery('SET FK=0') + db.transaction() — 两次调用可能从连接池
 * 取到不同连接，transaction 内 FK check 仍开着，导致 DELETE 顺序敏感。
 */
/**
 * 清库内部分段计时（观测面）。
 *
 * 只在 `MP_COST_MARK` 在场时启用：该变量由 scripts/run-miniprogram-tests.sh 设置，
 * Japa 侧与生产侧读取时整段为 no-op，判定与返回值一字不变。
 * 落点与 harness 的位级榜同一份 TSV（`P` 行），`parseCostMark` 按 kind 整行忽略，
 *
 * 用途：`resetDb` 的位级均次（27–42ms）远大于「121 枚 DELETE 的净 SQL 成本」，
 * 差额在清库事务内部——活读段 / DELETE 段 / ALTER 段 / 事务与配置缓存段各占多少，
 * 由这四组读数回答。
 */
const _BRIDGE_PH: Record<string, { ms: number; n: number }> = Object.create(null)
const _bpEnabled = !!process.env.MP_COST_MARK
const _bpAdd = (name: string, ms: number) => {
  const p = _BRIDGE_PH[name] || (_BRIDGE_PH[name] = { ms: 0, n: 0 })
  p.ms += ms
  p.n += 1
}
const _bpMs = (t0: bigint) => Math.round(Number(process.hrtime.bigint() - t0) / 1e6)
if (_bpEnabled) {
  process.on('exit', () => {
    try {
      // 归属与 harness 的 P 行同形：被测文件相对仓库根（runner 已 cd 到仓库根）。
      const self = process.argv[1]
        ? relative(process.cwd(), resolve(process.argv[1])).split(sep).join('/')
        : '-'
      for (const name of Object.keys(_BRIDGE_PH)) {
        appendFileSync(
          resolve(process.env.MP_COST_MARK as string),
          `P\tbrg:${name}\t${_BRIDGE_PH[name].ms}\t${_BRIDGE_PH[name].n}\t${self}\n`,
        )
      }
    } catch {
      /* 计时落盘失败绝不影响测试判定 */
    }
  })
}

export async function truncateAll(): Promise<number> {
  // 【2026-10-11 第十批·空转 ALTER 消除】旧口径每轮清库对 121 枚业务表各发一条
  // `ALTER TABLE ... AUTO_INCREMENT = 1`，实测（page-driven-member.test.js·56 轮）其中 **98.9%
  // （6704/6776）落在计数器本就是 1 的表上＝纯空转**，而 ALTER 段 188ms 占单轮清库 208ms 的 90%
  // （清库段占该文件墙钟 25%）。现改为：只对计数器确实 >1 的表发 ALTER。
  // 判据本体一字未动：DELETE 仍逐枚覆盖全部目标表（清面不减）、KEEP_TABLES 仍一律不动。
  //
  // ⚠️ 自增面必须**活读**：MySQL 8.0 的 information_schema.TABLES.AUTO_INCREMENT 受
  // `information_schema_stats_expiry`（缺省 86400s）缓存，缓存值会把「本用例刚写过、计数器已抬起」
  // 的表读成 1 ⇒ 误跳 ALTER＝偷偷改掉「id 复位」这层语义。故读取放在事务内、紧接
  // `SET SESSION information_schema_stats_expiry = 0`，并在 finally 复原为 DEFAULT（与同事务里
  // FOREIGN_KEY_CHECKS 的收尾同构，不留会话态给后续用例）。
  // 清库即配置失效：global_config 被 truncate，ConfigService 模块级 _cache（TTL 5min）
  // 不会自动失效 → 显式清缓存，防跨 spec 读到残留配置（2026-09-08 inviteLogin 契约暴露）。
  const { clearConfigCache } = await import('../../app/services/ConfigService.js')
  clearConfigCache()
  await invalidateTeamSnapshotIf('teams')

  let targets: Array<{ t: string; ai: number | null }> = []
  let raise: Array<{ t: string; ai: number | null }> = []
  const _tAll = process.hrtime.bigint()
  await db.transaction(async (trx: any) => {
    await trx.rawQuery('SET FOREIGN_KEY_CHECKS = 0')
    try {
      // 先活读自增面（DELETE 不推进计数器，故删前读到的就是「上一用例写入后」的真值）
      await trx.rawQuery('SET SESSION information_schema_stats_expiry = 0')
      const _tRead = process.hrtime.bigint()
      const [rows] = await trx.rawQuery(
        "SELECT TABLE_NAME AS t, AUTO_INCREMENT AS ai FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()"
      )
      if (_bpEnabled) _bpAdd('truncate.isRead', _bpMs(_tRead))
      const listed: Array<{ t: string; ai: number | null }> = (rows ?? []).map((r: any) => ({
        t: r.t as string,
        ai: r.ai == null ? null : Number(r.ai),
      }))
      targets = listed.filter((r) => !KEEP_TABLES.has(r.t))
      raise = targets.filter((r) => r.ai !== null && r.ai > 1)

      const _tDel = process.hrtime.bigint()
      for (const r of targets) {
        await trx.rawQuery(`DELETE FROM \`${r.t}\``)
      }
      if (_bpEnabled) {
        _bpAdd('truncate.delete', _bpMs(_tDel))
        _bpAdd('truncate.deleteTables', targets.length)
        _bpAdd('truncate.alterTables', raise.length)
      }
      const _tAlter = process.hrtime.bigint()
      for (const r of raise) {
        await trx.rawQuery(`ALTER TABLE \`${r.t}\` AUTO_INCREMENT = 1`)
      }
      if (_bpEnabled) _bpAdd('truncate.alter', _bpMs(_tAlter))
    } finally {
      await trx.rawQuery('SET FOREIGN_KEY_CHECKS = 1')
      await trx.rawQuery('SET SESSION information_schema_stats_expiry = DEFAULT')
    }
  })
  if (_bpEnabled) _bpAdd('truncate.total', _bpMs(_tAll))
  // 【2026-10-11 第十批·等价性自证（跑完即撤的探针留下的结论，代码内只留数字）】
  // 同一档 `page-driven-member.test.js` 56 轮逐轮活读终态：实发 ALTER 合计 72 枚
  // （涉及 audit_logs / global_config / task_templates 三张表），**每轮清库后自增仍 >1 的目标表＝0 枚**
  // ⇒ 新实现的盘态与旧「121 枚无条件 ALTER」逐枚相同；墙钟 46.6s → 36.1s（含探针段）。
  return targets.length
}

/**
 * 异步批量裸插（对齐 MockDb.seed，语义为「整表替换」）。
 * 缺的列走列默认值/系统兜底。FK 关闭保证入参顺序无关（与旧 SQLite 语义一致）。
 */
export async function rawSeed(name: string, rows: any[]): Promise<number> {
  const t = tableName(name)
  await invalidateTeamSnapshotIf(t)
  const groups = new Map<string, { cols: string[]; docs: Record<string, any>[] }>()
  for (const doc of rows) {
    const row = toRow(t, doc)
    const cols = Object.keys(row)
    if (!cols.length) continue
    const sig = cols.join('\u0000')
    let g = groups.get(sig)
    if (!g) groups.set(sig, (g = { cols, docs: [] }))
    g.docs.push(row)
  }
  if (!groups.size) return 0

  let n = 0
  await db.transaction(async (trx: any) => {
    // sql_mode 已由 config/database.ts pool.afterCreate 全局放宽（NO_ENGINE_SUBSTITUTION,NO_ZERO_IN_DATE,NO_ZERO_DATE）
    // 每个新连接自动 SET，无需手动再设。foreign_key_checks = 0 仅 seed 时需要（INSERT 顺序无关），保留在此。
    await trx.rawQuery('SET FOREIGN_KEY_CHECKS = 0')
    try {
      await trx.rawQuery(`DELETE FROM \`${t}\``)
      for (const { cols, docs } of groups.values()) {
        const placeholders = docs.map(() => `(${cols.map(() => '?').join(',')})`).join(',')
        // INSERT IGNORE：同批 INSERT 出现重复 PK（如 SUPERVISOR=MANAGER=1 同 id）时跳过，
        // 不让整个 seed 崩。SQLite 时代 INSERT 遇到约束冲突会静默忽略（走 abort 语义但继续），
        // MySQL strict 直接抛 ERR_DUP_ENTRY。用 IGNORE 保持两边语义一致。
        const sql = `INSERT IGNORE INTO \`${t}\` (${cols.map((c) => `\`${c}\``).join(',')}) VALUES ${placeholders}`
        // undefined → null 防御：fixture 变量名漂移可能导致某些 row 的值是 undefined，
        // Knex RAW bind 不接受 undefined（会抛 "Undefined binding(s)"），转成 null 让 MySQL
        // 用 DEFAULT 或 NULL（取决于列定义），与 SQLite 时代 undefined 自动转 NULL 语义一致。
        const vals = docs.flatMap((d) => cols.map((c) => d[c] === undefined ? null : d[c]))
        // fixture 重复 id 检测：同批 docs 里若 id 列出现重复值（如 SUPERVISOR=MANAGER=1 同一条
        // 用户郭郭），打印 warn 让开发者知道。INSERT IGNORE 会正确跳过重复行，但如果哪次
        // 出现「真不应该重叠的 id」被静默跳过，就能靠这条 warn 暴露。
        const idCol = cols[0]
        const seen = new Set()
        const dups: any[] = []
        for (const d of docs) {
          const v = d[idCol]
          if (v !== undefined && seen.has(v)) dups.push(v)
          seen.add(v)
        }
        if (dups.length) {
          console.warn(`[adonis-bridge] ⚠️ fixture ${t} 检测到重复 ${idCol}：${dups.join(', ')}（INSERT IGNORE 将跳过）`)
        }
        try {
          await trx.rawQuery(sql, vals)
        } catch (e: any) {
          throw new Error(
            `[adonis-bridge] seed 失败 table=${t} sql=${sql}\n` +
              `  reason=${e && e.message}\n` +
              `  values=${cols.map((c) => `${c}<${declType(t, c)}>:=${jsonish(docs[0] && docs[0][c])}`).join(' | ')}`,
            { cause: e },
          )
        }
        n += docs.length
      }
    } finally {
      await trx.rawQuery('SET FOREIGN_KEY_CHECKS = 1')
    }
  })
  return n
}

/** 异步按主键更新（对齐 collection().doc(id).update() 的那 1 处用法）。 */
export async function rawUpdate(name: string, id: any, data: Record<string, any>): Promise<number> {
  const t = tableName(name)
  await invalidateTeamSnapshotIf(t)
  let payload = data || {}
  if (payload && typeof payload === 'object' && 'data' in payload && Object.keys(payload).length === 1) {
    payload = payload.data || {}
  }
  const row = toRow(t, payload)
  const cols = Object.keys(row)
  if (!cols.length) return 0
  const res = await db.from(t).where('id', id).update(row)
  return res
}

/**
 * 解析 actor → users 行。
 */
function actorColumn(actor: unknown): { col: string; val: any } {
  if (typeof actor === 'number' && Number.isFinite(actor)) return { col: 'id', val: actor }
  if (typeof actor === 'string' && actor !== '' && /^\d+$/.test(actor)) return { col: 'id', val: Number(actor) }
  return { col: 'openid', val: actor }
}

/**
 * 该微信在某租户的 **active 席位行**（members.id 域）；无席位返回 null。
 * 口径与 HTTP 中间件 `auth_extract_middleware.ts::seatOfOpenid` 同源：按 id 升序取首个 active 行。
 */
async function activeSeatOfOpenid(openid: string | null | undefined): Promise<any | null> {
  if (!openid) return null
  const seat = await db
    .from('members')
    .where('openid', openid)
    .where('status', 'active')
    .orderBy('id', 'asc')
    .first()
  return seat ?? null
}

/**
 * 解析 actor → 身份行。
 *
 * 【身份域归一（2026-11-07 补齐，与 HTTP 路径同口径）】
 * 本桥是**进程内直调**：不过 router ⇒ `auth_extract_middleware` 天然不执行 ⇒ 身份只能在这里注入。
 * 归一口径必须与中间件一致：该微信有 active 席位时，`auth_user` 一律取**席位行**
 * （`Members` 是 `CtxAuthUser` 的结构超集：nickname／display_name／avatar_url／phone／theme
 * 同名列俱在，读侧零破损）；无席位（纯 C 端用户）才保持 Users 行。
 *
 * 为什么必须归一：业务人员列（assignee_id／creator_id／submitted_by…）的取值域是 **members.id**，
 * 而未归一时直调路径的 `actor.id` 停在 **users.id** ⇒ 「无权查看该任务」「存在非本店成员，
 * 无法指派」等判定全错（实测 MP 桥整片红：360 例挂在这条上）。
 */
export async function resolveActor(actor: unknown): Promise<any | null> {
  if (actor === null || actor === undefined || actor === '') return null
  const { col, val } = actorColumn(actor)
  const row = await db.from('users').where(col, val).first()
  if (!row) return null

  const seat = await activeSeatOfOpenid(row.openid)
  if (seat) {
    const full = {
      id: seat.id,
      openid: seat.openid,
      status: seat.status,
      team_id: seat.team_id,
      role_id: seat.role_id,
      nickname: seat.nickname,
      display_name: seat.display_name,
      avatar_url: seat.avatar_url,
      phone: seat.phone,
      theme: seat.theme,
      created_at: seat.created_at,
      last_login_at: seat.last_login_at,
    }
    full.save = async () => {
      const upd: Record<string, unknown> = {}
      for (const k of ['openid', 'status', 'nickname', 'display_name', 'avatar_url', 'phone', 'theme']) {
        if (full[k] !== undefined) upd[k] = full[k]
      }
      await db.from('members').where('id', full.id).update(upd)
    }
    return full
  }

  const full = {
    id: row.id,
    openid: row.openid,
    status: row.status,
    primary_team_id: row.primary_team_id,
    nickname: row.nickname,
    display_name: row.display_name,
    avatar_url: row.avatar_url,
    phone: row.phone,
    theme: row.theme,
    created_at: row.created_at,
    last_login_at: row.last_login_at,
  }
  full.save = async () => {
    const upd: Record<string, unknown> = {}
    for (const k of ['openid', 'status', 'primary_team_id', 'nickname', 'display_name', 'avatar_url', 'phone', 'theme']) {
      if (full[k] !== undefined) upd[k] = full[k]
    }
    await db.from('users').where('id', full.id).update(upd)
  }
  return full
}

/** 构造 fake ctx：直调时不过 router，auth_extract_middleware 天然不执行，身份直接注入。 */
export function makeFakeCtx(body: any, authUser: any) {
  let statusCode = 200
  let payload: any = null
  const ser = (v: any): any => {
    if (v === null || v === undefined) return v
    try {
      const s = JSON.stringify(v)
      return s === undefined ? v : JSON.parse(s)
    } catch {
      return v
    }
  }
  const ctx: any = {
    request: {
      body_: body,
      _body: body,
      body: () => body,
      request: { method: 'POST', headers: { 'content-type': 'application/json' } },
      header: () => undefined,
    },
    params: {},
    state: {},
    auth_user: authUser,
    response: {
      status(c: number) { statusCode = c; return this },
      send(v: any) { payload = ser(v); return this },
      json(v: any) { payload = ser(v); return this },
    },
  }
  ctx.__result = () => ({ statusCode, payload })
  return ctx
}

/**
 * 进程内直调 ApiController.handle()，返回 {code,msg,data} 信封。
 *
 * 请求腿拆段（观测面·第十五批）：`invoke` 位在全腿是第二大头（37 支采样合计
 * 而此前只有一条总账读数，「能不能动、动哪段」无法立项。本批把它拆成两腿一并落账：
 *   · `invoke.actor` ＝身份腿（`resolveActor` 那枚按 openid/id 的 `users` 唯一索引查询）
 *   · `invoke.handle` ＝控制器腿（注册表解析＋鉴权链＋handler）
 * 单档实测（`page-driven-workbench`，串行、n=1206 枚请求）＝身份腿 7.1%、控制器腿 92.4%；
 * 控制器腿里 **84% 是 SQL 执行时间**（`MP_DB_STAT=1` 时读到的请求段语句数＝**16.5 枚/请求**、
 * 均次 0.67ms），JS 侧只占 2.6ms/枚。读数全文见 `docs/方案/2026-10-02-门禁与测试体系效率审计.md` §二十五。
 *
 * 体例与 `truncateAll` 的分段计时同形：`MP_COST_MARK` 在场才计时并落 `P` 行
 * （`brg:invoke.*` ＋按动作名的 `brg:act:<action>` 榜），未设时整段短路，判定与返回值一字不变。
 * `invoke.actorQuery` 只记次数（ms 恒 0）＝「这一枚请求真发了一次身份查询」的计数，
 * 用于把身份腿均次的分母钉在**查询枚数**上而不是请求枚数上（无身份请求不走查询）。
 * 语句级归属（`brg:db.*`／`brg:invoke.db*`）再要第二道闸 `MP_DB_STAT=1`，理由见文件头那段。
 */
export async function invoke(
  action: string,
  data: Record<string, any> = {},
  actor?: unknown,
  impersonateToken?: string,
): Promise<{ code: number; msg: string; data: any }> {
  const _tAll = process.hrtime.bigint()
  if (_dbStatEnabled) {
    _INV.calls += 1
    _INV.depth += 1
    // 栈顶归属的进出必须配对：push 在 try 之前、pop 在 finally，抛错的请求也不会留下悬空栈帧
    if (!_ACTQ[action]) _ACTQ[action] = { q: 0, n: 0 }
    _ACTQ[action].n += 1
    _ACT_STACK.push(action)
  }
  try {
    const _tActor = process.hrtime.bigint()
    const authUser = await resolveActor(actor)
    if (_bpEnabled) {
      _bpAdd('invoke.actor', _bpMs(_tActor))
      if (actor !== null && actor !== undefined && actor !== '') _bpAdd('invoke.actorQuery', 0)
    }
    const body = {
      action,
      data: data || {},
      impersonate_token: impersonateToken || undefined,
    }
    const ctx = makeFakeCtx(body, authUser)
    const _tHandle = process.hrtime.bigint()
    await handle(ctx)
    if (_bpEnabled) _bpAdd('invoke.handle', _bpMs(_tHandle))
    const result = ctx.__result().payload
    if (_bpEnabled) {
      _bpAdd('invoke.total', _bpMs(_tAll))
      // 按 action 名的请求榜（`brg:act:<action>`）：回答「这 1206 枚请求里哪几个 action 最贵」，
      // 用于把下钻从「档位」收到「动作」上。ms＝累计毫秒、n＝该动作在本进程的调用枚数。
      _bpAdd('act:' + action, _bpMs(_tAll))
    }
    return result
  } finally {
    if (_dbStatEnabled) {
      _INV.depth -= 1
      _ACT_STACK.pop()
    }
  }
}

/** 收尾：release Lucid 连接池，否则 node --test 进程跑完用例不退出。 */
export async function shutdown(): Promise<void> {
  try { await (db as any).manager?.closeAll?.() } catch { /* 忽略 */ }
  try { await app?.terminate?.() } catch { /* 忽略 */ }
  // 清理 FakeApp 全局单例，让后续 Japa 测试 boot 真实 Ignitor
  try {
    const { setApp } = await import('@adonisjs/core/services/app')
    setApp(null)
  } catch { /* 忽略 */ }
}

export const __db = db