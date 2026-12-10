#!/usr/bin/env node
// mp_shard_plan.mjs —— miniprogram 测试分片的「按实测耗时均衡」规划器（效率审计 P0）。
//
// 为什么存在：`node --test --test-concurrency=1` 让 145 个文件跑在一把共享测试库上，全量墙钟
// 约 12 分钟；实测 4 片各自独立库可加速到 2.28×（拐点，6 片反而更慢）。但**均衡方式**有硬约束：
// 静态用例数与文件大小都**不能**用作分片依据——实测相关系数仅 0.449、偏差 −39%~−69%，
// 因为用例由 harness 循环/矩阵动态展开，静态计数系统性低估（审计档 §2.4）。
// 本模块只认成本表里的 `ms`，成本缺失或内容哈希不匹配 ⇒ 视为未知、走轮转，跑完由
// `--backfill` 回填，下一轮自动变准。
//
// 用法：
//   node scripts/mp_shard_plan.mjs plan     <N> <costJson> <file...>   # 每行输出 "<片号>\t<文件>"
//   node scripts/mp_shard_plan.mjs backfill <costJson> [--n-shards=<N>] <tapLog...>  # 回填实测耗时
//
// 确定性：文件先按名字典序排；已知成本按 (ms 降序, 名字升序) 做 LPT 贪心，未知成本按名字序
// 轮转补到当前最空闲片。同一输入必得同一输出（门禁可复现）。
//
// 口径旗标（第十二批，「缺省保留 4，本系统 macOS 改为 8」的同批前置）：
//   同一条文件的实测墙钟**随并行度膨胀**——第十一批现查（审计档 §20.7 发现①）：
//   N=4 口径表合计 486.5s ↔ N=8 口径同树同批 660.5s（＋36%），位级同步项也一起涨
//   （flush 78→101ms、resetDb 30→68ms）。CI/其他机仍按 4 片 ⇒ 一张表里会同时存在两种口径的历史值。
//   因此 backfill 给本轮实测到的每条成本打 `n`（＝该片数下的实测），
//   plan 只认 `entry.n === 本次 N` 的值；**不带旗标＝口径未知＝当未知走轮转**
//   （宁退化不误用：拿 N=8 的膨胀值去装 4 片的箱，等于把权重整体抬高后再比大小）。
//   顶层 `n_shards` 只作「最近一轮回填口径」的自描述，供体检/台账读，不参与判据。
//
// ── v2 分槽（，待办 P3「MP 成本表按并行度 N 出槽位」行）────────────
//   v1 的形状是「扁平 files 映射＋逐条 n 旗标」，plan 只认同口径条——这挡住了**误用**，
//   但 backfill 的合并是整表覆盖式：换并行度跑一轮，上一档 N 的实测值就被冲掉，再换回来
//   LPT 全部重新学（v1 的第 68 行待办原话：「挡住的是误用而不是丢失」）。
//   v2 把表按并行度分槽：`by_n: { "4": {files:{…}}, "8": {files:{…}} }`。
//     · plan 只读 `by_n[String(N)].files`，没有该槽 ⇒ 全轮转（与 v1「无同口径值」同判）；
//     · backfill 只写本次声明的那一槽，别的槽原样保留 ⇒ 换档再换回，旧学习成果还在；
//     · 剪枝仍是**全局**承诺（任何槽里已不在盘上的条目都删）——「表条目数 ↔ 盘上文件数」
//       这条体检口径不因分槽而失真；
//     · v1 旧表读入时按逐条 `n` 旗标分诊进槽；不带旗标的条目**丢弃**（v1 时代 plan 就不用它们，
//       留着只会让「迁移保留了数据」这句话撒谎）；
//     · 未声明 `--n-shards` 的回填**不写表**（v2 下没有归属槽；v1 的「静默写一条不带旗标的」
//       正是宁缺勿误用要禁的形态）。
//   CLI 两个子命令的签名一字未动（载体 run-miniprogram-tests.sh 恒带 --n-shards）。

import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HASH_LEN = 12
const SCHEMA_ID = 'mp-shard-cost/v2'
const LEGACY_SCHEMA_ID = 'mp-shard-cost/v1'

function die(msg, rc = 2) {
  console.error(`[mp-shard-plan] ${msg}`)
  process.exit(rc)
}

function emptyDoc() {
  return { schema: SCHEMA_ID, unit: 'ms', by_n: {} }
}

/** 把 v1 扁平表（files + 逐条 n）按旗标分诊进 v2 的 by_n 槽；不带 n 的条目丢弃。 */
function migrateLegacy(doc) {
  const byN = {}
  let dropped = 0
  for (const [file, entry] of Object.entries(doc.files || {})) {
    if (entry && Number.isInteger(entry.n)) {
      const key = String(entry.n)
      byN[key] = byN[key] || { files: {} }
      byN[key].files[file] = entry
    } else {
      dropped++
    }
  }
  return { doc: { schema: SCHEMA_ID, unit: 'ms', by_n: byN }, dropped }
}

function readCost(costPath) {
  if (!fs.existsSync(costPath)) return emptyDoc()
  let doc
  try {
    doc = JSON.parse(fs.readFileSync(costPath, 'utf8'))
  } catch (e) {
    // 成本表坏掉只影响「均衡质量」，不影响正确性 ⇒ 退化为全轮转，但必须说一声
    console.warn(`[mp-shard-plan] ⚠️ 成本表不可解析（按无成本轮转跑）: ${e.message}`)
    return emptyDoc()
  }
  if (doc.schema === SCHEMA_ID && doc.by_n && typeof doc.by_n === 'object') {
    return { schema: SCHEMA_ID, unit: doc.unit || 'ms', by_n: doc.by_n }
  }
  if (doc.schema === LEGACY_SCHEMA_ID || (!doc.schema && doc.files && typeof doc.files === 'object')) {
    // v1（或更老的无 schema 手工表）⇒ 迁移分诊；不带 n 的条目按 v1 语义本来就不参与 LPT
    const { doc: migrated, dropped } = migrateLegacy(doc)
    if (dropped > 0) {
      console.warn(
        `[mp-shard-plan] ℹ️ v1 表迁移：${dropped} 条不带口径旗标的旧成本已丢弃（v1 时代即不参与 LPT）`,
      )
    }
    return migrated
  }
  console.warn(`[mp-shard-plan] ⚠️ 成本表 schema=${doc.schema} 与本页 ${SCHEMA_ID} 不符（按无成本轮转跑）`)
  return emptyDoc()
}

function shaOf(file) {
  try {
    return createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, HASH_LEN)
  } catch {
    return null
  }
}

/**
 * 取该文件的实测耗时；内容哈希不匹配＝成本过期，返回 null（宁当未知）。
 *
 * 不相等、或压根没带旗标（历史表/手工表）⇒ 一律当未知：成本值随并行度膨胀，
 * 跨口径直接套 LPT 会把权重整体带偏（见本文件头「口径旗标」段）。
 */
export function measuredMs(entry, hash, nShards) {
  if (!entry || typeof entry.ms !== 'number' || !Number.isFinite(entry.ms) || entry.ms < 0) return null
  if (typeof entry.sha !== 'string' || entry.sha.length === 0) return null
  if (!hash || entry.sha !== hash) return null
  if (!Number.isInteger(entry.n) || entry.n !== nShards) return null
  return entry.ms
}

/**
 * 「已知」的门槛含**同口径**（见 measuredMs）——表里全是别的 N 的值时，本函数自然
 * 退化成全轮转，跑完 backfill 带着本次 N 回填，下一轮就认账（自举证路径）。
 * @param {string[]} files 待分片文件
 * @param {Record<string, {sha:string,ms:number,n:number}>} costs 该并行度槽的 files 映射
 * @param {number} n 本次并行度
 * @returns {Array<{file:string,shard:number,ms:number|null}>}
 */
export function plan(files, costs, n) {
  const total = files.length
  if (total === 0) return []
  const shardCount = Math.min(Math.max(1, n), total)
  const sorted = files.slice().sort()
  const loads = new Array(shardCount).fill(0)
  const rows = []

  const known = []
  const unknown = []
  for (const f of sorted) {
    const ms = measuredMs(costs[f], shaOf(f), n)
    if (ms === null) unknown.push(f)
    else known.push({ f, ms })
  }

  // LPT：耗时降序依次放进当前最空的片
  known.sort((a, b) => (b.ms - a.ms) || (a.f < b.f ? -1 : 1))
  for (const { f, ms } of known) {
    let s = 0
    for (let i = 1; i < shardCount; i++) if (loads[i] < loads[s]) s = i
    loads[s] += ms
    rows.push({ file: f, shard: s, ms })
  }

  // 未知成本：纯轮转（审计给的自举路径＝「先轮转跑，再把实测耗时回填」），
  // 入口取当前最空的片再循环——否则已知成本把片 0 压满时，未知件仍会砸回片 0。
  let cursor = 0
  for (let i = 1; i < shardCount; i++) if (loads[i] < loads[cursor]) cursor = i
  for (const f of unknown) {
    rows.push({ file: f, shard: cursor, ms: null })
    cursor = (cursor + 1) % shardCount
  }

  return rows
}

function cmdPlan(argv) {
  const n = Number(argv[0])
  if (!Number.isInteger(n) || n < 1) die(`片数必须是 ≥1 的整数，当前 ${JSON.stringify(argv[0])}`)
  const costPath = argv[1]
  const files = argv.slice(2)
  if (!costPath) die('缺少成本表路径')
  if (files.length === 0) die('没有待分片的测试文件')
  const doc = readCost(costPath)
  // v2 分槽：只读本次并行度那一槽；没有该槽 ⇒ 等价于无成本表（全轮转）。
  const slot = doc.by_n[String(n)]
  const slotFiles = slot && slot.files && typeof slot.files === 'object' ? slot.files : {}
  const rows = plan(files, slotFiles, n)
  for (const r of rows) {
    process.stdout.write(`${r.shard}\t${r.file}\n`)
  }
  //   否则下一批只看「腿变慢了」会去查测试本身。判据是「同口径且哈希新鲜的条数」。
  const honoured = rows.filter((r) => r.ms !== null).length
  const calibers = Object.keys(doc.by_n).sort((a, b) => Number(a) - Number(b))
  if (honoured === 0 && files.length > 1) {
    console.warn(
      `[mp-shard-plan] ℹ️ 本轮 N=${n} 没有一条同口径成本（表内已有槽 ${
        calibers.length ? `N=${calibers.join('/N=')}` : '空'
      }）⇒ 按无成本轮转装箱；跑完带 --n-shards=${n} 回填，下一轮起走 LPT`,
    )
  } else {
    console.warn(
      `[mp-shard-plan] 本轮 N=${n}·同口径成本 ${honoured}/${files.length} 条参与 LPT 装箱` +
        `（表内已有槽 ${calibers.length ? `N=${calibers.join('/N=')}` : '空'}）`,
    )
  }
}

/**
 * 从成本标记 TSV 解析「文件 → 实测墙钟」。
 *
 * 形态（由 tests/miniprogram/cost-mark.mjs 写出，经 `node --import` 在每个测试文件子进程预加载；
 * 两行一组）：
 *   S\t<仓库相对路径>\t<Date.now()>   ← 该文件所在子进程起跑
 *   E\t<仓库相对路径>\t<Date.now()>   ← 该子进程退出（E−S 即该文件墙钟）
 *
 * 只认 S/E 两种 kind 是**接口契约**：同一份 TSV 里还会有 harness.js 位级计时写的
 *   `P\t<phase>\t<累计 ms>\t<次数>\t<文件>` 行（第十一批），它们是跨进程累计量、
 *
 * 通路变迁：原 `parseTapCosts` 只认文件级 `# Subtest:`，而本配置下 TAP 是
 * 扁平的（subtest 名是用例名，无文件级嵌套，§9.10 实测）⇒ 解析恒空 ⇒ 成本表从不生成、
 * LPT 从未生效。本函数与标记段同批加入，是生产实际走的那条路。
 *
 * 缺失 E 行（进程被强杀等）时的回落：用「下一行 S 的时间」减去本行 S；仍算不出则丢弃
 * （宁当未知走轮转，也不许拿估算值当实测）。
 */
export function parseCostMark(text) {
  const marks = []
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!line) continue
    const p = line.split('\t')
    if (p.length < 3) continue
    const kind = p[0]
    if (kind !== 'S' && kind !== 'E') continue
    const file = p[1]
    const ts = Number(p[2])
    if (!file || !Number.isFinite(ts) || ts < 0) continue
    marks.push({ kind, file, ts })
  }

  const out = {}
  const take = (file, ms) => {
    if (!Number.isFinite(ms) || ms < 0) return
    // 同一文件多次出现（多片日志合并）取最大值：关键路径由最慢一次决定
    if (!(file in out) || ms > out[file]) out[file] = Math.round(ms)
  }

  // ① 优先用配对的 S…E（同一文件最近一次未闭合的 S）
  const open = new Map()
  for (const m of marks) {
    if (m.kind === 'S') open.set(m.file, m.ts)
    else if (open.has(m.file)) {
      take(m.file, m.ts - open.get(m.file))
      open.delete(m.file)
    }
  }
  // ② 未闭合的 S：用「下一个 S 的时间」兜底（片内 --test-concurrency=1 保证串行）
  const starts = marks.filter((m) => m.kind === 'S')
  for (let i = 0; i < starts.length; i++) {
    if (!open.has(starts[i].file)) continue // 已被 ① 闭合
    if (i + 1 >= starts.length) continue // 最后一个：没有下一行可差分 ⇒ 宁缺勿估算
    take(starts[i].file, starts[i + 1].ts - starts[i].ts)
  }
  return out
}

/** 从 node --test 的 TAP 日志提取「文件 → 实测 ms」。 */
export function parseTapCosts(logText) {
  const out = {}
  const lines = logText.split(/\r?\n/)
  let current = null
  for (const line of lines) {
    // 顶层子测试头：`# Subtest: tests/miniprogram/xxx.test.js`
    const m = /^# Subtest:\s*(\S.*\.test\.js)\s*$/.exec(line)
    if (m) {
      current = m[1]
      continue
    }
    if (current) {
      const d = /^\s*duration_ms:\s*([\d.]+)/.exec(line)
      if (d) {
        const ms = Math.round(Number(d[1]))
        // 同名文件多次出现（重试/多片日志合并）取最大值：关键路径由最慢一次决定
        if (!out[current] || ms > out[current]) out[current] = ms
        current = null
      }
    }
  }
  return out
}

function cmdBackfill(argv) {
  // 口径旗标：`--n-shards=<N>` 声明「这批实测值产生于几片并行」。
  //   v2 起它是**写表的唯一钥匙**：不带就不知道写进哪个槽，宁可不写（见文件头 v2 段）。
  let declaredN = null
  const positional = []
  for (const a of argv) {
    if (a.startsWith('--n-shards=')) {
      const v = Number(a.slice('--n-shards='.length))
      if (!Number.isInteger(v) || v < 1) die(`--n-shards 必须是 ≥1 的整数：${JSON.stringify(a)}`)
      declaredN = v
    } else if (a === '--n-shards') {
      die('--n-shards 需要等号形态（--n-shards=<N>），不接受分离参数')
    } else {
      positional.push(a)
    }
  }
  const costPath = positional[0]
  const logs = positional.slice(1)
  if (!costPath) die('backfill 缺少成本表路径')
  if (logs.length === 0) die('backfill 缺少 TAP 日志路径')
  // v2：未声明 --n-shards ⇒ 无归属槽，整轮回填不落笔（文件头 v2 段：
  //   v1 的「静默写一条不带旗标的」正是宁缺勿误用要禁的形态）。
  if (declaredN === null) {
    console.warn('[mp-shard-plan] ⚠️ 本轮回填未声明 --n-shards ⇒ v2 下无归属槽，不写表（宁缺勿误用）')
    return
  }
  const doc = readCost(costPath)
  // 各槽深拷贝（只拷到 files 层；条目本体在写侧整条替换），只写本次声明的那一槽，
  //   别的槽原样保留 ⇒ 换档再换回，旧学习成果还在（文件头 v2 段第 2 条）。
  const byN = {}
  for (const [k, slot] of Object.entries(doc.by_n || {})) {
    byN[k] = { files: { ...((slot && slot.files) || {}) } }
  }
  const slotKey = String(declaredN)
  byN[slotKey] = byN[slotKey] || { files: {} }
  const merged = byN[slotKey].files
  let updated = 0
  const today = new Date().toISOString().slice(0, 10)
  for (const log of logs) {
    if (!fs.existsSync(log)) {
      console.warn(`[mp-shard-plan] ⚠️ 日志不存在，跳过: ${log}`)
      continue
    }
    // 优先走 reporter TSV（精确 per-file）；缺失才回落 TAP 解析（扁平 TAP 恒空，仅保兼容）
    const markPath = `${log}.cost.tsv`
    const costs = fs.existsSync(markPath)
      ? parseCostMark(fs.readFileSync(markPath, 'utf8'))
      : parseTapCosts(fs.readFileSync(log, 'utf8'))
    for (const [file, ms] of Object.entries(costs)) {
      if (!fs.existsSync(file)) continue // 日志里的路径已不在盘上（改名/删除）
      const sha = shaOf(file)
      if (!sha) continue
      merged[file] = { sha, ms, at: today, n: declaredN }
      updated++
    }
  }
  if (updated === 0) {
    console.warn('[mp-shard-plan] ⚠️ 未从日志解析到任何 per-file 耗时（TAP 形态变化？成本表保持原样）')
    return
  }
  // 死条目剪枝＝**全局**承诺（第十一批发现＋v2 分槽后跨槽执行）：任何槽里已不在
  //   盘上的条目都删——「表条目数 ↔ 盘上文件数」这条体检口径不因分槽而失真（§19.2 丁）。
  //   判据与写入侧同源＝`fs.existsSync`，相对路径按仓库根解析（本模块的全部调用方都从仓库根起）。
  let pruned = 0
  for (const slot of Object.values(byN)) {
    for (const k of Object.keys(slot.files)) {
      if (!fs.existsSync(k)) {
        delete slot.files[k]
        pruned++
      }
    }
  }
  const next = {
    schema: SCHEMA_ID,
    // n_shards＝最近一轮回填时声明的并行度，只是自描述（供体检/台账读）；
    //   **执法用的是槽位**——plan 只读 by_n[String(N)]，跨槽套用不可能发生。
    n_shards: declaredN,
    // note 每次回填都重写为规范文案：本表是 scripts/tmp 下的机器生成缓存，note 是它的自描述头。
    note:
      'miniprogram 分片成本表：ms＝该文件所在子进程从起跑到退出的实测墙钟（tests/miniprogram/cost-mark.mjs 经 node --import 预加载写 S/E 标记，本模块取差；同一 TSV 里的 P 行＝harness.js 位级计时，本模块按 kind 整行忽略）。均衡只认本表，禁按用例数/字节数（2026-10-02 效率审计 §2.4：与耗时相关系数仅 0.449）。sha＝文件内容哈希，不匹配视为成本过期（走轮转＋本轮回填）。表按并行度分槽（v2，2026-10-16）：by_n 的键＝该槽所有实测值产生时的片数，plan 只读 by_n[N]（本次 N）那一槽——实测值随并行度膨胀（2026-10-11 现查：N=4 口径 486.5s ↔ N=8 口径 660.5s，＋36%，审计档 §20.7 发现①），跨口径套用会把 LPT 权重整体带偏；缺槽＝按无成本轮转，跑完 backfill 自带 --n-shards 补上；未声明 --n-shards 的回填不写表。剪枝是全局的：任何槽里已不在盘上的条目都删。',
    unit: 'ms',
    by_n: Object.fromEntries(
      Object.keys(byN)
        .sort((a, b) => Number(a) - Number(b))
        .map((k) => [
          k,
          {
            files: Object.fromEntries(
              Object.keys(byN[k].files)
                .sort()
                .map((f) => [f, byN[k].files[f]]),
            ),
          },
        ]),
    ),
  }
  fs.mkdirSync(path.dirname(costPath), { recursive: true })
  fs.writeFileSync(costPath, JSON.stringify(next, null, 2) + '\n', 'utf8')
  console.log(
    `[mp-shard-plan] ✅ 成本表回填 ${updated} 条（口径 N=${declaredN}）${
      pruned ? ` · 剪除死条目 ${pruned} 条` : ''
    } → ${costPath}`,
  )
}

function main() {
  const mode = process.argv[2]
  const rest = process.argv.slice(3)
  if (mode === 'plan') cmdPlan(rest)
  else if (mode === 'backfill') cmdBackfill(rest)
  else die(`未知子命令 ${JSON.stringify(mode)}（应为 plan 或 backfill）`)
}

// 直接执行才跑 CLI；被 import（守卫单测）时只导出纯函数。
const selfPath = fs.realpathSync(fileURLToPath(import.meta.url))
if (process.argv[1] && fs.realpathSync(process.argv[1]) === selfPath) main()
