// server/scripts/run_japa_shards.mjs
// （各自一套测试库 + 各自 spawn 一个 server），用于把单进程 suite 墙钟按核数摊薄。
//
// 累计成本最轻的片。LPT 的最坏片上界＝最优解 ×(4/3 − 1/(3K))，代价是零依赖、一次遍历。
// 成本来源＝插桩跑导出的 JSON（`{ "tests/xxx.spec.ts": 毫秒 }`，落 scripts/tmp/，属机器生成物
//
// 与单进程档的关系：默认门禁那趟 `npm run test:japa` 由 `scripts/japa-entry.mjs` 转到本脚本
// （「乙·现在就接进门禁」＝同树实测分片 18.4 s／单进程 51.8 s）；域内裁剪
// （环境带 JAPA_FILES）那条腿仍在单进程上，由入口闸判开。每片都会付一次「前置腿 + 装载腿」
// 固定开销（见 §九.⑮），K 越大固定开销占比越高；而分片的正确性判据（各片计数之和＝单进程档
// 计数）必须逐轮现验，不能靠记忆。
//
// 用法：
//   node scripts/run_japa_shards.mjs --k 4
//   node scripts/run_japa_shards.mjs --k 8 --cost-file ../scripts/tmp/full_per_file_ms.json
//   node scripts/run_japa_shards.mjs --isolate tests/a.spec.ts,tests/b.spec.ts
//   JAPA_SHARD_ARGS="--retries=1" 目前不透传（每片命令行固定），需要时在此扩展。
//
// 退出码＝0 全绿 / 1 产品红 / 2 错峰预检拒跑（未起进程）/ 3 基建红（某片启动即崩、其余片零
// 失败）。2 与 3 是「这条腿没跑成」而非「用例红了」，入口闸 `japa-entry.mjs` 据此回退单进程档。

import { spawn, spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync, mkdirSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { randomBytes } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const REPO_ROOT = path.resolve(SERVER_ROOT, '..')
const TMP_DIR = path.join(REPO_ROOT, 'scripts', 'tmp')

// ---- CLI ----
const argv = process.argv.slice(2)
function opt(name, dflt) {
  const i = argv.indexOf(`--${name}`)
  if (i === -1) return dflt
  return argv[i + 1] ?? dflt
}
const K = Math.max(1, Number(opt('k', '4')) || 1)
const COST_FILE = opt('cost-file', null)
const DRY_RUN = argv.includes('--dry-run')
// 独占片的 spec：自身成本在 group.setup / 子进程播种器里，与兄弟片同跑会互相排队等模板库锁。
// 2026-11-08 曾把 approval_flows.spec.ts 追加为独占片：同一片共用一套测试库，前序 spec 会推进
// `users` 自增号，该 spec 的「非 owner → 403」用例撞上 `users.id` 与 active owner `members.id`
// 同号时稳定红（P1 审批流属主判据越权，见 docs/system/待办.md）。
// 2026-11-09 该洞已在服务层修掉：`ApprovalFlowService.canManageFlow` 改收会话 actor、按
// **openid** 锚取成员行，不再拿 `auth_user.id` 当 `members.id` 用 ⇒ 自增号撞号不再影响判据，
// 该 spec 回归常规池片。独占片因此只剩 seed_integrity（池片数 3 由入口闸给 K=4 保住）。
const ISOLATE = (opt('isolate', 'tests/seed_integrity.spec.ts') || '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)

// ---- 枚举 spec（与 Japa 的 `tests/**/*.spec.ts` 同口径）----
function walkSpecs(dir, prefix = '') {
  const out = []
  for (const ent of readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name)
    const rel = prefix ? `${prefix}/${ent.name}` : ent.name
    if (ent.isDirectory()) out.push(...walkSpecs(abs, rel))
    else if (ent.isFile() && ent.name.endsWith('.spec.ts')) out.push(rel)
  }
  return out.sort()
}
const specs = walkSpecs(path.join(SERVER_ROOT, 'tests')).map((p) => `tests/${p}`)

// ---- 成本表 ----
// 接受两种形态：插桩档导出的 `{ "tests/x.spec.ts": [ms, 用例数, 组数] }`，以及
// 扁平的 `{ "tests/x.spec.ts": ms }`。取第一枚数＝该文件的 Σ 单用例 + 首组空档。
function loadCosts() {
  const costs = new Map()
  if (COST_FILE) {
    const raw = JSON.parse(readFileSync(path.resolve(REPO_ROOT, COST_FILE), 'utf-8'))
    for (const [k, v] of Object.entries(raw)) {
      const key = k.replace(/^.*?tests\//, 'tests/')
      const n = Array.isArray(v) ? Number(v[0]) : Number(v)
      if (Number.isFinite(n) && n >= 0) costs.set(key, n)
    }
  }
  const all = [...costs.values()]
  const nonzero = all.filter((n) => n > 0).sort((a, b) => a - b)
  // 成本表里没有这份 spec（新建／改名）⇒ 取「已实测非零成本的中位数」作代理，宁可高估一档，
  // 避免把一份重文件塞进本已最轻的片里。全 0 成本＝该文件无用例可计时，不参与中位数。
  const median = nonzero.length ? nonzero[Math.floor(nonzero.length / 2)] : 0
  const missing = []
  const priced = specs.map((s) => {
    if (costs.has(s)) return { file: s, ms: costs.get(s), src: 'measured' }
    missing.push(s)
    const bytes = statSync(path.join(SERVER_ROOT, s)).size
    return { file: s, ms: median || Math.max(1, Math.round(bytes / 1024)), src: median ? 'median' : 'bytes' }
  })
  return { priced, missing }
}

const { priced, missing } = loadCosts()

const isolated = priced.filter((p) => ISOLATE.includes(p.file))
const pooled = priced.filter((p) => !ISOLATE.includes(p.file))

const shards = isolated.map((p, i) => ({ label: `iso-${i + 1}`, files: [p.file], ms: p.ms }))
const poolCount = Math.max(1, K - shards.length)
for (let i = 0; i < poolCount; i++) shards.push({ label: `pool-${i + 1}`, files: [], ms: 0 })

for (const p of [...pooled].sort((a, b) => b.ms - a.ms)) {
  // 只在池片里挑最轻的一枚；独占片不参与追加（它那一格的存在意义＝不与兄弟同片）
  const pool = shards.filter((s) => !ISOLATE.includes(s.files[0] ?? ''))
  let target = pool.reduce((a, b) => (b.ms < a.ms ? b : a))
  target.files.push(p.file)
  target.ms += p.ms
}
for (const s of shards) s.files.sort()
const used = shards.filter((s) => s.files.length > 0)

const planPath = path.join(TMP_DIR, 'japa_shard_plan.json')
mkdirSync(TMP_DIR, { recursive: true })
writeFileSync(
  planPath,
  JSON.stringify(
    {
      k: used.length,
      cost_file: COST_FILE,
      priced_by: missing.length ? 'partial_measured_proxy' : 'measured',
      specs_total: specs.length,
      longest_shard_ms: Math.max(...used.map((s) => s.ms)),
      shards: used.map((s) => ({ label: s.label, ms: s.ms, files: s.files })),
    },
    null,
    2,
  ),
)

console.log(
  `[shards] ${specs.length} 份 spec → ${used.length} 片（成本源＝${missing.length ? '实测缺号取代理' : '全实测'}，` +
    `缺实测 ${missing.length} 份；最重片 ${Math.max(...used.map((s) => s.ms))} ms；计划落 ${planPath}）`,
)
for (const s of used) console.log(`  ${s.label}: ${s.files.length} 份 / ${s.ms} ms`)
if (DRY_RUN) {
  console.log('[shards] --dry-run：未起任何进程')
  process.exit(0)
}

// ---- 起跑 ----
// 分片吃的是空闲核。1 分钟负载已经高于核数时，K 片只会把争用税摊成 K 份（加速比归零，
// 且每片多付一次固定开销），所以这里默认拒绝起跑，`--force` 显式覆盖。
{
  const cores = os.availableParallelism?.() ?? os.cpus().length
  const load1 = os.loadavg()[0]
  const ratio = cores > 0 ? load1 / cores : 0
  if (ratio >= 1 && !argv.includes('--force')) {
    console.error(
      `[shards] ⏳ 拒跑：1 分钟负载 ${load1.toFixed(2)}／${cores} 核＝压力比 ${ratio.toFixed(2)}。` +
        '超载窗口分片换不到秒数，确要起跑加 --force',
    )
    process.exit(2)
  }
  console.log(`[shards] 错峰预检通过：压力比 ${ratio.toFixed(2)}（load ${load1.toFixed(2)}／${cores} 核）`)
}

const startedAt = Date.now()
// 起片错峰：K 片同时开跑＝K 次「建库克隆」同时打本机一台 MySQL。
//  门禁内实测（Japa 腿与 pytest 并行段、MP 分片腿同窗）：4 片 × 每片 4 条克隆连接
// ＝16 条同窗争一台库 ⇒ 单片模板克隆从 23.7 s 涨到 68 s、建库总初始化 153 s，超过
// `bootstrap.ts` 的 health 窗口 ⇒ 两片「启动即崩」（零计数）。
// 处置＝逐片间隔 400 ms 起，摊平克隆风暴（代价最坏 (K−1)×0.4 s，远小于一次整趟回退的 ≈50 s）。
//
// 试过又撤掉的一条（禁再走回头路）：把每片的 `CLONE_CONNS` 按片数摊薄（base／K），
// 想让 K 片的**总**连接数与单进程档持平。实测崩溃是没了，但空载档端到端墙钟
// 26 s → **120 s**（4.6×）：137 表的克隆被压到单条连接上就退化成串行逐表拷，
// 每片建库初始化涨到 25–55 s。**分片省下的是 CPU 侧的用例时间，建库是每片必付的固定成本**，
// 摊薄连接＝拿固定成本的 4.6× 去换一次争用崩溃，方向错了。正解在窗口侧：
// health 窗口按负载自适应（`bootstrap.ts` 消费 `load_timeout.ts` 同一枚压力比读数），
// 空载仍是 60 s（零行为漂移），只有机器真被压满才放宽。
const SHARD_STAGGER_MS = 400

function startShard(s) {
  const logPath = path.join(TMP_DIR, `japa_shard_${s.label}.log`)
  const child = spawn(process.execPath, ['--import', 'tsx', 'tests/run_japa.ts'], {
    cwd: SERVER_ROOT,
    env: {
      ...process.env,
      // 每片一枚 8 位 hex ⇒ 测试库名 test_japa_<hex> 互不相同（bootstrap ①）
      _RUN_ID: randomBytes(4).toString('hex'),
      // 本片自己的运行日志＝本片 test_runs 行的 log_path。上层（pre-commit）把 _REG_LOG_PATH
      // 传的是整趟门禁那一份，分片下四个 run 行各指一份片日志才查得到东西。
      _REG_LOG_PATH: logPath,
      // 并发探测的回看窗关到零：兄弟片是本脚本按设计起的，不是需要点名的抢跑者
      SUITE_ISOLATION_LOOKBACK_MS: '1',
      JAPA_FILES: s.files.join(','),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  const chunks = []
  child.stdout.on('data', (d) => chunks.push(d))
  child.stderr.on('data', (d) => chunks.push(d))
  const done = new Promise((resolve) => {
    child.on('close', (code) => {
      const text = Buffer.concat(chunks).toString('utf-8')
      writeFileSync(logPath, text)
      resolve({ shard: s, rc: code ?? 1, logPath, text })
    })
  })
  console.log(`  ▶ ${s.label} 起跑（${s.files.length} 份，日志 ${logPath}）`)
  return done
}

const runs = []
for (let i = 0; i < used.length; i++) {
  if (i > 0) await new Promise((r) => setTimeout(r, SHARD_STAGGER_MS))
  runs.push(startShard(used[i]))
}

const results = await Promise.all(runs)

// ---- 汇总：按 Japa 的 `Tests …` 行取计数，并自证「各片之和＝单进程档总数」的比对面 ----
function counts(text) {
  const m = text.match(/^\s*Tests\s+(.*)$/m)
  const out = { passed: 0, failed: 0, skipped: 0, unknown: 0 }
  if (!m) {
    out.unknown = 1
    return out
  }
  for (const [, n, kind] of m[1].matchAll(/(\d+)\s+(passed|failed|skipped|regression|flaky)/g)) {
    if (kind === 'regression') out.failed += Number(n)
    else out[kind] = (out[kind] ?? 0) + Number(n)
  }
  return out
}

let total = { passed: 0, failed: 0, skipped: 0 }
let unparsed = 0
console.log('\n[shards] 各片结果：')
for (const r of results) {
  const c = counts(r.text)
  r.counts = c
  unparsed += c.unknown
  total.passed += c.passed
  total.failed += c.failed
  total.skipped += c.skipped
  const status = r.rc === 0 && c.unknown === 0 ? 'ok' : 'FAIL'
  console.log(
    `  ${status} ${r.shard.label}: rc=${r.rc} passed=${c.passed} failed=${c.failed} skipped=${c.skipped}` +
      `${c.unknown ? ' （Tests 行未解析到，见日志）' : ''} 日志 ${r.logPath}`,
  )
}

// ---- 基建红自愈：只重跑「启动即崩、零计数」那片，绝不整趟重跑 ----
// 为什么不在入口闸整趟回退：门禁里 Japa 腿与 pytest 并行段、MP 分片腿同窗抢核，崩一片后再跑一遍
// 全量＝同时多养一个 server＋一套测试库，兄弟腿被挤红的实测代价（门禁内＝MP 腿
// fail 1→6）远大于分片省下的秒数。故这里串行补跑崩掉那片的文件，跑通即视为该片绿。
// 边界＝只在「其余片零失败」时自愈；一旦有任何 failed>0 就是产品红，原样 exit 1、不掩盖。
const crashed = results.filter((r) => r.counts.unknown > 0)
if (crashed.length > 0 && total.failed === 0) {
  console.log(
    `\n[shards] 基建红自愈：${crashed.length} 片启动即崩（零计数），串行补跑其文件（已通过的片不重跑）`,
  )
  for (const r of crashed) {
    const retryLog = path.join(TMP_DIR, `japa_shard_${r.shard.label}_retry.log`)
    const rr = spawnSync(process.execPath, ['--import', 'tsx', 'tests/run_japa.ts'], {
      cwd: SERVER_ROOT,
      env: {
        ...process.env,
        _RUN_ID: randomBytes(4).toString('hex'),
        _REG_LOG_PATH: retryLog,
        SUITE_ISOLATION_LOOKBACK_MS: '1',
        JAPA_FILES: r.shard.files.join(','),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf-8',
    })
    const text = `${rr.stdout ?? ''}${rr.stderr ?? ''}`
    writeFileSync(retryLog, text)
    const c = counts(text)
    unparsed -= r.counts.unknown
    r.counts = c
    // 补跑的结果就是这片的最终结果：rc 必须一并覆盖，否则下面的退出码腿仍读到首跑那个非零 rc，
    // 自愈明明跑通了整趟还判红（门禁内实测踩中＝合计 2953／failed 0／未解析片 0
    // 却 exit 1）。
    r.rc = rr.status ?? 1
    total.passed += c.passed
    total.failed += c.failed
    total.skipped += c.skipped
    unparsed += c.unknown
    console.log(
      `  ↻ ${r.shard.label} 补跑 rc=${rr.status ?? 1} passed=${c.passed} failed=${c.failed} ` +
        `skipped=${c.skipped}${c.unknown ? ' （仍零计数＝基建红坐实，交入口闸回退）' : ''} 日志 ${retryLog}`,
    )
  }
}

console.log(
  `\n[shards] 合计 passed=${total.passed} failed=${total.failed} skipped=${total.skipped} ` +
    `未解析片=${unparsed} 端到端墙钟=${Date.now() - startedAt} ms（单进程档对比用同一棵树现跑，不引用历史读数）`,
)
// 退出码口径（入口闸 `japa-entry.mjs` 按此分流，禁混用）：
//   0＝全绿；1＝产品红（任一 failed>0，或片内有计数却非零失败）；
//   2＝错峰预检拒跑（机器超载，起跑前）；
//   3＝**基建红**＝某片连一行 `Tests …` 都没打出来（启动即崩），而其余片零失败。
// 3 与 1 必须分开：这是「这条腿没跑成」而不是「用例红了」。启动即崩的两种已实证形态＝
// ① 引导文件被 Japa 按文件名重排、app 单例没 boot（K-14，已在 `tests/run_japa.ts` 修根，
//    守卫 `tests/test_japa_execution_guard.py`）；② 克隆风暴把建库拖过 health 窗口
//    （处置＝上面的起片错峰＋`bootstrap.ts` 的 health 窗口按负载自适应）。
// 两种都抛在引导／hook 期、不计入用例聚合。
// 兜住它的腿有两层：本文件的串行补跑（只补崩掉那片），补不回来才由入口闸换单进程腿重跑。
// 反之只要有一枚 failed>0 就照旧走 1，绝不把产品红洗成基建红。
if (total.failed > 0) process.exit(1)
if (unparsed > 0) process.exit(3)
if (results.some((r) => r.rc !== 0)) process.exit(1)
process.exit(0)
