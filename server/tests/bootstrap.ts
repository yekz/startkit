// tests/bootstrap.ts
// spawn 独立 server 进程，全局只启一次，所有测试共享
//
// 【MySQL 迁移 】全量切 MySQL，D-13 彻底去 SQLite。
// 【L1 唯一化 】按运行实例唯一化库名/端口：
//   - DB = test_japa_<8位hex>（每进程独立，并发运行实例互不踩）
//   - PORT = getFreePort() 分配 + spawn 处 EADDRINUSE 有界重试（SERVER_JAPA_PORT 可显式覆盖）
//   - 注册表 = test_run_registry.test_runs（run log，不清条目；字段含 db_cleaned 标记）
//   - 孤儿库回收：SHOW DATABASES 粗筛后**先按 canon.d/test-infra.yaml 的库名前缀白名单**收候选，
//     再对每个库查注册表 → 归属进程身份可证仍活→跳过；
//     证明原进程已不在→DROP + 标记 db_cleaned；身份无法验证（无签名/探针不可用）→按活处理不删。
//     默认只清**本 worktree 登记**的库（跨库须显式 ORPHAN_GC_CROSS_DB=1，OD-07-C）；
//     死服务回收同理改「正面指认」（OD-07-A），不再拿「证不出活」当「证得出死」。
//     不再每轮起跑都做（按 orphanGcDue 间隔节流，显式回收＝ORPHAN_GC=force），且判死的库也要
//     先过建库年龄门才收（P4③，见 ③.2）
//   - 模板库 app_template 的构建/重建套跨进程文件锁（withTemplateLock），并发会话不再互踩半成品
//   - 建库前对账 canon ↔ 源库 app ↔ 模板库（表清单 + 列清单），缺口点名到 table.column
//   - 套件起跑前探并发会话 / bin/server.ts 实例，打可诊断横幅（默认警告续跑，SUITE_ISOLATION_STRICT=1 才拦）
//   - exit hook：DROP 当前库 + 标记 db_cleaned=TRUE + UPDATE end_at
//
import 'dotenv/config'
import { spawn } from 'node:child_process'
import os from 'node:os'
import { readFileSync } from 'node:fs'
import { loadPressureRatio, timeoutMultiplier } from './load_timeout.js'
import http from 'node:http'
import { fileURLToPath } from 'node:url'
import { setTimeout } from 'node:timers/promises'
import {
  getFreePort, generateTestDbName, CANON_TEMPLATE_SCHEMA,
  classifyRegistration, snapshotProcesses, runIdentity, withTemplateLock,
  verifySchemaAgainstCanon, detectConcurrentSuites, formatConcurrencyBanner,
  freshBuildTestDb, orphanGcDue, orphanGcMark,
  readTestDbPrefixes, isOwnTestDbName, orphanCrossDbAllowed, ownServerProcSig,
} from './helpers.js'

// E-17：测试强制走降级登录（code 即 openid），绝不真调微信 code2session
process.env.WECHAT_MOCK = '1'

// `teams` 进程内 TTL 快照（效率审计 §三十二·候选丁乙）在测试环境默认关停。
// 判据口＝`app/services/lib/team-snapshot.ts::snapshotDisabled`；旗标只认 `'0'`。
// 为什么必须关：spec 进程与 spawn 出的 server 子进程**各持一枚袋**，而用例播种走
// `TeamFactory.create()` 直写库、不经过 `TeamsController` 的失效点 ⇒ 起服在先、建店在后，
// 两侧袋里都没有本用例新建的店，TTL 30 s 内可见店判据成片返回「暂无可见店铺」。
// 这与上方限流桶同族＝「测试环境跨进程直写库」的固有失真，不是代码缺陷：生产侧的店写入口全在
// 失效点名册的八枚 action 里，册外只剩两枚 cron 任务写 `remind_log`（不在快照五列内）。
// 快照本体仍被两轨覆盖，不因这行变成无测状态：
//   · `tests/team_snapshot_ttl.spec.ts` 自己 `delete` 该旗标，钉袋语义／五出口与旧 SQL 等价／事务绕袋；
//   · 小程序桥 `page-driven-workbench` 开袋腿（`TEAM_SNAPSHOT` 未设）73 passed。
// 需要开袋跑全量时显式 `TEAM_SNAPSHOT=1 npm run test`（逐点现查形状＝本行落地前的行为）。
process.env.TEAM_SNAPSHOT ??= '0'

// ==== ① 运行实例唯一库名 ====
// pre-commit 并行块传 _RUN_ID（8位hex），让测试库名与日志名同 seed；
// 直接跑 Japa（无 pre-commit）时 fallback 到 generateTestDbName()
const _runId = process.env._RUN_ID?.trim()
process.env.DB_DATABASE = _runId ? `test_japa_${_runId}` : generateTestDbName()
process.env.NODE_ENV = 'test'
const DB_NAME = process.env.DB_DATABASE

// DB 连接参数
const DB_HOST = process.env.DB_HOST!
const DB_PORT = Number(process.env.DB_PORT!)
const DB_USER = process.env.DB_USER!
const DB_PASS = process.env.DB_PASSWORD!

// ==== ② 动态端口：分配 → 校验 → 真实 bind 处 EADDRINUSE 有界重试 ====
// getFreePort() 探测到的是「此刻空闲」的号，释放到 server 真正 bind 之间仍可被并发进程抢占
// （这是 TOCTOU 窗口，无法靠探测消除——测试需要事先拿到端口，故不能直接 bind 0）。
// 基座的做法是 allocate-then-verify：把端口下发给 spawn，子进程在真实 bind 处撞 EADDRINUSE
// 就换一个候选端口重试（JAPA_PORT_ATTEMPTS，默认 3；每次重试带随机抖动并回写注册表 port）。
// SERVER_JAPA_PORT 显式指定时不重试（那是调用方钉死的端口，撞了就如实报错）。
const _PORT_ATTEMPTS = Number(process.env.JAPA_PORT_ATTEMPTS ?? 3)
const _PINNED_PORT = process.env.SERVER_JAPA_PORT ? parseInt(process.env.SERVER_JAPA_PORT, 10) : null
let PORT = _PINNED_PORT ?? await getFreePort()
export let BASE_URL = `http://127.0.0.1:${PORT}`

const fromUrl = (u: URL) => fileURLToPath(u)
let serverProc: any = null
/** 子进程 stderr 尾部缓冲：真实 bind 失败（EADDRINUSE）由服务端写 stderr，父进程只能从这里取证 */
/** server 是否已就绪（就绪后的退出属正常收尾，不再当作启动失败） */
// 这两枚声明落在 ② 段而非起服段：③′ 把起服腿提到建库腿之前起跑，而 `let` 没有变量提升，
// 晚声明会在 kick 时撞 TDZ（ReferenceError）。
let _serverStderrTail = ''
let _serverReady = false
/** 就绪轮询步长（④）：阶梯退避 15/25/40/60 ms 后封顶 100 ms。声明在 ② 段，同 `_serverStderrTail` 的理由（`const` 无提升，kick 会撞 TDZ）。 */
const _HEALTH_STEPS_MS = [15, 25, 40, 60, 100]
/**
 * health 窗口的空载基值（ms）＝P1-20 定的 60s；自适应只在这个基值上乘负载倍率。
 * 声明落在 ② 段而不是 `waitForHealth` 旁边，理由同 `_HEALTH_STEPS_MS`：③′ 把起服腿提到
 * 建库腿之前 kick，`waitForHealth(timeoutMs = resolveHealthTimeout())` 的默认参数在那一刻求值，
 * 而 `const` 没有变量提升 ⇒ 晚声明必撞 TDZ（实测 `ReferenceError: Cannot access
 * 'HEALTH_TIMEOUT_BASE_MS' before initialization`，整片零计数）。
 */
const HEALTH_TIMEOUT_BASE_MS = 60_000

// ==== ③ 注册表（run log，不清条目，含 db_cleaned 标记） ====
const _REG_DB = 'test_run_registry'
const _REG_TABLE = 'test_runs'
const _SUITE = 'japa'
const _ENV = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : process.env.WSL_DISTRO_NAME ? 'wsl' : 'linux'

const mysql = (await import('mysql2/promise')).default
const _regConn = await mysql.createConnection({
  host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASS, multipleStatements: true,
})

// 确保注册表库+表存在
await _regConn.query(`CREATE DATABASE IF NOT EXISTS \`${_REG_DB}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`)
await _regConn.query(`
  CREATE TABLE IF NOT EXISTS \`${_REG_DB}\`.\`${_REG_TABLE}\` (
    id          BIGINT AUTO_INCREMENT PRIMARY KEY,
    pid         INT NOT NULL,
    suite       VARCHAR(32) NOT NULL,        -- 'japa' | 'pytest' | 'miniprogram'
    env         VARCHAR(16) NOT NULL,        -- 'windows' | 'macos' | 'wsl' | 'linux'
    db_name     VARCHAR(64),                 -- 测试库名（Japa 有，pytest/miniprogram 可能无）
    db_cleaned  BOOLEAN DEFAULT FALSE,       -- db_name 是否已被 DROP 清理
    port        INT,                          -- 本次运行 server 监听端口
    server_pid  INT,                          -- spawn 的 server 进程 pid（回收死服务用）
    start_at    BIGINT NOT NULL,             -- 启动毫秒时间戳
    end_at      BIGINT,                      -- 结束毫秒时间戳
    duration_ms BIGINT,                      -- = end_at - start_at
    passed      INT,
    failed      INT,
    skipped     INT,
    errors      TEXT,                        -- 关键错误摘要（Japa runner / pytest stdout 提取）
    exit_code   INT,
    log_path    VARCHAR(256),                -- 完整 stdout+stderr 日志文件路径（pre-commit 后台重定向落盘）
    proc_sig    VARCHAR(128),                -- 登记时的命令行特征串（复核 pid 是不是当初那个进程）
    host_id     VARCHAR(128),                -- 登记时的主机名（跨机器共用同一 MySQL 时 pid 表无意义）
    worktree    VARCHAR(256),                -- 登记时所在工作树路径（并发假红横幅指名抢跑者来自哪份代码）
    UNIQUE KEY uniq_pid_suite (pid, suite),
    INDEX idx_start (start_at),
    INDEX idx_db (db_name)
  ) ENGINE=InnoDB
`)

// 幂等加列（兼容旧版 test_runs 表已存在的情况）
try {
  await _regConn.query(`ALTER TABLE \`${_REG_DB}\`.\`${_REG_TABLE}\` ADD COLUMN log_path VARCHAR(256) AFTER exit_code`)
} catch { /* 列已存在或其他无害错误 */ }
try {
  await _regConn.query(`ALTER TABLE \`${_REG_DB}\`.\`${_REG_TABLE}\` ADD COLUMN port INT AFTER db_cleaned`)
} catch { /* 列已存在或其他无害错误 */ }
try {
  await _regConn.query(`ALTER TABLE \`${_REG_DB}\`.\`${_REG_TABLE}\` ADD COLUMN server_pid INT AFTER port`)
} catch { /* 列已存在或其他无害错误 */ }
try {
  await _regConn.query(`ALTER TABLE \`${_REG_DB}\`.\`${_REG_TABLE}\` ADD COLUMN proc_sig VARCHAR(128) AFTER log_path`)
} catch { /* 列已存在或其他无害错误 */ }
try {
  await _regConn.query(`ALTER TABLE \`${_REG_DB}\`.\`${_REG_TABLE}\` ADD COLUMN host_id VARCHAR(128) AFTER proc_sig`)
} catch { /* 列已存在或其他无害错误 */ }
try {
  await _regConn.query(`ALTER TABLE \`${_REG_DB}\`.\`${_REG_TABLE}\` ADD COLUMN worktree VARCHAR(256) AFTER host_id`)
} catch { /* 列已存在或其他无害错误 */ }

// ==== ③.1 先写自己的 run 条目（必须先写，否则并发启动时会被误判孤儿） ====
// proc_sig/host_id/worktree 是后续「身份复核」的比对基线：登记时就写下本次运行的命令行特征串，
// 之后清理孤儿库时才能区分「pid 还在但号已被复用」与「pid 还在＝本会话仍活」。
const _IDENT = runIdentity('run_japa.ts')
process.env._REG_START_AT = String(Date.now())
await _regConn.query(
  `INSERT INTO \`${_REG_DB}\`.\`${_REG_TABLE}\` (pid, suite, env, db_name, port, start_at, proc_sig, host_id, worktree)
   VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
   ON DUPLICATE KEY UPDATE db_name=VALUES(db_name), start_at=VALUES(start_at),
                           proc_sig=VALUES(proc_sig), host_id=VALUES(host_id), worktree=VALUES(worktree),
                           end_at=NULL, duration_ms=NULL, db_cleaned=FALSE,
                           passed=NULL, failed=NULL, skipped=NULL, errors=NULL, exit_code=NULL`,
  [process.pid, _SUITE, _ENV, DB_NAME, PORT, Date.now(), _IDENT.token, _IDENT.host, _IDENT.worktree],
)

// ==== ③.2 清孤儿库（身份可证才删）====
// 是否扫库由 orphanGcDue() 按间隔节流（P4③，显式回收＝ORPHAN_GC=force）；
// 任何 DROP 候选（含判死的）都要过 _ORPHAN_GRACE_MS 年龄门。
// 逐个现存 test_* 库回查注册表，判据是「能否**正面证明**归属进程已经不在了」：
//   · 有登记行 + classifyRegistration=DEAD → DROP + 标记 db_cleaned
//     （DEAD 有两种证据：pid 不在进程表；或 pid 在但命令行与登记时的 proc_sig 不符＝号已被复用）
//   · LIVE（pid 存活且签名相符）→ 跳过：那是并发会话正在用的库
//   · UNVERIFIED（探针不可用 / 旧行无 proc_sig / 平台过滤快照查不到该 pid）→ **按 LIVE 处理**，
//     绝不 DROP 一个无法证明已被抛弃的库
//   · 无登记行：先给 ORPHAN_GRACE_MS 建库宽限（并发侧「先登记后建库」之外的窗口），
//     宽限期外的才当孤儿
//   · 登记行的 host_id 不是本机：本机 pid 表对它毫无意义 → 同样保留（远端会话正在用的库）
// 自己的条目已在注册表（③.1），不会被误判。
//
// OD-07（，第四期技术债）在此之上再加三道闸，判据单源＝helpers.ts §C3：
//   B 候选面先过 canon.d/test-infra.yaml 的前缀白名单（旧写法只靠 SQL 的 `test\_%` 模式，
//     同一实例上别人项目的 `test_foo` 也在候选里）；DROP 前再断言一次，作最后一道。
//   C 默认只清**本 worktree 登记**的库：无登记行、或 worktree 与本次不同者一律保留，
//     要跨库收必须显式 ORPHAN_GC_CROSS_DB=1。
//   A 死服务回收改「正面指认」：旧写法 `!== 'LIVE'` 把 UNVERIFIED 也算可杀 ⇒ pid 复用即
//     SIGKILL 本机同号的无关进程。现要求该 pid 的命令行含该登记行 worktree 的 bin/server.ts。
const _ORPHAN_GRACE_MS = Number(process.env.ORPHAN_GRACE_MS ?? 120_000)
// P4③：扫库不再每轮起跑都做。代价面＝SHOW DATABASES 全库扫描 + 每个 test_* 库一次注册表回查
// + 一次进程快照；风险面＝每次都撞一次「别人刚建库还没登记」的并发窗口。按间隔节流（默认 6h），
// 立刻回收用显式入口 ORPHAN_GC=force（never 则一律不做）。
const _gc = orphanGcDue()
if (!_gc.due) console.log(`[bootstrap] 🧹 本轮跳过孤儿库回收：${_gc.reason}`)
else try {
  const [rows] = (await _regConn.query("SHOW DATABASES LIKE 'test\\_%'")) as unknown as [any[], unknown]
  // OD-07-B：SQL 的 `test\_%` 只是粗筛，真正的候选面由 canon 前缀白名单决定
  const _prefixes = readTestDbPrefixes()
  const _all = rows.map(r => Object.values(r)[0] as string)
  const _foreign = _all.filter((n) => !isOwnTestDbName(n, _prefixes))
  if (_foreign.length) {
    console.log(`[bootstrap] 🟡 候选面按 canon.d/test-infra.yaml 前缀白名单排除 ${_foreign.length} 个非本仓库：${_foreign.join(', ')}`)
  }
  const existing = _all.filter((n) => isOwnTestDbName(n, _prefixes))
  // OD-07-C：跨 worktree 回收开关（默认关＝只清本 worktree 登记的孤儿）
  const _cross = orphanCrossDbAllowed()
  // 一次查询取各 test_* 库的建库时间（判「刚建、可能还没来得及登记」的宽限期用）
  const createdMs = new Map<string, number>()
  try {
    const [ct] = await _regConn.query(
      `SELECT TABLE_SCHEMA, MAX(CREATE_TIME) AS c FROM information_schema.TABLES
        WHERE TABLE_SCHEMA LIKE 'test\\_%' GROUP BY TABLE_SCHEMA`,
    )
    for (const r of ct as any[]) {
      const raw = r.c instanceof Date ? r.c : new Date(String(r.c ?? '').replace(' ', 'T'))
      const ms = Number(raw?.getTime?.() ?? NaN)
      if (Number.isFinite(ms)) createdMs.set(String(r.TABLE_SCHEMA), ms)
    }
  } catch { /* 拿不到建库时间 → 宽限期判据失效，按无宽限处理（等同旧行为） */ }
  const snap = snapshotProcesses()
  // 建库年龄（拿不到建库时间＝+Infinity，等同旧行为：不设年龄门）
  const _bornAgo = (db: string) => {
    const born = createdMs.get(db)
    return born === undefined ? Number.POSITIVE_INFINITY : Date.now() - born
  }
  const _toDrop: string[] = []
  const _keptAlive: string[] = []
  const _keptUnverifiable: string[] = []
  for (const db of existing) {
    if (db === DB_NAME) continue
    const [regs] = await _regConn.query<any[]>(
      `SELECT pid, proc_sig, host_id, worktree FROM \`${_REG_DB}\`.\`${_REG_TABLE}\`
        WHERE db_name = ? ORDER BY start_at DESC LIMIT 1`, [db],
    )
    const reg = (regs as any[])[0]
    if (!reg) {
      // OD-07-C：无登记行＝无从判断这库是谁建的 ⇒ 默认不收，显式开关才走宽限期判据
      if (!_cross.allowed) {
        _keptUnverifiable.push(`${db}（无登记行，${_cross.reason}）`)
      } else if (_bornAgo(db) < _ORPHAN_GRACE_MS) {
        _keptUnverifiable.push(`${db}（建库 ${Math.round(_bornAgo(db) / 1000)}s 前，登记窗口内）`)
      } else {
        _toDrop.push(db) // 无登记行且过了宽限期 → 孤儿
      }
    } else if (reg.host_id && reg.host_id !== _IDENT.host) {
      // 别的机器写的登记行：本机 pid 表对它毫无意义，既不判活也不判死（fail-closed 保留）
      _keptUnverifiable.push(`${db}（pid=${reg.pid} 属远端主机 ${reg.host_id}）`)
    } else if (!_cross.allowed && (reg.worktree || '') !== _IDENT.worktree) {
      // OD-07-C：登记在另一 worktree（含旧行 worktree 为空）⇒ 不属「本仓这一侧」，默认不收
      _keptUnverifiable.push(
        `${db}（登记 worktree=${reg.worktree || '空'} ≠ 本 worktree，${_cross.reason}）`,
      )
    } else {
      const verdict = classifyRegistration(Number(reg.pid), reg.proc_sig, snap, process.pid)
      if (verdict === 'DEAD') {
        // 判死也要过年龄门（P4③）：宽限期原先只护住「无登记行」那一类，而收错库的代价
        // （别人正在跑的会话突然 Unknown database，红点长得像代码回归）远大于晚一轮再收。
        if (_bornAgo(db) < _ORPHAN_GRACE_MS) {
          _keptUnverifiable.push(`${db}（判死但建库不足 ${Math.round(_ORPHAN_GRACE_MS / 1000)}s，本轮不收）`)
        } else _toDrop.push(db)
      }
      else if (verdict === 'LIVE') _keptAlive.push(db)
      else _keptUnverifiable.push(`${db}（pid=${reg.pid} 身份无法验证）`)
    }
  }
  if (_keptUnverifiable.length > 0) {
    console.log(`[bootstrap] 🟡 按 fail-closed 保留 ${_keptUnverifiable.length} 个无法证明已废弃的 test_* 库：${_keptUnverifiable.join(', ')}`)
  }
  if (_toDrop.length > 0) {
    for (const db of _toDrop) {
      // OD-07-B：DROP 前再断言一次白名单（候选面已过滤过，这一道防的是将来把过滤改坏）
      if (!isOwnTestDbName(db, _prefixes)) {
        console.warn(`[bootstrap] 🛑 拒绝 DROP ${db}：不在 canon.d/test-infra.yaml 的前缀白名单内`)
        continue
      }
      await _regConn.query(`DROP DATABASE IF EXISTS \`${db}\``).catch(() => {})
      // 回收死服务：该测试库的归属进程已被证明不在，若其 spawn 的 server 子进程仍残留则一并 kill
      const [regs] = await _regConn.query<any[]>(
        `SELECT server_pid, pid, host_id, worktree FROM \`${_REG_DB}\`.\`${_REG_TABLE}\` WHERE db_name = ? ORDER BY start_at DESC LIMIT 1`, [db],
      )
      const row = (regs as any[])[0]
      // OD-07-A：只杀「正面指认为该登记行 worktree 的 bin/server.ts」的 pid。旧写法
      // `classifyRegistration(spid, null, snap) !== 'LIVE'` 在无签名时返回 UNVERIFIED，
      // 而 UNVERIFIED 也被当成可杀 ⇒ pid 一复用就 SIGKILL 本机同号的无关进程。
      // 现在的取舍写明白：证不出来就不杀 ⇒ 最坏是该 server 残留（并发探测横幅会点名），
      // 不再拿「误杀别人」换「少留一个孤儿进程」。
      const spid = Number(row?.server_pid ?? 0)
      const sig = ownServerProcSig(row?.worktree)
      const remote = !!row?.host_id && row.host_id !== _IDENT.host
      if (spid && spid !== process.pid && !remote && sig
        && classifyRegistration(spid, sig, snap) === 'LIVE') {
        try { process.kill(spid, 'SIGKILL'); console.log(`[bootstrap] 回收死服务 pid=${spid} (对应库 ${db})`) } catch { /* 已退出或无权 */ }
      } else if (spid) {
        console.log(
          `[bootstrap] 🟡 未回收 server pid=${spid}（库 ${db}）：` +
          (remote ? `登记属远端主机 ${row.host_id}`
            : sig ? '身份未获正面证明（该 pid 的命令行不含该 worktree 的 bin/server.ts）'
              : '登记行无 worktree，签名无从构造') +
          '——fail-closed 不发 SIGKILL',
        )
      }
      await _regConn.query(
        `UPDATE \`${_REG_DB}\`.\`${_REG_TABLE}\` SET db_cleaned = TRUE WHERE db_name = ?`, [db],
      ).catch(() => {})
    }
    console.log(`[bootstrap] 启动清理孤儿 test_japa_*: ${_toDrop.join(', ')}`)
  }
  orphanGcMark() // 扫过就落戳（一个都没删也算），间隔内的后续会话不再重复付这次扫库代价
} catch (e) {
  // 不静默：canon 前缀读不到 / 探针异常都汇到这里，整轮回收按不执行处理（fail-closed）
  console.warn('[bootstrap] ⚠️ 孤儿库回收未完成（不阻塞本轮测试）：', (e as Error).message)
}

// ==== ③.3 并发会话 / server 实例探测（假红可诊断化）====
// 「单跑绿、合跑红」两类假红的成因都在同机争用：并发套件互删测试库，
// 或另一 worktree 的 `bin/server.ts --watch` 开发实例连同一台 MySQL（它不在注册表里，
// 只有进程表能看见）。起跑前把抢跑者点名打印，省掉靠人工记忆排查这一环。
// 默认 = 警告并继续跑（老板并行开会话是正常工况）；SUITE_ISOLATION_STRICT=1 才直接失败。
try {
  const _concurrency = await detectConcurrentSuites(_regConn, { selfPid: process.pid })
  if (_concurrency.competitors.length > 0 || _concurrency.devServers.length > 0) {
    const banner = formatConcurrencyBanner(_concurrency)
    console.warn(banner)
    if (process.env.SUITE_ISOLATION_STRICT === '1') {
      throw new Error('SUITE_ISOLATION_STRICT=1：检出并发套件 / server 实例（详见上方 [并发探测] 横幅），本轮套件按失败处理')
    }
  }
} catch (e) {
  if ((e as Error).message?.startsWith('SUITE_ISOLATION_STRICT')) throw e
  console.warn('[bootstrap] ⚠️ 并发探测未完成（不影响本轮测试）：', (e as Error).message)
}

// ==== ③.4 错峰预检（把「等机器空下来再跑」写成起跑前的一次读数判定）====
// 同机争用是全量墙钟里最贵的一项：注册表里同一棵树的 min/p50/max 差远大于任何单点代码优化。
// 光靠口头纪律不执法，所以这里按 `os.loadavg` 的 1 分钟值对核数做一次判定：
//   · 压力比 ≥ 1（runnable 队列已超过核数）＝本轮墙钟不可与空载档对比，横幅点名读数；
//   · `LOAD_STRICT=1` ＝直接把本轮判成失败（门禁想在超载窗口拒跑时用）；
//   · 默认＝警告并继续（并行开会话是正常工况，与并发探测同一口径）。
// 压力比的算法单源＝`load_timeout.loadPressureRatio`（用例超时的放宽走同一个读数，禁两处各算）。
{
  const cores = os.availableParallelism?.() ?? os.cpus().length
  const load1 = os.loadavg()[0]
  const ratio = loadPressureRatio(load1!, cores)
  if (ratio >= 1) {
    const line =
      `[bootstrap] ⏳ 错峰预检：1 分钟负载 ${load1!.toFixed(2)}／${cores} 核＝压力比 ${ratio.toFixed(2)}。` +
      '本轮墙钟含同机争用税，不可与空载档对比（判回归请看各片计数与 rc，不看秒数）'
    console.warn(line)
    if (process.env.LOAD_STRICT === '1') {
      throw new Error(`LOAD_STRICT=1：${line}——按严格模式判成本轮失败`)
    }
  }
}

// ==== ③′ 起服腿与建库腿并行（③）====
// server boot（实测 1.33 s）与测试库克隆（② 之后 0.48 s）互不依赖：AdonisJS 的连接池在**首次查询**
// 时才建，boot 全程不碰库（实测：库缺失时照样 bind 并回 /health=503，建库后 10 ms 转 200）。
// 旧写法把两腿串成 1.8 s 顺序墙钟，本段把 boot 藏进建库的墙钟里。
// 不变式：spec 侧任何请求之前，建库腿（含共享基线快照、限流豁免写入）已 await 完——由 ⑤ 段之前的
// `await _serverBoot` 收口保证（收口点排在两腿之后，谁先跑完都不影响放行时机）。
// 端口争用重试照旧：EADDRINUSE 判据取自子进程退出码与 stderr，与本腿是否并行无关。
// 失败不外溢：kick 的 reject 先落进 `_serverBootError`，避免建库腿抛错时这条 promise 变成
// unhandled rejection（那会让进程以另一种形态崩，归因更难）。
let _serverBootError: unknown = null
// 对照口：EARLY_SPAWN=0 回到「先建库再起服」的串行顺序（判性能回归时用它做同树 A/B）。
const _earlySpawn = (process.env.EARLY_SPAWN ?? '1') !== '0'
const _serverBoot = _earlySpawn
  ? startServerWithPortRetry().catch((err) => { _serverBootError = err })
  : null

// ==== ④ 模板库克隆（CREATE TABLE LIKE）替代 migration:fresh + seed（23.7s → 1.6s，14.8x 加速）====
// 详见：server/database/seeder_lib/template_schema.ts
//
// 建库前后三道对账（全部只读、各一次 information_schema 查询）：
//   ④-a canon ↔ 源库：源库缺 canon 的表/列 → 大声点名并**不走模板路径**（重建只会把缺口复制进
//       每个测试库；缺口在源库，修法是 `cd server && npm run migration:run`）
//   ④-c 模板库 ↔ 本次测试库：外键数量少于模板库 → 大声点名（clone 用 CREATE TABLE LIKE 不带外键，
//       外键靠 syncForeignKeys 补；该函数逐表告警不阻断，缺外键的测试库会放行脏数据）
// 整个「确保模板存在且最新 + 克隆」窗口套 withTemplateLock（①）：并发会话等锁，不再同时
// DROP/CREATE 同一个全局模板库、也不会克隆到半成品模板。
const _DB_OPS = { host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASS }

/**
 * 传统建库（migration:fresh + 基线 seeder）：实现已收口到 helpers.ts 的 `freshBuildTestDb`，
 * 与小程序轨共用同一个回退口（两条轨各写一份建库＝漂移面； 效率审计 P4②）。
 */
const _fallbackFreshBuild = () => freshBuildTestDb(DB_NAME, _DB_OPS)

/**
 * 锁内复检：模板库**此刻**是否仍落后于源库（hash 指纹看不见的那部分缺口）。
 *
 * 为什么必须现查：进锁前算出的 force 是过期快照——A、B 同时判「模板落后」→ A 建完释放锁，
 * B 拿着 stale force=true 再做一次全量 DROP/CREATE，同一轮 N 个会话就串行重建 N 次。
 * 证不出来时按「仍落后」处理（宁可多重建一次，也不把源库缺口克隆进每个测试库）。
 */
async function _templateStillBehindSource(): Promise<boolean> {
  let conn
  try {
    conn = await mysql.createConnection({ host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASS })
    const audit = await verifySchemaAgainstCanon(conn)
    const behind = audit.templateMissingTables.length > 0
      || audit.templateMissingColumns.length > 0
      || audit.templateExtraTables.length > 0
    if (!behind) console.log('[bootstrap] 🔁 锁内复检：模板库已与源库一致（前序会话重建过），跳过 force rebuild')
    return behind
  } catch (e) {
    console.warn('[bootstrap] ⚠️ 锁内复检未完成，按原判据强制重建：', (e as Error).message)
    return true
  } finally {
    await conn?.end().catch(() => {})
  }
}

/** ④-a/b 对账结果：源库是否落后于 canon、模板库是否需要强制重建 */
let _forceTemplateRebuild = false
let _templateSourceBehindCanon = false
try {
  const _auditConn = await mysql.createConnection({
    host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASS,
  })
  let audit
  try {
    audit = await verifySchemaAgainstCanon(_auditConn)
  } finally {
    await _auditConn.end().catch(() => {})
  }
  _templateSourceBehindCanon = audit.sourceMissingTables.length > 0 || audit.sourceMissingColumns.length > 0
  _forceTemplateRebuild = audit.templateMissingTables.length > 0
    || audit.templateMissingColumns.length > 0
    || audit.templateExtraTables.length > 0
  if (_templateSourceBehindCanon) {
    const detail = [
      ...audit.sourceMissingTables.map((t) => `缺表 ${audit.sourceSchema}.${t}`),
      ...audit.sourceMissingColumns.map((c) => `缺列 ${audit.sourceSchema}.${c}`),
    ]
    console.error(
      '\n' + '┌─ [模式对账] ❌ 源库落后于 canon ─────────────────────────────────────\n' +
      detail.map((d) => `│  ${d}`).join('\n') + '\n' +
      `│  canon 定义共 ${audit.canonTables} 表（来源 canon.d/data*.collections.yaml 全部按份，含 xprj 域拆分份）\n` +
      `│  后果：模板库是从 ${audit.sourceSchema} 克隆的，缺口会固化进每一个测试库，\n` +
      `│        红点长得像代码回归。本轮**不走模板克隆**（重建只会复制缺口），\n` +
      `│        改走 migration:fresh 现场建库。\n` +
      `│  修法：cd server && npm run migration:run（补齐 ${audit.sourceSchema}），或确认 canon 与实际迁移谁为准。\n` +
      '└──────────────────────────────────────────────────────────────\n',
    )
    if (process.env.SCHEMA_GATE_STRICT === '1') {
      throw new Error(`SCHEMA_GATE_STRICT=1：源库 ${audit.sourceSchema} 落后于 canon（缺 ${audit.sourceMissingTables.length} 表 / ${audit.sourceMissingColumns.length} 列）`)
    }
  } else if (_forceTemplateRebuild) {
    console.warn(
      `[bootstrap] [模式对账] 模板库落后于源库：缺表 ${audit.templateMissingTables.length}、` +
      `缺列 ${audit.templateMissingColumns.length}、残留表 ${audit.templateExtraTables.length} → 进锁后复检决定是否重建`,
    )
  }
} catch (e) {
  if ((e as Error).message?.startsWith('SCHEMA_GATE_STRICT')) throw e
  console.warn('[bootstrap] ⚠️ canon/源库/模板库对账未完成（不阻断本轮，按 hash 判据走原路径）：', (e as Error).message)
}

if (_templateSourceBehindCanon) {
  // 源库落后 → 不把缺口再克隆一遍：跳过模板路径，当场走传统 migration:fresh 建库
  //   （回退口原先只挂在模板克隆的 catch 上，源库落后这条路径谁也没建库 → 整轮
  //     `Unknown database` 假红，症状长得像代码回归； 补齐。）
  console.warn('[bootstrap] ⚠️ 跳过模板克隆（源库缺口见上方 [模式对账] 横幅），本轮用 migration:fresh 现场建库')
  try {
    await _fallbackFreshBuild()
    console.log('[bootstrap] ✅ 现场建库成功（migration:fresh + 基线 seeder）')
  } catch (err2) {
    console.warn('[bootstrap] ❌ 现场建库也失败：', (err2 as Error).message)
  }
} else try {
  const { buildTemplateSchema, cloneFromTemplate } = await import('../database/seeder_lib/template_schema.js')
  const t0 = Date.now()
  // template-lock:begin —— withTemplateLock 临界区起点（静态标记见 tests/test_test_db_naming_convention.py §模板锁）
  const result = await withTemplateLock(async () => {
    //    force 判定挪进锁内现查（P4①）：锁外的 _forceTemplateRebuild 只是预热，并发会话排队进锁后
    //    前序可能已经重建完，拿过期 true 再建一次＝N 会话串行重建 N 次。false 时短路，不多花一次查询。
    const force = _forceTemplateRebuild && await _templateStillBehindSource()
    await buildTemplateSchema(force)
    // 2. 从模板克隆到当前测试库（含 KEEP_TABLES 基准数据）
    return await cloneFromTemplate(DB_NAME, { dropIfExists: true })
  })
  // template-lock:end —— 临界区终点
  console.log(`[bootstrap] 🚀 模板克隆 ${result.tables} 表: ${result.elapsed}ms (vs 传统 ~23.7s, 加速 ${(23700 / result.elapsed).toFixed(1)}x)`)
  console.log(`[bootstrap] 总初始化: ${Date.now() - t0}ms`)

  // ④-c 外键数量自校验：测试库外键少于模板库＝LIKE 后补外键那步没做完
  try {
    const _fkConn = await mysql.createConnection({
      host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASS,
    })
    let fk: any[]
    try {
      ;[fk] = (await _fkConn.query(
        `SELECT ? AS tgt, COUNT(*) AS n FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ?` +
        ` UNION ALL SELECT ?, COUNT(*) FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = ?`,
        [DB_NAME, DB_NAME, CANON_TEMPLATE_SCHEMA, CANON_TEMPLATE_SCHEMA],
      )) as unknown as [any[], unknown]
    } finally {
      await _fkConn.end().catch(() => {})
    }
    const testFk = Number(fk.find((r) => r.tgt === DB_NAME)?.n ?? -1)
    const tplFk = Number(fk.find((r) => r.tgt === CANON_TEMPLATE_SCHEMA)?.n ?? -1)
    if (testFk >= 0 && tplFk >= 0 && testFk < tplFk) {
      console.error(
        `\n┌─ [外键自校验] ❌ 测试库外键数 ${testFk} < 模板库 ${tplFk}：本轮测试库缺引用完整性，\n` +
        `│  脏夹具（不存在的 team_id / schema_id）不会被数据库拦下。原因见上方 syncForeignKeys 的\n` +
        `│  「⚠️ FK <表>」行（多为模板库重建被并发打断 / 表集合不一致）。修法：单跑一次让模板库重建，\n` +
        `│  或直接 DROP DATABASE ${CANON_TEMPLATE_SCHEMA} 后重跑。\n` +
        '└──────────────────────────────────────────────────────────────\n',
      )
      if (process.env.FK_GATE_STRICT === '1') {
        throw new Error(`FK_GATE_STRICT=1：测试库外键数 ${testFk} < 模板库 ${tplFk}`)
      }
    } else {
      console.log(`[bootstrap] 🔗 外键自校验通过：测试库 ${testFk} = 模板库 ${tplFk}`)
    }
  } catch (e) {
    if ((e as Error).message?.startsWith('FK_GATE_STRICT')) throw e
    console.warn('[bootstrap] ⚠️ 外键自校验未完成：', (e as Error).message)
  }
} catch (err) {
  if (process.env.FK_GATE_STRICT === '1' || process.env.SCHEMA_GATE_STRICT === '1') throw err
  console.warn('[bootstrap] ⚠️ 模板克隆失败，回退到传统 migration:fresh + seed：', (err as Error).message)
  // fallback（传统方式）
  try {
    await _fallbackFreshBuild()
    console.log('[bootstrap] ✅ 回退传统方式成功')
  } catch (err2) {
    console.warn('[bootstrap] ❌ 回退传统方式也失败：', (err2 as Error).message)
  }
}

// 任何 spec 破坏前（clone 或 fallback 两条建库路径都已落到原始基线）：
// 捕获跨 spec 共享表的原始基线快照，供 form 类 spec teardown 还原。
// 用 _regConn（server 级 mysql2 连接）读取，不经 Lucid——此刻 app 未 boot。
// 独立 try/catch：捕获失败绝不回累建库路径，最坏退化为「restore 变 no-op」= 旧行为。
// （见 tests/shared_baseline.ts；防 Windows 文件序把全表 delete 的 spec 排到 PunchService 前致假红）
try {
  const { teamSnapshot, SHARED_FORM_TABLES } = await import('./shared_baseline.js')
  const snap: Record<string, unknown[]> = {}
  for (const t of SHARED_FORM_TABLES) {
    const [rows] = await _regConn.query(`SELECT * FROM \`${DB_NAME}\`.\`${t}\``)
    snap[t] = rows as unknown[]
  }
  teamSnapshot(snap as unknown as Parameters<typeof teamSnapshot>[0])
  console.log(`[bootstrap] 📸 共享基线快照已捕获：${SHARED_FORM_TABLES.map((t) => `${t}=${snap[t]!.length}`).join(', ')}`)
} catch (err) {
  console.warn('[bootstrap] ⚠️ 共享基线快照捕获失败（restore 将为 no-op）：', (err as Error).message)
}

// ── 限流阈值的测试豁免（U-P0-09 / U-P2-20）─────────────────────────
// 为什么需要：`POST /api` 的粗桶按 **IP** 计数，而全量套件的上千次 /api 请求**全部来自 loopback
//   （127.0.0.1）**，60s 窗口内必然打爆生产阈值（canon 默认 300/分）→ 套件大面积 429 假失败。
//   这是「测试环境单一 IP」的固有失真，**不是代码缺陷**：生产每个客户端 IP 独立计数，不存在该问题。
// 处置：克隆完成后把两个限流键在**测试库**内抬高（仅测试库，模板库与生产库均不受影响）。
//   中间件仍真实执行（只是阈值宽松），故路由接线、桶命名、分档逻辑仍被集成用例覆盖；
//   阈值语义本身由 tests/api_rate_limit.spec.ts 的中间件单测（显式小 max）锁死。
// 注意：不写进 seeder —— 那是生产播种路径，塞测试专用值会污染生产库。
// 两个键必须抬成**互不相同的值**：若同值，响应头 `X-RateLimit-Limit` 无法指认是哪个桶写的，
//   「两条路径共桶」这条红线断言的判别力就只能落在 `remaining` 的算术上——它成立当且仅当
//   前序用例恰好在同一 60s 窗口内各贡献 1 次请求；窗口滚动即双向脆弱（坏实现可能通过、
//   好实现可能失败）。取不同值后 `limit` 头可唯一指认桶来源，断言由「推断」变「断言」。
//   （来源：冻结层 QA 审查报告 §5.3 缺口②。）
// AI 桶**刻意不在此列**：保留 canon 默认值，使集成层仍能真正跑到 429，钉住超限响应形态。
async function _relaxRateLimitsForTests() {
  const c = await mysql.createConnection({
    host: DB_HOST, port: DB_PORT, user: DB_USER, password: DB_PASS, database: DB_NAME,
  })
  const relaxed: Array<[string, string]> = [
    ['system.api_rate_limit_per_min', '1000000'],
    ['system.login_rate_limit_per_min', '900000'],
  ]
  for (const [k, v] of relaxed) {
    await c.query(
      'INSERT INTO global_config (`key`, `value`, `updated_by`, `updated_at`) VALUES (?, ?, NULL, NOW())'
      + ' ON DUPLICATE KEY UPDATE `value` = VALUES(`value`), `updated_at` = NOW()',
      [k, v],
    )
  }
  await c.end()
}
try {
  await _relaxRateLimitsForTests()
} catch (e) {
  console.warn('[bootstrap] ⚠️ 限流阈值测试豁免写入失败（套件可能因粗桶 429 假失败）：', (e as Error).message)
}

// ③′ 收口：起服腿此前与建库腿并行跑，这里等它落定（就绪判据见 waitForHealth 的注释）。
if (_serverBoot) {
  await _serverBoot
  if (_serverBootError !== null) throw _serverBootError
} else {
  await startServerWithPortRetry()
}

// P1-20：固定 20s 窗口偏紧——冷启动实测 14.8s（v24 干净环境），
// 而 pre-commit 并行块用的是 managed node v22 + 与 pytest 争抢 CPU，实测稳定超过 20s
// （japa_test_japa_2dfca39f.log 实证：模板克隆 3.9s 后仍超时，整个门禁被误判为「失败」）。
// 放宽默认到 60s（只影响「启动慢」的等待上限，真实启动失败仍会报错，只是晚 40s 判定）；
// 需要更快失败时可显式设 JAPA_HEALTH_TIMEOUT。
//
// 60s 这个**基值**保留，但默认值改为按负载自适应（与用例超时同一枚读数、
// 同一个函数族，单源＝`load_timeout.ts`，禁两处各算）。成因＝分片档 K 片各自建库，
// 门禁内实测 4 片 × 每片 4 条克隆连接同窗争一台 MySQL ⇒ 单片模板克隆 23.7s → 68s、
// 建库总初始化 153s，60s 窗口必然判「启动超时」，而 server 与库其实都活着、只是慢。
// 自适应后：空载压力比 0 ⇒ 倍率 1.0 ⇒ 仍是 60s（干净窗口零行为漂移）；机器被压满才放宽，
// 上界 4×＝240s（超上界即认为「真启动失败」而不是「机器忙」，照旧判红）。
// `JAPA_HEALTH_TIMEOUT` 显式给值时一律压过自适应（排障／取证要可复现）。
// ── 健康探测：**必须不走 undici 连接池**（C-3，实测根因）────────────
// 原实现用 `fetch(${BASE_URL}/health)`，undici 会把该连接留在全局连接池。bootstrap 之后
// Japa 还要加载 70+ 个 spec 文件（实测约 9s，事件循环被 tsx 转译占满），期间服务端
// keepAliveTimeout（Node 默认 5s）已把这条空闲 socket 关闭，而 undici 没机会处理 FIN
// → 首个业务请求（spec 的 login POST）写到这条已关闭的连接上，对端回 RST：
//   [diag] bootstrap ready 22:19:57.960 → 加载 ~9s → fetch#1 FAIL +7ms ECONNRESET
//   [diag] fetch#2 OK +30ms status=200（服务端全程健康、pid 存活、无 [server stderr]）
// undici **不重试非幂等请求** → 首个 group 的 Setup hook 整组中止。与具体 spec 无关
// （pre-commit 日志同一签名，当时命中首组 ApprovalCenter）。
// 修复：探测改走 node:http 且不复用连接（agent:false + Connection: close），
// 使 undici 连接池在加载期保持为空，首个业务请求自然新建连接。
function probeHealth(): Promise<number | null> {
  return new Promise((resolve) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: PORT,
        path: '/health',
        method: 'GET',
        agent: false,
        headers: { connection: 'close' },
      },
      (res) => {
        res.resume() // 排空响应体，避免 socket 悬挂
        resolve(res.statusCode ?? null)
      },
    )
    req.on('error', () => resolve(null))
    req.end()
  })
}

/**
 * 解析本轮生效的 health 窗口（ms）：基值（`HEALTH_TIMEOUT_BASE_MS`，声明在 ② 段）× 负载倍率
 * （单源＝`load_timeout.timeoutMultiplier`，上界 4×＝240s）。`JAPA_HEALTH_TIMEOUT` 给到正整数时
 * 一律压过自适应；给了非法值则忽略并回落自适应（旧写法 `Number(env ?? 60_000)` 遇非法值会得
 * NaN，判据 `elapsed >= NaN` 恒 false ⇒ 无限轮询、永不判超时，这里顺手封掉）。
 */
function resolveHealthTimeout(env: Record<string, string | undefined> = process.env): number {
  const pinned = Number(env.JAPA_HEALTH_TIMEOUT)
  if (Number.isFinite(pinned) && pinned > 0) return Math.floor(pinned)
  const cores = os.availableParallelism?.() ?? os.cpus().length
  const ratio = loadPressureRatio(os.loadavg()[0]!, cores)
  return Math.round(HEALTH_TIMEOUT_BASE_MS * timeoutMultiplier(ratio))
}

/**
 * 就绪门：两阶段判据（③）＋阶梯退避（④）。
 *
 * 为什么必须把「已 bind」与「已就绪」分开：本文件把起服腿提到建库腿之前并行跑（③），
 * 而 server 在测试库还不存在时照样 boot、bind 并应答 `/health`=503（实测：
 * 库缺失时稳定 503、进程存活；库一建好 10 ms 内转 200）。旧判据「200–599 即就绪」会把
 * 重叠窗口里的 503 当成就绪，首个 spec 请求直接撞 `Unknown database` —— 症状长得像代码回归。
 * 现判据＝**503 不算就绪**，其余状态沿用旧口径（401/403 视为「在服务」，理由见下）。
 *
 * 例外＝配了 `HEALTH_CHECK_TOKEN`：token 中间件先短路，库缺失时也只拿得到 401，
 * 503 这一信号观察不到。此时「库已就绪」由**调用顺序**保证——await 建库腿严格早于 await 本腿。
 *
 * 轮询粒度＝阶梯退避（15/25/40/60 ms，之后封顶 100 ms），替代固定 200 ms。
 * 固定 200 ms 把「实际可用」到「判定可用」之间的空档平均摊成 100 ms；server 与库都是
 * 亚秒级就绪，判据本身不贵（一次 node:http 往返 ≈1 ms）。
 */
async function waitForHealth(timeoutMs = resolveHealthTimeout()) {
  const start = Date.now()
  let sawNotReady = false
  if (timeoutMs > HEALTH_TIMEOUT_BASE_MS) {
    console.log(
      `[bootstrap] ⏳ health 窗口＝${timeoutMs}ms（基值 ${HEALTH_TIMEOUT_BASE_MS}ms 按负载放宽，` +
        '口径同 load_timeout；真启动失败仍会判红，只是晚判）',
    )
  }
  for (let i = 0; ; i++) {
    const status = await probeHealth()
    if (status !== null && status >= 200 && status < 600 && status !== 503) return true
    if (status === 503 && !sawNotReady) {
      sawNotReady = true
      console.log('[bootstrap] ⏳ server 已 bind（/health=503＝测试库还没建好），并行的建库腿收口后即转 200')
    }
    if (Date.now() - start >= timeoutMs) {
      throw new Error(
        `Server 启动超时（${timeoutMs}ms）—— BASE_URL=${BASE_URL}。` +
          (sawNotReady
            ? '/health 始终 503：测试库很可能没建成，看上方 [模式对账] / 建库日志的失败原因。'
            : 'server 从未应答：端口争用或起服失败，看上方 [server stderr]。'),
      )
    }
    await setTimeout(_HEALTH_STEPS_MS[Math.min(i, _HEALTH_STEPS_MS.length - 1)])
  }
}

function noteStderr(chunk: string) {
  _serverStderrTail = (_serverStderrTail + chunk).slice(-8000)
}

/** 从子进程输出判定「端口在真实 bind 处被撞」 */
function portCollisionSeen(): boolean {
  return /EADDRINUSE|address already in use/i.test(_serverStderrTail)
}

function startServer() {
  return new Promise<void>((resolve, reject) => {
    const serverTs = fromUrl(new URL('../bin/server.ts', import.meta.url))
    _serverStderrTail = ''
    _serverReady = false

    // 跨进程时钟旋钮（批 U3 甲，判据＝tests/test_time_family.py §OD-12A）：
    // spec 进程的 freezeTime() 换不到这里的 Date ⇒ 同一时刻交给 server 进程自己冻。
    // 未设 TEST_FIXED_TIME＝spawn 命令行与 env 一字不变；设了才注入预载件。此处先自己解析一遍：
    // 解析不出就地抛，绝不放行到「server 起不来」那条更晚、更难归因的红路上（同 freezeClock 拒绝无参
    // 的理由——静默没冻＝两侧各走真实墙钟＝稳定地错）。
    const fixedRaw = (process.env.TEST_FIXED_TIME ?? '').trim()
    // 单进程形态（`node --import tsx`）而非 `node node_modules/tsx/dist/cli.mjs`：后者是「CLI 外壳 +
    // 它另起的子进程」两跳，SIGTERM 打到外壳既不退出也不转发，收尾只能白等满宽限期再 SIGKILL
    // （实测每次 Japa 收尾恒耗 2.0 s；`bin/server.ts` 与 @adonisjs/core 都不注册信号处理器，
    // 这段宽限期保护不了任何东西）。单进程下 SIGTERM 直达 server 本体，同时端口占用者就是
    // 我们手里这个 pid，孙子进程残留这一类不再存在。
    // 装载钩子的实验性告警在 node 24 上不出现（现查 server 进程 stdout/stderr 零告警行），故此处不加
    // `--disable-warning`；engines 已钉 `node >=24`，要压噪音时再显式补。
    const spawnArgs: string[] = ['--import', 'tsx', serverTs]
    const spawnEnv: NodeJS.ProcessEnv = { ...process.env, PORT: String(PORT) }
    if (fixedRaw !== '') {
      if (!Number.isFinite(new Date(fixedRaw).getTime())) {
        throw new Error(
          `[bootstrap] TEST_FIXED_TIME=${JSON.stringify(fixedRaw)} 解析不出时刻——` +
          '拒绝起跑（当作没设＝spec 侧与 server 侧各走真实墙钟，比不钉更糟）',
        )
      }
      // 后缀必须是 `.cjs`：server/package.json 有 "type": "module"，同目录 `.js` 会被裸 node 判成
      // ESM 而 `require` 不存在（实跑踩过一次，崩在 server 起不来那条更难归因的红路上）。
      const preload = fromUrl(new URL('./server-clock-preload.cjs', import.meta.url))
      // 注入通道是 NODE_OPTIONS，不是给 spawn 命令行加 `--require`：env 会被整棵子进程树继承，
      // server 本体以及它再 spawn 的任何 node 子进程都钉在同一时刻；命令行参数只落在最直接那一层。
      // 路径用双引号包住（仓库路径含空格时 node 的 NODE_OPTIONS 解析才不断词；单引号形式实测不行）。
      if (preload.includes('"')) {
        throw new Error(`[bootstrap] 预载件路径含双引号，NODE_OPTIONS 无法安全传值：${preload}`)
      }
      const inherited = (process.env.NODE_OPTIONS ?? '').trim()
      spawnEnv.NODE_OPTIONS = `${inherited} --require "${preload}"`.trim()
      console.log(`[bootstrap] 🕐 跨进程时钟旋钮已开：server 进程将钉在 ${fixedRaw}（整轮套件共享，非单枚 spec 粒度）`)
    }

    serverProc = spawn(process.execPath, spawnArgs, {
      cwd: fromUrl(new URL('..', import.meta.url)),
      stdio: ['ignore', 'pipe', 'pipe'],
      env: spawnEnv,
    })
    // 记录 server 进程 pid → 注册表（供死服务回收）
    _regConn.query(
      `UPDATE \`${_REG_DB}\`.\`${_REG_TABLE}\` SET server_pid = ? WHERE pid = ? AND suite = ?`,
      [serverProc.pid, process.pid, _SUITE],
    ).catch(() => {})

    serverProc.stderr.on('data', (d: any) => {
      const msg = d.toString()
      noteStderr(msg)
      if (msg.includes('Error') || msg.includes('error')) {
        console.error('[server stderr]', msg.trim())
      }
    })
    serverProc.stdout.on('data', (d: any) => noteStderr(d.toString()))

    serverProc.on('exit', (code: number) => {
      // 就绪前退出＝这个端口/这次启动没成（含 EADDRINUSE 崩退，退出码可能是 1）
      if (!_serverReady) {
        reject(Object.assign(
          new Error(`Server 在就绪前退出 code=${code}（端口 ${PORT}）：${_serverStderrTail.slice(-300)}`),
          { portCollision: portCollisionSeen() },
        ))
      } else if (code !== null && code !== 0 && code !== 1) {
        reject(new Error(`Server 异常退出 code=${code}`))
      }
    })

    waitForHealth().then(() => {
      _serverReady = true
      resolve()
    }).catch((err) => {
      // 超时/健康检查失败 → 先清 serverProc 再 reject（避免半残残留）
      killServerHard()
      reject(Object.assign(err, { portCollision: portCollisionSeen() }))
    })
  })
}

// 真实 bind 处的端口争用在此换号重试：探测端口空闲 ≠ 端口归我，故判据取「子进程有没有
// 在 bind 上撞 EADDRINUSE」这一事实，而不是事前再探一次。
async function startServerWithPortRetry() {
  for (let attempt = 1; ; attempt++) {
    try {
      await startServer()
      if (attempt > 1) console.log(`[bootstrap] 🎯 server 在第 ${attempt} 次端口尝试后就绪（PORT=${PORT}）`)
      return
    } catch (err: any) {
      const collision = err?.portCollision === true
      killServerHard()
      if (!collision || _PINNED_PORT !== null || attempt >= _PORT_ATTEMPTS) throw err
      const next = await getFreePort()
      console.warn(
        `[bootstrap] ⚠️ 端口 ${PORT} 在 server bind 处被并发进程抢占（EADDRINUSE，第 ${attempt}/${_PORT_ATTEMPTS} 次）` +
        `→ 换 ${next} 重试（allocate-then-verify 的剩余窗口由本重试覆盖）`,
      )
      await setTimeout(30 + Math.floor(Math.random() * 120)) // 抖动：避免两个会话同时换到同一个号
      PORT = next
      BASE_URL = `http://127.0.0.1:${PORT}`
      await _regConn.query(
        `UPDATE \`${_REG_DB}\`.\`${_REG_TABLE}\` SET port = ? WHERE pid = ? AND suite = ?`,
        [PORT, process.pid, _SUITE],
      ).catch(() => {})
    }
  }
}

/** 热路径收口（finalizeRegistry 会 await 它）：SIGTERM 后用**让出事件循环**的方式轮询确认死亡。
 *  为什么必须让出：子进程收到 SIGTERM 立刻死，但「死掉」在父进程侧先表现为僵尸态，只有事件循环
 *  转起来 libuv 才会 waitpid 回收；同步自旋把回收堵在门外，`process.kill(pid, 0)` 对僵尸恒成功
 *  ⇒ 每轮收尾白等满 2 s（实测 killMs 恰为 2000）。异步轮询下这一步典型 20–40 ms 返回。 */
async function killServer() {
  const p: any = serverProc
  if (!p) return
  serverProc = null

  try { p.kill('SIGTERM') } catch { /* 已退出 */ }
  for (let i = 0; i < 100; i++) {
    await setTimeout(20)
    try { process.kill(p.pid, 0) } catch { return }
  }
  // 2 s 仍未回收＝真卡死，强杀兜底
  try { p.kill('SIGKILL') } catch { /* 已退出 */ }
}

/** 同步版可靠 kill：崩溃/端口争用等异常路径与 exit hook 用（拿不到 await，只能自旋）。 */
function killServerHard() {
  const p: any = serverProc
  if (!p) return
  serverProc = null

  // ① SIGTERM：单进程 spawn 形态下这一发就是发给监听本端口的那个 pid
  try { p.kill('SIGTERM') } catch { /* 已退出 */ }

  // ② 轮询确认退出（pid 消失即返回）；宽限期走完还没退就 SIGKILL
  const start = Date.now()
  const deadline = start + 2000
  while (Date.now() < deadline) {
    // 子进程已退出（pid 不存在）→ 确认成功
    try { process.kill(p.pid, 0) } catch { return }
  }
  try { p.kill('SIGKILL') } catch { /* 已退出 */ }
}

// ==== ⑤ 回填 + 清理（可靠版） ====
// 由 run_japa.ts 在 process.exit() 前 await finalizeRegistry() 执行：DROP + UPDATE run log。
// process.on('exit') 不等待 async 回调，故不能依赖 exit hook 做回填（实测 event loop 退出前
// await 未完成 → 数据落库失败）；exit hook 仅保留为崩溃兜底（尽力，不保证）。
// counts：Japa teardown 钩子收集的程序化计数（passed/failed/skipped），有此来源即不再回退日志解析
// （日志解析依赖外层 shell 写盘时序，管道缓冲下可能读不到 "Tests" 行—— 实测竞态）。
let _registryFinalized = false
let _registryAttempted = false

export async function finalizeRegistry(counts?: { passed?: number; failed?: number; skipped?: number }) {
  // 幂等闸（待办  P3）：run_japa.ts 的顺序是「先 await 本函数（带程序化计数）→ process.exit()」，
  // 而 exit hook 会对本函数再调一次且不带计数。第二次调用没有新信息，却会：① 重复 DROP＋UPDATE run log，
  // ② 兜底日志解析在管道缓冲下读不到 "Tests" 行 ⇒ 计数归 null ⇒ 横幅误报「exit≠0 而 failed=0」，
  // 把红跑的人往「hook 抛错」的错方向引。
  // 带计数的那次是唯一权威收口，故它总允许跑一次；无计数的钩子调用只在权威缺席时尽力跑一次
  // （SIGINT 先到、runner 随后仍会带计数收口的顺序必须保住那次真值）。
  if (counts) {
    if (_registryFinalized) return
    _registryFinalized = true
  } else {
    if (_registryFinalized || _registryAttempted) return
  }
  _registryAttempted = true
  // 先收掉 server 再写注册表：await 保证 DROP 与 run log 落库时端口已无人监听
  await killServer()
  const _endAt = Date.now()
  // 读 env 里的日志路径（pre-commit 后台子 shell 通过 _REG_LOG_PATH 传入；
  //   直接跑 Japa 时 fallback 到 server/tmp/japa-test-pid<pid>.log，确保 log_path 永不为 null）
  let _logPath = process.env._REG_LOG_PATH
  if (!_logPath) {
    // fileURLToPath 在 Windows 返回 E:\... 反斜杠路径，统一转正斜杠避免混用
    const _repoRoot = fileURLToPath(new URL('..', import.meta.url)).replace(/\\/g, '/').replace(/\/$/, '')
    _logPath = `${_repoRoot}/tmp/japa_test_japa_${_runId || process.pid.toString(16)}.log`
  } else {
    // env 传入的也统一正斜杠
    _logPath = _logPath.replace(/\\/g, '/')
  }
  let _errorsSummary = ''
  let _passed: number | null = counts?.passed ?? null
  let _failed: number | null = counts?.failed ?? null
  let _skipped: number | null = counts?.skipped ?? null
  // 日志文本总是尽力读一次：程序化计数只给「聚合数字」，而聚合数字看不见 hook 级失败
  // （见下方横幅），关键行仍要从日志里捞。读不到不影响回填，只是摘要为空。
  let _summaryText = _logPath ? (readLogText(_logPath) || '') : ''
  // 无程序化计数时，兜底从日志解析（Japa spec reporter 尾部 "Tests  170 passed, 4 skipped"，failed=0 省略）
  if (_summaryText.includes('Tests')) {
    const _testsLine = _summaryText.split('\n').find((l) => l.includes('Tests')) || ''
    if (_passed === null) _passed = Number(_testsLine.match(/(\d+)\s+passed/)?.[1] ?? 0)
    if (_failed === null) _failed = Number(_testsLine.match(/(\d+)\s+failed/)?.[1] ?? 0)
    if (_skipped === null) _skipped = Number(_testsLine.match(/(\d+)\s+skipped/)?.[1] ?? 0)
  }
  // exit_code：Japa 失败时已设 process.exitCode=1
  const _exitCode = _endAt > 0 ? Number(process.exitCode || 0) : null
  if (_logPath) {
    const lines = _summaryText.split('\n')
    const hits: string[] = []
    for (const line of lines) {
      if (/FAILED|Error|AssertionError|❌|not ok/i.test(line)) {
        hits.push(line.trim())
        if (hits.length >= 15) break
      }
    }
    _errorsSummary = hits.join('\n').slice(0, 2000)
  }
  // 退出码与用例聚合不一致 = 门禁里那句「❌ Japa 未通过」没有任何可见失败点。
  // 聚合计数不含 group.teardown / hook 抛错与未捕获异常，故这类失败打印「0 failed」却 exit=1。
  // 这里把它显式化：写进 errors 摘要 + 打横幅，红点不再靠人猜。
  if (_exitCode !== null && _exitCode !== 0 && (_failed ?? 0) === 0) {
    const _mismatch =
      `[JAPA-EXIT-CODE-MISMATCH] exit_code=${_exitCode} 而用例聚合 failed=0（passed=${_passed ?? '?'} skipped=${_skipped ?? '?'}）：` +
      '失败未计入用例聚合，典型来源 = group.setup/group.teardown 等 hook 抛错、未捕获异常、server 子进程异常退出。' +
      ` 日志=${_logPath}`
    _errorsSummary = (_mismatch + '\n' + _errorsSummary).slice(0, 2000)
    console.error(
      '\n' + '┌─ [收口自证] ❌ 退出码与用例聚合不一致 ─────────────────────────────\n' +
      `│  ${_mismatch}\n` +
      (_errorsSummary.split('\n').slice(1).length
        ? `│  日志关键行：\n${_errorsSummary.split('\n').slice(1, 12).map((l) => `│    ${l}`).join('\n')}\n`
        : '│  日志里未匹配到 FAILED/Error 行：hook 之外的退出码来源（请查 server stderr 与上方并发探测横幅）\n') +
      '│  判据：这不是「0 失败却红」的正常态——先按上方关键行定位 hook 失败，再判是否并发假红。\n' +
      '└──────────────────────────────────────────────────────────────\n',
    )
  }
  try {
    await _regConn.query(`DROP DATABASE IF EXISTS \`${DB_NAME}\``).catch(() => {})
    // 统一回填：计数从日志解析；exit_code 来自 process.exitCode；log_path/errors 来自日志文件
    const _startAt = Number(process.env._REG_START_AT || Date.now())
    const _sql = `UPDATE \`${_REG_DB}\`.\`${_REG_TABLE}\``
      + ` SET db_cleaned = TRUE, end_at = ?, duration_ms = ?, log_path = ?`
      + (_passed !== null ? `, passed = ?` : '')
      + (_failed !== null ? `, failed = ?` : '')
      + (_skipped !== null ? `, skipped = ?` : '')
      + (_exitCode !== null ? `, exit_code = ?` : '')
      + (_errorsSummary ? `, errors = ?` : '')
      + ` WHERE pid = ? AND suite = ?`
    const _params: any[] = [_endAt, _endAt - _startAt, _logPath]
    if (_passed !== null) _params.push(_passed)
    if (_failed !== null) _params.push(_failed)
    if (_skipped !== null) _params.push(_skipped)
    if (_exitCode !== null) _params.push(_exitCode)
    if (_errorsSummary) _params.push(_errorsSummary)
    _params.push(process.pid, _SUITE)
    await _regConn.query(_sql, _params).catch((e) => {
      // 不吞静默错误——调试期保留，稳定后可改 .catch(() => {})
      console.error(`[bootstrap finalize] UPDATE SQL 失败:`, e.message)
    })
    await _regConn.end().catch(() => {})
  } catch { /* 忽略 */ }
}

// 从文件安全读文本（UTF-8，容错）
function readLogText(p: string): string | null {
  try {
    return readFileSync(p, 'utf-8')
  } catch {
    return null
  }
}

// ==== ⑥ 退出钩子（可靠版）====
// process.on('exit') 里**不等 async 回调完成**，所以先同步 SIGKILL 保证子进程死，
// 然后 finalizeRegistry 里的异步 DB cleanup 能跑多少是多少——重点是 server 不留孤儿。
function syncKillOnExit() {
  const p: any = serverProc
  if (!p) return
  serverProc = null
  // SIGTERM 与 SIGKILL 之间不留同步等待：本文件是 ESM、没有 `require`，exit hook 里也拿不到
  // await，任何「grace」都会变成一次同步自旋。单进程 spawn 形态下这两发直接落在监听端口的
  // 那个 pid 上，SIGTERM 到不了就由 SIGKILL 收，足以保证不留孤儿。
  try { p.kill('SIGTERM') } catch { /* 已退出 */ }
  try { p.kill('SIGKILL') } catch { /* 已退出 */ }
}

process.on('exit', () => {
  syncKillOnExit()
  finalizeRegistry().catch(() => {}).then(() => {})
})
process.on('SIGTERM', () => {
  syncKillOnExit()
  finalizeRegistry().catch(() => {}).then(() => {})
})
process.on('SIGINT', () => {
  syncKillOnExit()
  finalizeRegistry().catch(() => {}).then(() => {})
})

export { killServer }
