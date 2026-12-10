// tests/helpers.ts — 测试辅助函数
//
// 【测试基座并发设施（本文件下半区）】同一台机器的多个会话共享一个 MySQL 实例
//   （app_template 模板库 + test_run_registry 注册表 + 本机端口空间），因此基座需要
//   一组可复用的跨平台设施，全部以「可验证的事实」为判据、不以易失编号（PID）为准：
//     · snapshotProcesses / classifyRegistration —— 进程身份探针（macOS/Windows 运行时探测）
//     · withTemplateLock —— app_template 构建/重建的跨进程互斥锁（心跳 + 陈旧接管）
//     · readCanonTableColumns / verifySchemaAgainstCanon —— canon ↔ 源库 ↔ 模板库 三方模式对账
//     · detectConcurrentSuites —— 并发套件/开发服务实例探测（假红可诊断化）
//     · freshBuildTestDb —— 源库落后时的传统建库回退口（两条测试轨共用，白名单只允许 test_ 库）
//     · orphanGcDue / orphanGcMark —— 孤儿库回收的节奏控制（间隔节流 + ORPHAN_GC=force 显式入口）
//     · readTestDbPrefixes / isOwnTestDbName / orphanCrossDbAllowed / ownServerProcSig
//       —— 孤儿库回收的三条 fail-closed 判据（批 G1a／OD-07，前缀白名单在 canon.d/test-infra.yaml）
//     · freezeTime / withFrozenTime / frozenTimeAt —— JS 侧时间冻结的唯一入口（批 G1b／OD-12-A；
//       只管 JS 时钟，DB 侧 NOW()/CURRENT_TIMESTAMP 不受控，误用比不冻更糟——见 §C4 头注释）
import { createServer } from 'node:net'
import { randomBytes, createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import os from 'node:os'
import path from 'node:path'
import { freezeClock, restoreClock, withFrozenClock, frozenClockAt } from '../../tests/time-freeze.js'

/**
 * 候选端口探测：bind(0) 让内核分配一个空闲端口后立刻释放，把号交回调用方。
 *
 * 释放到真正使用之间存在可被抢占的窗口——调用方必须在真实 bind 处对 EADDRINUSE 做有界重试
 * （见 bootstrap.ts 的端口重试环），本函数单独不构成「端口已锁定」的保证。
 */
export function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as any
      const port = addr.port
      server.close((err) => {
        if (err) reject(err)
        else resolve(port)
      })
    })
    server.on('error', reject)
  })
}

/** 该端口此刻是否空闲（同步 bind 探测，用于分配后校验；窗口性质同上，需配合重试） */
export function isPortFree(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const s = createServer()
    s.once('error', () => resolve(false))
    s.once('listening', () => {
      s.close(() => resolve(true))
    })
    s.listen(port, '127.0.0.1')
  })
}

/** 运行实例唯一的测试库名：test_japa_<8位hex>（4字节随机，碰撞可忽略） */
export function generateTestDbName(): string {
  return `test_japa_${randomBytes(4).toString('hex')}`
}

/**
 * 测试用 MySQL 连接配置（fail-fast：缺任何 env 即 throw）。
 * 所有需要直连 MySQL 的 spec 应 import 此函数，不要再写硬编码兜底缺省值。
 *
 * 必须在 bootstrap.ts 先注入 process.env.DB_DATABASE 之后再调用。
 */
export function getTestDbConfig() {
  const requireEnv = (key: string): string => {
    const v = process.env[key]
    if (v === undefined || v === null) throw new Error(
      `[getTestDbConfig] 缺少必需环境变量 ${key}（bootstrap.ts 应在最前面注入）`
    )
    return v
  }
  return {
    host: requireEnv('DB_HOST'),
    port: Number(requireEnv('DB_PORT')),
    user: requireEnv('DB_USER'),
    password: requireEnv('DB_PASSWORD'),
    database: requireEnv('DB_DATABASE'),
    timezone: '+08:00',
    decimalNumbers: true,
    multipleStatements: true,
  }
}

// 轻量 HTTP 请求（不依赖 supertest）
export async function httpGet(url: string): Promise<{ status: number; body: any }> {
  const res = await fetch(url)
  const text = await res.text()
  let body: any = text
  try { body = JSON.parse(text) } catch { /* 非 JSON 保持原样 */ }
  return { status: res.status, body }
}

// ── spec 脚手架单源：登录 + 单查询短连接 ──────────────────────────────

/**
 * 测试登录（POST /api/auth/login；WECHAT_MOCK=1 时 code 即 openid）。返回体按各 spec
 * 用到的最宽形状标注，只读 user_id/token 的调用点同样成立（结构类型允许源多出字段）。
 *
 * BASE_URL 走动态 import 而非静态 import：bootstrap.ts 反向依赖本模块取
 * getTestDbConfig，静态引入会成环。
 */
export async function login(code: string, nickname = '') {
  const { BASE_URL } = await import('./bootstrap.js')
  const r = await fetch(`${BASE_URL}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, nickname }),
  })
  return (await r.json()) as { data: { user_id: number; token: string; user: any } }
}

/**
 * 单查询短连接（execute / 服务端预编译）。每次调用新建连接，与 spec 内
 * 事务用例持有的长连接互不干扰。
 */
export async function q<T = any>(sql: string, ...params: any[]): Promise<T[]> {
  const mysql = (await import('mysql2/promise')).default
  const conn = await mysql.createConnection(getTestDbConfig())
  try {
    const [rows] = await conn.execute(sql, params)
    return rows as T[]
  } finally {
    await conn.end()
  }
}

/**
 * DATE 列的断言口径单源：`q()` 走 mysql2 原生驱动，DATE 会落成 JS Date（`String()` 出来是
 * `Thu Oct 01 2026 …`，直接 slice(0,10) 即假红），而 Lucid 模型读出来是 `'YYYY-MM-DD'` 字符串。
 * 两种形态都吃，断言一律先过本函数再比。
 */
export function dateOnly(v: unknown): string | null {
  if (v == null) return null
  if (v instanceof Date) {
    const m = String(v.getMonth() + 1).padStart(2, '0')
    const d = String(v.getDate()).padStart(2, '0')
    return `${v.getFullYear()}-${m}-${d}`
  }
  return String(v).slice(0, 10)
}

/**
 * 同 q，但走 query()（客户端转义）。参数值本身含 `?` 时必须用本型：
 * execute 的预编译路径会把值里的 `?` 当占位符，稳定查不到行。
 */
export async function qSafe<T = any>(sql: string, ...params: any[]): Promise<T[]> {
  const mysql = (await import('mysql2/promise')).default
  const conn = await mysql.createConnection(getTestDbConfig())
  try {
    const [rows] = await conn.query(sql, params)
    return rows as T[]
  } finally {
    await conn.end()
  }
}

// 写侧唯一漏斗 = BoxService.syncBoxLedger）。成员表无 deleted_at：出箱即删行，

/** 物品行当前所在箱 id（成员行首行胜出＝单箱约定；不在任何箱 → null） */
export async function boxOfItem(itemId: number): Promise<number | null> {
  const rows = await q<{ box_id: number }>(
    'SELECT box_id FROM box_items WHERE item_id = ? ORDER BY id ASC LIMIT 1',
    itemId,
  )
  return rows.length ? Number(rows[0]!.box_id) : null
}

/** 箱内存活行数（替代旧 `SELECT COUNT(*) FROM items WHERE box_id=? AND deleted_at IS NULL`） */
export async function boxedAliveCount(boxId: number): Promise<number> {
  const rows = await q<{ n: number }>(
    'SELECT COUNT(*) AS n FROM box_items bi JOIN items i ON i.id = bi.item_id WHERE bi.box_id = ? AND i.deleted_at IS NULL',
    boxId,
  )
  return Number(rows[0]!.n)
}

/** 箱内存活物品 id（未软删，按成员行 id 升序——与 boxMembershipByItemIds 同序） */
export async function boxedAliveItemIds(boxId: number): Promise<number[]> {
  const rows = await q<{ item_id: number }>(
    'SELECT bi.item_id FROM box_items bi JOIN items i ON i.id = bi.item_id WHERE bi.box_id = ? AND i.deleted_at IS NULL ORDER BY bi.id ASC',
    boxId,
  )
  return rows.map((r) => Number(r.item_id))
}

// ══════════════════════════════════════════════════════════════════════
// §A 进程身份探针（跨平台，运行时探测，不写死平台路径）
//
// 为什么需要：注册表里的 pid 是**易失编号**——长寿命机器上 pid 会复用，光判 `kill(pid,0)`
// 存活会把别人刚复用的号当成「本会话还活着」，进而 DROP 掉对方正在使用的库。
// 判据升级为「编号 + 命令行签名 + 主机」三件套：只有能正面证明原进程不在，才允许破坏性动作。
// ══════════════════════════════════════════════════════════════════════

export interface ProcessSnapshot {
  /** 探针本身是否可用（拿不到进程表 → false，调用方必须按「不可证」处理） */
  available: boolean
  /** 快照是否覆盖全机进程（POSIX=true；Windows 按进程名过滤=false，缺席≠已死） */
  complete: boolean
  /** pid → 命令行 */
  byPid: Map<number, string>
  /** 失败原因（仅 available=false 时有值，便于横幅里说明判据降级） */
  detail?: string
}

/** Windows 侧值得看的进程名（覆盖 node 跑器 / bash 跑器 / pytest 三类登记行与开发服务实例） */
const WIN_PROCESS_NAMES = [
  'node.exe', 'node', 'bash.exe', 'sh.exe', 'cmd.exe',
  'python.exe', 'python3.exe', 'powershell.exe',
]

function parsePsOutput(out: string, byPid: Map<number, string>) {
  for (const line of out.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(.*)$/)
    if (m) byPid.set(Number(m[1]), m[2]!.trim())
  }
}

/** 一次性取本机进程表：POSIX 走 `ps -A -x -o pid=,args= -w -w`，Windows 走 PowerShell Get-CimInstance（单次调用） */
export function snapshotProcesses(): ProcessSnapshot {
  const byPid = new Map<number, string>()
  if (process.platform === 'win32') {
    const filter = WIN_PROCESS_NAMES.map((n) => `Name='${n}'`).join(' OR ')
    const script =
      `Get-CimInstance Win32_Process -Filter "${filter}" | ` +
      `Select-Object ProcessId,CommandLine | ConvertTo-Json -Compress`
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
      encoding: 'utf-8', timeout: 8_000, windowsHide: true,
    })
    if (r.error || r.status !== 0) {
      return { available: false, complete: false, byPid, detail: (r.error?.message || r.stderr || '').trim().slice(0, 160) }
    }
    try {
      const parsed = JSON.parse(r.stdout) as any
      const list = Array.isArray(parsed) ? parsed : [parsed]
      for (const it of list) {
        if (it && typeof it.ProcessId === 'number') byPid.set(it.ProcessId, String(it.CommandLine ?? ''))
      }
      return { available: true, complete: false, byPid }
    } catch (e: any) {
      return { available: false, complete: false, byPid, detail: `PowerShell 输出解析失败: ${e.message}` }
    }
  }
  // `-o` 用**单个逗号分隔格式串** + 重复 `-w`：macOS(BSD) 与 Linux(procps) 两端都接受，
  // 且 `-w -w` 关掉行宽截断（否则长命令行尾部被切，签名比对会误判成「号被复用」）。
  const r = spawnSync('ps', ['-A', '-x', '-o', 'pid=,args=', '-w', '-w'], { encoding: 'utf-8', timeout: 8_000 })
  if (r.error || r.status !== 0 || !r.stdout) {
    return { available: false, complete: false, byPid, detail: (r.error?.message || r.stderr || 'ps 不可用').trim().slice(0, 160) }
  }
  parsePsOutput(r.stdout, byPid)
  return { available: true, complete: true, byPid }
}

export type RegistrationVerdict = 'LIVE' | 'DEAD' | 'UNVERIFIED'

/**
 * 判定「登记行里的 pid 现在还是不是当初那个进程」。
 *
 * · LIVE       已证明原进程仍在（pid 存活且命令行含登记时的签名）→ 绝不碰它的库
 * · DEAD       已证明原进程不在（pid 不存在；或 pid 在但命令行与签名不符＝号已被复用）
 * · UNVERIFIED 证据不足（探针不可用 / 旧登记行无签名 / 平台过滤快照查不到该 pid）
 *
 * 破坏性动作（DROP DATABASE 等）**只认 DEAD**；UNVERIFIED 一律按 LIVE 处理（fail-closed）。
 */
export function classifyRegistration(
  pid: number,
  storedSig: string | null | undefined,
  snap: ProcessSnapshot,
  selfPid?: number,
): RegistrationVerdict {
  if (selfPid !== undefined && pid === selfPid) return 'LIVE'
  let exists = true
  let esrch = false
  try { process.kill(pid, 0) } catch (e: any) { exists = e?.code === 'EPERM'; esrch = e?.code === 'ESRCH' }
  // ESRCH＝OS 级死证，与快照完整性无关（Windows 过滤快照 complete=false 同样直判 DEAD）
  if (esrch) return 'DEAD'
  if (!exists) return snap.complete ? 'DEAD' : 'UNVERIFIED'
  if (!snap.available) return 'UNVERIFIED'
  const cmdline = snap.byPid.get(pid)
  if (cmdline === undefined) return snap.complete ? 'DEAD' : 'UNVERIFIED'
  const sig = (storedSig ?? '').trim()
  if (!sig) return 'UNVERIFIED'
  return cmdline.includes(sig) ? 'LIVE' : 'DEAD'
}

/** 本仓库根（helpers.ts 位于 server/tests/ 下） */
export function repoRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
}

/**
 * 登记进注册表、供后续身份复核的三件套：
 * · token  —— 命令行里稳定出现的特征串（跑器文件名，不含绝对路径，换 worktree 仍可比对）
 * · host   —— 主机名（跨机器共用同一 MySQL 时，本机 pid 表对远端进程毫无意义）
 * · worktree —— 本次运行所在的工作树路径（并发假红横幅直接指名是哪一份代码在抢）
 */
export function runIdentity(token: string) {
  const root = repoRoot().replace(/\\/g, '/')
  return { token, host: os.hostname(), worktree: root }
}

// ══════════════════════════════════════════════════════════════════════
// §B 模板库构建锁（app_template 全局单库，重建是 DROP+CREATE，必须跨进程互斥）
//
// 锁位：os.tmpdir()（运行时探测，双端可用）下的 mkdir 原子目录 —— 同一台机器上
// 所有 worktree 共用同一个模板库，所以锁**不能**放在仓库内（各 worktree 各锁一把＝没锁）。
// 抢锁失败 = 等持有者 + 复检，不崩、不双重建；持有者每 2s 写心跳，心跳陈旧才接管。
// ══════════════════════════════════════════════════════════════════════

const LOCK_HEARTBEAT_MS = 2_000
const LOCK_STALE_DEFAULT_MS = 20_000
const LOCK_WAIT_DEFAULT_MS = 120_000

/** 本进程当前已持有的锁目录（同进程重入直接执行，不自锁死） */
const heldLockDirs = new Set<string>()

function lockKeyPart(label: string): string {
  return createHash('sha256').update(label).digest('hex').slice(0, 12)
}

function templateLockDir(label: string): string {
  // label 默认按 DB 实例（host:port:user）区分：不同 MySQL 实例的模板库互不相干
  const key = label || `${process.env.DB_HOST ?? ''}:${process.env.DB_PORT ?? ''}:${process.env.DB_USER ?? ''}`
  return path.join(os.tmpdir(), `app-template-build-${lockKeyPart(key)}.lock`)
}


export interface TemplateLockOptions {
  /** 锁标识（默认取 DB_HOST:DB_PORT:DB_USER；同一实例的多个 worktree 会得到同一把锁） */
  label?: string
  /** 等锁上限，默认 120s（够一次模板重建 + 排队） */
  timeoutMs?: number
  /** 心跳陈旧阈值，默认 20s（心跳 2s 一次 → 连续漏 10 拍才判死） */
  staleMs?: number
}

/**
 * 在「模板库构建/重建」外层套跨进程互斥锁。
 *
 * 语义：拿到锁才执行 fn；没拿到就等持有者做完再复检。**永不**因抢不到而并发重建。
 * 超时（持有者心跳一直新鲜却迟迟不放＝真挂死）时抛出带持有者信息的错误，由调用方决定
 * 回退路径（bootstrap 会转传统 migration:fresh，绝不硬抢——硬抢就是双重建）。
 */
export async function withTemplateLock<T>(fn: () => Promise<T>, opts: TemplateLockOptions = {}): Promise<T> {
  const dir = templateLockDir(opts.label ?? '')
  const ownerFile = path.join(dir, 'owner.json')
  const timeoutMs = opts.timeoutMs ?? LOCK_WAIT_DEFAULT_MS
  const staleMs = opts.staleMs ?? LOCK_STALE_DEFAULT_MS
  if (heldLockDirs.has(dir)) return await fn()

  const deadline = Date.now() + timeoutMs
  let acquired = false
  let waited = 0
  while (!acquired) {
    try {
      mkdirSync(dir)
      acquired = true
      break
    } catch (e: any) {
      if (e?.code !== 'EEXIST') throw e
      let owner: { pid?: number; host?: string; token?: string; ts?: number } | null = null
      try { owner = JSON.parse(readFileSync(ownerFile, 'utf-8')) } catch { /* 半建锁：owner 还没写出来 */ }
      // 陈旧判据只用时间（心跳 / 目录 mtime），不用 pid——pid 会复用，据此判死正是要修掉的错
      const age = owner?.ts ? Date.now() - owner.ts : Date.now() - safeMtimeMs(dir)
      if (owner && age <= staleMs) {
        if (Date.now() > deadline) {
          throw new Error(
            `[template-lock] 等待模板库构建锁超时（${timeoutMs}ms）：持有者 pid=${owner.pid}@${owner.host}` +
            `（token=${owner.token}，最近心跳 ${age}ms 前）仍在心跳。` +
            `判据：并发会话同时重建 app_template 会克隆到半成品模板，故不硬抢——` +
            `请确认该会话是否卡在模板重建，或调大 TEMPLATE_LOCK_TIMEOUT_MS`,
          )
        }
        waited += 1
        await sleepWithJitter(40, 60)
        continue
      }
      // 心跳陈旧（或缺 owner 且目录 mtime 也陈旧）→ 持有者进程已死/已挂，接管锁
      console.warn(
        `[template-lock] 接管陈旧锁 ${dir}（${owner ? `pid=${owner.pid}@${owner.host} 心跳 ${age}ms 前` : 'owner 文件缺失'}，` +
        `阈值 ${staleMs}ms）`,
      )
      try { rmSync(dir, { recursive: true, force: true }) } catch { /* 他人已清理 */ }
    }
  }

  const ident = runIdentity('app-template-build')
  const writeOwner = () => {
    try { writeFileSync(ownerFile, JSON.stringify({ pid: process.pid, host: ident.host, token: ident.token, worktree: ident.worktree, ts: Date.now() })) } catch { /* 心跳写失败不改变锁语义 */ }
  }
  writeOwner()
  heldLockDirs.add(dir)
  const hb = setInterval(writeOwner, LOCK_HEARTBEAT_MS)
  hb.unref?.()
  try {
    return await fn()
  } finally {
    clearInterval(hb)
    heldLockDirs.delete(dir)
    try { rmSync(ownerFile, { force: true }) } catch { /* 已随目录消失 */ }
    try { rmSync(dir, { recursive: true, force: true }) } catch { /* 已被并发侧清掉 */ }
  }
}

function safeMtimeMs(p: string): number {
  try { return statSync(p).mtimeMs } catch { return 0 }
}

async function sleepWithJitter(baseMs: number, jitterMs: number): Promise<void> {
  await new Promise((r) => setTimeout(r, baseMs + Math.floor(Math.random() * jitterMs)))
}

// ══════════════════════════════════════════════════════════════════════
// §B2 传统建库回退口（两条测试轨共用）
//
// 触发条件只有一个：canon 对账发现**源库**落后于 canon（缺表/缺列）。此时走模板克隆只会把
// 缺口复制进每一个测试库（红点长得像代码回归），故改为在**本实例自己的测试库**上现场建库。
// 全程不碰源库 app / 模板库 app_template——铁律「禁为让本树跑绿而重建共享库」。
// ══════════════════════════════════════════════════════════════════════

/**
 * 回退口允许作用的库名白名单——与 `scripts/run-miniprogram-tests.sh` 的「测试库白名单护栏」
 * case 分支同一条判据（改一边就得改另一边）。源库 `app` / 模板库 `app_template` 落在名单外，
 * 因此本函数在结构上就不可能重建共享库。
 */
const TEST_DB_NAME_RE = /^(?:test_[A-Za-z0-9_]+|japa_test|app_m5_test)$/

/**
 * migration:fresh + 基线 seeder 建库——模板克隆路径不可用时的**唯一**建库口
 * （Japa 的 bootstrap.ts 与小程序轨的 run-miniprogram-tests.sh 共用，避免两份回退实现漂移）。
 *
 * @throws 库名不在白名单时直接拒绝（回退口只能作用于本实例自己的测试库）
 */
export async function freshBuildTestDb(
  dbName: string,
  ops: { host: string; port: number; user: string; password: string },
  opts: { serverDir?: string } = {},
): Promise<void> {
  if (!TEST_DB_NAME_RE.test(dbName)) {
    throw new Error(
      `[freshBuildTestDb] 拒绝建库 '${dbName}'：库名不在测试库白名单 ${TEST_DB_NAME_RE} 内` +
      `（源库 app / 模板库 app_template 一律禁止由回退口重建）`,
    )
  }
  const mysql = (await import('mysql2/promise')).default
  const c = await mysql.createConnection({ ...ops, multipleStatements: true })
  try {
    await c.query(`DROP DATABASE IF EXISTS \`${dbName}\``)
    await c.query(`CREATE DATABASE \`${dbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci`)
  } finally {
    await c.end().catch(() => {})
  }
  const { execSync } = await import('node:child_process')
  const cwd = opts.serverDir ?? path.join(repoRoot(), 'server')
  const env = { ...process.env, DB_DATABASE: dbName }
  execSync(`"${process.execPath}" node_modules/tsx/dist/cli.mjs ace.ts migration:fresh`,
    { stdio: 'ignore', cwd, env })
  // db:seed 的 --files 不接受逗号列表（逗号串会被当成单个非法路径直接报错），逐个执行
  for (const seeder of ['01_BaselineSeeder', '02_ApprovalFlowSeeder']) {
    execSync(
      `"${process.execPath}" node_modules/tsx/dist/cli.mjs ace.ts db:seed --files=database/seeders/${seeder}.ts`,
      { stdio: 'inherit', cwd, env },
    )
  }
}

// ══════════════════════════════════════════════════════════════════════
// §C canon ↔ 源库 ↔ 模板库 三方模式对账
//
// 指纹 hash 只看文件内容，不看活库真实形态：开发库 app 掉了一张表 / 少了一列时，
// 缺口会被 clone 固化进每一个测试库，红点长得像代码回归。本对账用**一次**
// information_schema 查询做三件事：
//   1) canon 有而源库没有（表/列）→ 源库落后：判失败、**不重建**（重建只会复制缺口）
//   2) 源库有而模板库没有（表/列）→ 模板落后：判需重建
//   3) 模板库有而源库已无的表 → 残留表会被 clone 进测试库：同样判需重建
// 列名口径：canon 用点号表达展开列（`settings.audit_rules` → 实列 `settings_audit_rules`），
// 故比对前先把 `.` 归一为 `_`；库里多出的列（框架列/时间戳列）不参与判定。
// ══════════════════════════════════════════════════════════════════════

export interface CanonSchemaAudit {
  /** 对账用的源库名（开发库） */
  sourceSchema: string
  /** 对账用的模板库名 */
  templateSchema: string
  canonTables: number
  /** 源库里缺失的 canon 表名 */
  sourceMissingTables: string[]
  /** 源库里缺失的 canon 列（`table.column`） */
  sourceMissingColumns: string[]
  /** 模板库里缺失的源库表名 */
  templateMissingTables: string[]
  /** 模板库里缺失的源库列（`table.column`） */
  templateMissingColumns: string[]
  /** 模板库有、源库已无的残留表（会被 clone 进测试库） */
  templateExtraTables: string[]
}

/**
 * 克隆链上的两个库名（与 server/database/seeder_lib/template_schema.ts 的
 * SOURCE_SCHEMA / TEMPLATE_SCHEMA 同值）。定义放在本文件＝守卫豁免面，
 * 调用点（bootstrap.ts / run-miniprogram-tests.sh）不再各自抄一份库名字面量。
 */
export const CANON_SOURCE_SCHEMA = 'app_dev'
export const CANON_TEMPLATE_SCHEMA = 'app_template'

/**
 * canon 集合声明文件：业务域主份 `data.collections.yaml` ＋外部镜像域拆分份
 * **同一个** collections 命名空间，所以对账必须一次读全。
 *
 * 为什么禁写死单文件：本函数的消费者 verifySchemaAgainstCanon 判「源库／模板库是否落后于 canon」，
 * （它只过主份 + 100_init），于是每个测试库静默缺表，红点长得像代码回归
 * 新增域拆分靠 glob 自动进对账面，禁改成文件名白名单。
 */
export function canonCollectionsFiles(canonDir = path.join(repoRoot(), 'canon.d')): string[] {
  return readdirSync(canonDir)
    .filter((f) => /^data[\w.]*collections\.yaml$/.test(f))
    .sort()
    .map((f) => path.join(canonDir, f))
}

/** 解析 canon 集合声明文件（可多份）：顶层键＝表名，`fields:` 下的 `- name:` ＝列名 */
export function readCanonTableColumns(canonFile?: string | string[]): Map<string, Set<string>> {
  const files =
    canonFile === undefined
      ? canonCollectionsFiles()
      : Array.isArray(canonFile)
        ? canonFile
        : [canonFile]
  const out = new Map<string, Set<string>>()
  for (const file of files) {
    let cur: string | null = null
    let inFields = false
    for (const line of readFileSync(file, 'utf-8').split('\n')) {
      const table = line.match(/^([A-Za-z_][A-Za-z0-9_]*):/)
      if (table) {
        cur = table[1]!
        if (!out.has(cur!)) out.set(cur!, new Set())
        inFields = false
        continue
      }
      const section = line.match(/^ {2}([A-Za-z_][A-Za-z0-9_]*):/)
      if (section) {
        inFields = section[1] === 'fields'
        continue
      }
      if (cur && inFields) {
        const field = line.match(/^ {2}- name: ([A-Za-z0-9_.]+)/)
        if (field) out.get(cur)!.add(field[1]!.replace(/\./g, '_'))
      }
    }
  }
  return out
}

/**
 * canon / 源库 / 模板库三方对账（一次 information_schema 查询）。
 * 只读，绝不 ALTER、绝不 DROP —— 判据交给调用方。
 */
export async function verifySchemaAgainstCanon(
  conn: any,
  opts: { sourceSchema?: string; templateSchema?: string; canonFile?: string | string[] } = {},
): Promise<CanonSchemaAudit> {
  const source = opts.sourceSchema ?? CANON_SOURCE_SCHEMA
  const template = opts.templateSchema ?? CANON_TEMPLATE_SCHEMA
  const canon = readCanonTableColumns(opts.canonFile)
  const [rows] = await conn.query(
    `SELECT TABLE_SCHEMA, TABLE_NAME, COLUMN_NAME FROM information_schema.COLUMNS
      WHERE TABLE_SCHEMA IN (?, ?)`,
    [source, template],
  )
  const colsOf = (schema: string) => {
    const d = new Map<string, Set<string>>()
    for (const r of rows as any[]) {
      if (r.TABLE_SCHEMA !== schema) continue
      if (!d.has(r.TABLE_NAME)) d.set(r.TABLE_NAME, new Set())
      d.get(r.TABLE_NAME)!.add(r.COLUMN_NAME)
    }
    return d
  }
  const src = colsOf(source)
  const tpl = colsOf(template)

  const sourceMissingTables: string[] = []
  const sourceMissingColumns: string[] = []
  for (const [t, cols] of canon) {
    const real = src.get(t)
    if (!real) { sourceMissingTables.push(t); continue }
    for (const c of cols) if (!real.has(c)) sourceMissingColumns.push(`${t}.${c}`)
  }

  const templateMissingTables: string[] = []
  const templateMissingColumns: string[] = []
  for (const [t, cols] of src) {
    const real = tpl.get(t)
    if (!real) { templateMissingTables.push(t); continue }
    for (const c of cols) if (!real.has(c)) templateMissingColumns.push(`${t}.${c}`)
  }
  const templateExtraTables = [...tpl.keys()].filter((t) => t !== 'template_meta' && !src.has(t))

  return {
    sourceSchema: source,
    templateSchema: template,
    canonTables: canon.size,
    sourceMissingTables, sourceMissingColumns,
    templateMissingTables, templateMissingColumns, templateExtraTables,
  }
}

// ══════════════════════════════════════════════════════════════════════
// §C2 孤儿库回收的节奏控制（P4③）
//
// 启动扫库的代价：SHOW DATABASES 全库扫描 + 每个 test_* 库一次注册表回查（N+1）+ 一次进程快照，
// 且每轮起跑都撞一次「别人正在建库」的并发窗口。库越积越多时，这个清理本身就是启动耗时的一部分。
// 判据：距上次回收不足间隔就跳过本轮扫库；`ORPHAN_GC=force` 立刻做一次（显式回收入口），
// `ORPHAN_GC=never` 一律不做。戳文件放 os.tmpdir()，与模板锁同区 → 跨 worktree、跨两条测试轨
// 共用一个节奏（谁扫过别人就不用再扫）。
// ══════════════════════════════════════════════════════════════════════

/** 默认回收间隔：6h。够短——崩溃残留库最迟半天被收；够长——日常起跑不再为它付代价。 */
export const ORPHAN_GC_DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000

/**
 * 上次回收的时间戳文件（内容无意义，只看 mtime）。
 * 与模板锁同样按 MySQL 实例（host:port:user）分键：不同实例的孤儿库集合互不相干。
 * `ORPHAN_GC_STAMP` 可改指别处（测试用它把戳落到 tmp_path，绝不去动真机上的节奏戳）。
 */
export function orphanGcStampFile(env: NodeJS.ProcessEnv = process.env): string {
  if (env.ORPHAN_GC_STAMP) return env.ORPHAN_GC_STAMP
  const key = `${env.DB_HOST ?? ''}:${env.DB_PORT ?? ''}:${env.DB_USER ?? ''}`
  return path.join(os.tmpdir(), `app-orphan-gc-${lockKeyPart(key || env.DB_HOST || 'default')}.stamp`)
}

/**
 * 本轮是否该做孤儿库回收。返回 { due, reason }——reason 直接进日志，
 * 「为什么这轮没清库」必须能在屏上看出来，否则会被当成清理坏了。
 */
export function orphanGcDue(env: NodeJS.ProcessEnv = process.env): { due: boolean; reason: string } {
  const mode = (env.ORPHAN_GC || 'auto').trim().toLowerCase()
  if (mode === 'force' || mode === 'always') return { due: true, reason: `显式 ${mode}` }
  if (mode === 'never') return { due: false, reason: 'ORPHAN_GC=never' }
  const interval = Number(env.ORPHAN_GC_INTERVAL_MS ?? ORPHAN_GC_DEFAULT_INTERVAL_MS)
  let last = 0
  try { last = statSync(orphanGcStampFile(env)).mtimeMs } catch { last = 0 }
  if (!last) return { due: true, reason: '本机从未做过孤儿库回收' }
  const ageMin = Math.round((Date.now() - last) / 60_000)
  const needMin = Math.round(interval / 60_000)
  return ageMin >= needMin
    ? { due: true, reason: `距上次回收 ${ageMin}min ≥ 间隔 ${needMin}min` }
    : { due: false, reason: `距上次回收 ${ageMin}min < 间隔 ${needMin}min，跳过（立刻回收＝ORPHAN_GC=force）` }
}

/** 回收做完（一个都没删也算）→ 落戳，让后续会话在间隔内跳过扫库。 */
export function orphanGcMark(env: NodeJS.ProcessEnv = process.env): void {
  try { writeFileSync(orphanGcStampFile(env), new Date().toISOString()) } catch { /* 写戳失败只是下轮多扫一次 */ }
}

// ══════════════════════════════════════════════════════════════════════
// §C3 孤儿库回收的三条判据（OD-07，第四期技术债）
//
// 三条判据各修一种「同机/跨机共享 MySQL 时收错东西」的形态，两个载体
// （server/tests/bootstrap.ts、scripts/run-miniprogram-tests.sh）共用本节实现，
// 判据只有一份：
//   B 前缀白名单：旧写法 `SHOW DATABASES LIKE 'test\_%'` 会把同一实例上**任意** `test_`
//     开头的库卷入候选（含别的项目的库），前缀集合是「本仓哪几条测试轨用哪个前缀建库」
//     的事实 ⇒ 收进 canon.d/test-infra.yaml，本文件是唯一的解析处。
//   C 默认只清自己：无登记行、或登记在另一 worktree 的库，默认一律保留，要跨库收必须
//     显式开关（ORPHAN_GC_CROSS_DB）。收错别人正在用的库＝整轮 Unknown database 假红，
//     症状长得像代码回归，代价远大于让那几个库多留半天。
//   A 死服务正面指认：回收 spawn 出来的 server 子进程时，「证不出活」不等于「证得出死」——
//     旧写法 `classifyRegistration(spid, null, snap) !== 'LIVE'` 在无签名时返回 UNVERIFIED，
//     而 UNVERIFIED 也被当作可杀，于是 pid 复用即 SIGKILL 本机同号的无关进程。现要求
//     正面证明：该 pid 的命令行**含该登记行 worktree 的 bin/server.ts**（=== 'LIVE'）才动。
// ══════════════════════════════════════════════════════════════════════

/**
 * 本仓自有测试库名前缀（单一事实源＝canon.d/test-infra.yaml）。
 * 解析不到任何条目即 throw —— 「白名单读空」绝不能被理解成「于是不限前缀全扫」。
 */
export function readTestDbPrefixes(
  canonFile = path.join(repoRoot(), 'canon.d', 'test-infra.yaml'),
): string[] {
  const out: string[] = []
  let inList = false
  for (const line of readFileSync(canonFile, 'utf-8').split('\n')) {
    if (/^test_db_prefixes\s*:/.test(line)) { inList = true; continue }
    if (inList && /^[A-Za-z_]/.test(line)) break // 下一个顶层键＝列表结束
    if (!inList) continue
    const m = line.match(/^\s+-\s+([^#\s]+)/) // 行尾 `# 注释` 不参与取值
    if (m) out.push(m[1]!)
  }
  if (!out.length) {
    throw new Error(
      `[readTestDbPrefixes] ${canonFile} 未解析到 test_db_prefixes 条目：` +
      `宁可不回收孤儿库，也不能退回「任意 test_ 前缀全卷入」的旧写法`,
    )
  }
  return out
}

/** 候选库名是否属本仓自有测试轨（前缀白名单判据） */
export function isOwnTestDbName(db: string, prefixes?: string[]): boolean {
  const list = prefixes ?? readTestDbPrefixes()
  return list.some((p) => typeof p === 'string' && p.length > 0 && db.startsWith(p))
}

/**
 * 跨 worktree / 跨会话回收的显式开关（OD-07-C）。默认关闭：只清本 worktree 登记的孤儿库。
 * 与 `ORPHAN_GC`（管**本轮要不要扫库**）刻意分成两个键——「要不要扫」和「扫到别人的收不收」
 * 是两条独立判据，混在一个键上会让「立刻回收一次」顺带打开跨库面。
 */
export function orphanCrossDbAllowed(
  env: NodeJS.ProcessEnv = process.env,
): { allowed: boolean; envName: string; reason: string } {
  const raw = (env.ORPHAN_GC_CROSS_DB ?? '').trim().toLowerCase()
  if (raw === '1' || raw === 'true' || raw === 'force' || raw === 'always') {
    return { allowed: true, envName: 'ORPHAN_GC_CROSS_DB', reason: `显式 ORPHAN_GC_CROSS_DB=${env.ORPHAN_GC_CROSS_DB}` }
  }
  return {
    allowed: false, envName: 'ORPHAN_GC_CROSS_DB',
    reason: '默认关闭（只清本 worktree 登记的库；跨库回收须显式 ORPHAN_GC_CROSS_DB=1）',
  }
}

/**
 * 本仓 server 子进程的命令行签名＝`<该登记的 worktree>/server/bin/server.ts`。
 * worktree 为空（旧登记行）⇒ null＝签名无从构造 ⇒ 调用方必须按「不回收」处理。
 */
export function ownServerProcSig(worktree: string | null | undefined): string | null {
  const root = (worktree ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  return root ? `${root}/server/bin/server.ts` : null
}

// ══════════════════════════════════════════════════════════════════════
// §C4 时间冻结统一入口（OD-12-A，批 G1b）
//
// 设施本体在 `tests/time-freeze.js`（仓库级，小程序轨也用它），本节只做 **TS 侧唯一入口**：
// spec 一律 `import { freezeTime, withFrozenTime } from './helpers.js'`，不再各自
// `import ... from '../../tests/time-freeze.js'`——入口分叉过一次已经付过代价（同一份时钟
// 补丁有两个调用面，判据只能盯住一个）。静态判据见 `tests/test_time_family.py §OD-12A`。
//
// ⚠️ 边界（比用法更重要，误用比不冻更糟）：这里冻的只有 **JS 侧** 的 `Date`。MySQL 侧的
//   `NOW()`／`CURRENT_TIMESTAMP`／`ON UPDATE CURRENT_TIMESTAMP`／`CURDATE()` 不受控。
//   ⇒ 只要一枚断言同时依赖「JS 算出的时间」和「DB 生成或按 DB 时钟比较的时间」就**禁止冻结**：
//   冻了不会变稳，只会把两侧时钟人为错开（稳定地错）。反证在 freeze_time.spec.ts
//   「DB 侧时钟不受控」那枚用例——它是真库跑出来的，不是注释。
//
// 另两条硬规则（设施里已实现，入口这里复述是因为它们是「为什么我的用例没红」的答案）：
//   · 必须显式给时刻（冻到真实 now＝没冻）；
//   · 禁止嵌套冻结（内层 restore 连带抹掉外层冻结＝最坏的一种假绿）。
// ══════════════════════════════════════════════════════════════════════

export interface FrozenClockHandle {
  /** 冻结到的毫秒时间戳（设施返回的值，非再读一次时钟） */
  atMs: number
  /** 还原真实时钟（幂等，可安全重复调用；Japa 侧挂 group.each.teardown） */
  restore(): void
}

/**
 * 冻结 JS 时钟到显式时刻（`YYYY-MM-DDTHH:mm:ss+08:00` 或任意 Date 可解析值／毫秒数）。
 * 调用方必须成对还原：优先 `withFrozenTime()`，或在 `group.each.teardown` 里 `restore()`。
 */
export function freezeTime(at: string | number): FrozenClockHandle {
  const atMs = freezeClock(at)
  return { atMs, restore: () => restoreClock() }
}

/** 在冻结时钟下执行 `fn`，无论成败都还原（首选形态）。 */
export async function withFrozenTime<T>(at: string | number, fn: () => T | Promise<T>): Promise<T> {
  return (await withFrozenClock(at, fn)) as T
}

/** 还原真实时钟（幂等）。给 `group.each.teardown` 这类成对钩子用；用 `freezeTime()` 的返回值
 *  还原也可以，两者等价。 */
export function restoreFrozenTime(): void {
  restoreClock()
}

/** 当前是否处于冻结中（未冻结＝null）。给探针与判据读，不靠「有没有抛」推断状态。 */
export function frozenTimeAt(): number | null {
  return frozenClockAt()
}

/**
 * 跨进程时钟旋钮的**读取口**（批 U3 甲）：返回 `TEST_FIXED_TIME` 的显式时刻，未设＝null。
 *
 * 为什么 spec 侧要读它（而不是直接 `freezeTime()` 了事）：`server/tests/bootstrap.ts:2` 的 server
 * 是独立进程，spec 侧的冻结换不到它 ⇒ 只有「spec 侧与 server 侧钉在同一个值」才真的消除日窗分家。
 * 该值的唯一权威来源就是这个环境变量（server 侧由 `server/tests/server-clock-preload.js` 在
 * `--require` 阶段冻同一枚），spec 侧读它是为了**跟**，不是为了自己决定。
 *
 * 用法（唯一正确形状）：`const FIXED = serverFixedTime()`；非 null 时把本组种子与断言的日/时刻
 * 都从 `FIXED` 起算，并 `group.each.setup(() => freezeTime(FIXED))` 成对挂 teardown；null 时保持
 * 原有走真实时钟的写法。**别在没开旋钮时用固定字面量**——那会静默把两侧错开（DB／server 侧仍走
 * 真实墙钟）。粒度提醒：旋钮＝整轮套件级（server 一次起、全 suite 共享），不是单枚 spec 级。
 */
export function serverFixedTime(): string | null {
  const raw = (process.env.TEST_FIXED_TIME ?? '').trim()
  return raw === '' ? null : raw
}

// ══════════════════════════════════════════════════════════════════════
// §D 并发套件 / 开发服务实例探测（把「并发假红」从人工记忆变成机器横幅）
//
// 已实证的假红来源：另一个 worktree 的 `bin/server.ts --watch` 开发实例连着同一个本机
// MySQL（它不参与注册表，光查注册表看不见它），以及并发 Japa/MP 会话互删测试库。
// 判据：注册表 end_at IS NULL 的行（经 §A 身份复核才算活）＋进程表里的 bin/server.ts。
// 默认只警告不阻断（老板确实会并行开会话）；`SUITE_ISOLATION_STRICT=1` 才硬失败。
// ══════════════════════════════════════════════════════════════════════

export interface ConcurrentSuiteReport {
  probeAvailable: boolean
  probeDetail?: string
  /** 注册表里判定为「活的」其它会话（已做身份复核，排除本 pid） */
  competitors: Array<{
    pid: number; suite: string; env: string; db_name: string | null; start_at: number
    worktree: string | null; token: string | null; cmdline: string
  }>
  /** 进程表里的 server 实例（含不在注册表的 dev/watch 进程＝已实证的假红来源） */
  devServers: Array<{ pid: number; worktree: string | null; watch: boolean; cmdline: string }>
  /** 因证据不足而按 LIVE 处理的登记行数（供横幅说明判据降级面） */
  unverifiable: number
}

const SERVER_TS_RE = /(\S+)\/bin\/server\.ts/

/** 从 server 进程命令行反推它所属的 worktree（…/<worktree>/server/bin/server.ts） */
function worktreeFromCmdline(cmdline: string): string | null {
  const m = cmdline.match(SERVER_TS_RE)
  if (!m) return null
  return m[1]!.replace(/\\/g, '/').replace(/\/server$/, '')
}

export async function detectConcurrentSuites(
  conn: any,
  opts: { selfPid: number; registryDb?: string; registryTable?: string; lookbackMs?: number },
): Promise<ConcurrentSuiteReport> {
  const regDb = opts.registryDb ?? 'test_run_registry'
  const regTable = opts.registryTable ?? 'test_runs'
  const lookbackMs = opts.lookbackMs ?? Number(process.env.SUITE_ISOLATION_LOOKBACK_MS ?? 6 * 3600_000)
  const snap = snapshotProcesses()
  const report: ConcurrentSuiteReport = {
    probeAvailable: snap.available, probeDetail: snap.detail,
    competitors: [], devServers: [], unverifiable: 0,
  }

  const [rows] = await conn.query(
    `SELECT pid, suite, env, db_name, start_at, IFNULL(proc_sig,'') AS proc_sig,
            IFNULL(worktree,'') AS worktree, IFNULL(host_id,'') AS host_id
       FROM \`${regDb}\`.\`${regTable}\`
      WHERE end_at IS NULL AND db_name IS NOT NULL AND pid <> ? AND start_at > ?
      ORDER BY start_at DESC LIMIT 80`,
    [opts.selfPid, Date.now() - lookbackMs],
  )
  const localHost = os.hostname()
  for (const r of rows as any[]) {
    // 跨机器写入的登记行：本机 pid 表对它毫无意义 → 不参与判定（也无法据此删库）
    if (r.host_id && r.host_id !== localHost) continue
    const verdict = classifyRegistration(Number(r.pid), r.proc_sig || null, snap)
    if (verdict === 'UNVERIFIED') { report.unverifiable += 1; continue }
    if (verdict === 'LIVE') {
      report.competitors.push({
        pid: Number(r.pid), suite: String(r.suite), env: String(r.env ?? ''),
        db_name: r.db_name ? String(r.db_name) : null, start_at: Number(r.start_at),
        worktree: r.worktree ? String(r.worktree) : null,
        token: r.proc_sig ? String(r.proc_sig) : null,
        cmdline: snap.byPid.get(Number(r.pid)) ?? '',
      })
    }
  }

  // 不在注册表里的 server 实例（dev --watch 是最典型的一类）：只有进程表能看见
  const knownPids = new Set<number>([opts.selfPid, ...report.competitors.map((c) => c.pid)])
  for (const [pid, cmdline] of snap.byPid) {
    if (!cmdline.includes('bin/server.ts')) continue
    if (knownPids.has(pid)) continue
    report.devServers.push({
      pid,
      worktree: worktreeFromCmdline(cmdline),
      watch: /--watch\b/.test(cmdline),
      cmdline,
    })
  }
  return report
}

/** 并发探测横幅文本（单一文案源，Japa 与小程序跑器共用） */
export function formatConcurrencyBanner(report: ConcurrentSuiteReport): string {
  const lines: string[] = []
  lines.push('┌─ [并发探测] 同机存在其它测试会话 / server 实例 ─────────────────────')
  for (const c of report.competitors) {
    lines.push(
      `│  竞争会话 pid=${c.pid} suite=${c.suite} db=${c.db_name ?? '?'} ` +
      `worktree=${c.worktree ?? '未登记'} 起于 ${new Date(c.start_at).toLocaleString()}`,
    )
  }
  for (const d of report.devServers) {
    lines.push(
      `│  ${d.watch ? '⚠️ watch 开发实例' : 'server 实例'} pid=${d.pid} worktree=${d.worktree ?? '未知'}` +
      (d.watch ? '（不在注册表内：它会连本机 MySQL 读写，是「单跑绿、合跑红」假红的第一候选来源）' : ''),
    )
  }
  if (report.unverifiable > 0) {
    lines.push(`│  另有 ${report.unverifiable} 条登记行无法验证身份（按 LIVE 处理：不删它的库、也不判它抢跑）`)
  }
  if (!report.probeAvailable) {
    lines.push(`│  进程探针不可用（${report.probeDetail ?? '未知原因'}）：本轮只能依赖注册表判据`)
  }
  lines.push('│  判据：出现以上任一竞争者时，红点先「隔离单跑」复核（JAPA_FILES=<spec> 或单文件 node --test），')
  lines.push('│          单跑绿＝并发争用假红、不算回归；单跑仍红才按真实 Bug 五步闭环处理。')
  lines.push('│          想让并发直接失败：SUITE_ISOLATION_STRICT=1。')
  lines.push('└──────────────────────────────────────────────────────────────')
  return lines.join('\n')
}
