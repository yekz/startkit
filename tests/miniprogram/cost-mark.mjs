// tests/miniprogram/cost-mark.mjs —— 小程序分片成本的**唯一**标记源（第十一批）
//
// 为什么从 harness 挪到这里（真跑取证，勿删此论证）：
//   原标记段在 tests/miniprogram/harness.js 顶层 ⇒ 成本面 ＝ 「require harness.js 的文件」全集。
//   第十一批末趟现查（成本表 n=157＝156 活条目＋1 死条目，盘上 159 支）：缺的 3 支是
//   harness 都不 require（前两支直接 require .build 产物并 execFileSync 起 compile.js 编译），
//   **根本不 require harness**，于是每轮都当「未知成本」走轮转、backfill 每轮都收不到它们、
//   永远不会自愈（第十批 §19.2 戊 登记为「首跑即由 backfill 自动回填」＝判错了机制，本批更正）。
//
// 通路：`node --test --import file://…/cost-mark.mjs`。已实测（第十一批探针）——
//   ① 本模块只在 node 为每个测试文件 fork 出的**子进程**里执行（主进程不加载：探针里
//      NODE_TEST_CONTEXT 只出 `child-v8` 行、无父进程行）；
//   ② `process.argv[1]` 在该子进程里就是被测文件的**绝对路径** ⇒ 归属精确；
//   ③ `--test-force-exit` 下 `process.on('exit')` 仍会跑 ⇒ E 行能落盘。
//
// 形态（与 scripts/mp_shard_plan.mjs::parseCostMark 的在册约定逐字一致）：
//   S\t<仓库相对路径>\t<Date.now()>   ← 该文件子进程起跑（早于任何被测模块加载）
//   E\t<仓库相对路径>\t<Date.now()>   ← 该子进程退出（E−S 即该文件墙钟）
// 两个替代通路都已被真跑证伪，故标记只能自己打：①扁平 TAP 的 `# Subtest:` 后是用例名、
// 无文件级嵌套（审计 §9.10）；②reporter 事件的 `data.file` 恒为 harness.js（§9.13.5 C2）。
//
// 纪律：
//   · 未设 MP_COST_MARK ⇒ 整段静默（串行手跑／非门禁场景零副作用）；
//   · NODE_TEST_CONTEXT 非 child* ⇒ 不打标记（宁缺勿冒充，绝不让父进程或直跑 node 冒充某支文件的墙钟）；
//   · 任何写盘失败一律吞掉——成本采集失败绝不能改变测试判定（与 backfill「只告警」同构）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const MARK = process.env.MP_COST_MARK
const CTX = process.env.NODE_TEST_CONTEXT || ''

if (MARK && CTX.startsWith('child')) {
  const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
  const target = process.argv[1]
  if (target) {
    const rel = path.relative(ROOT, path.resolve(ROOT, target)).split(path.sep).join('/')
    const markPath = path.resolve(process.cwd(), MARK)
    const write = (kind) => {
      try { fs.appendFileSync(markPath, `${kind}\t${rel}\t${Date.now()}\n`) } catch { /* 采集失败不影响判定 */ }
    }
    write('S')
    process.on('exit', () => { write('E') })
  }
}
