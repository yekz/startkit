// server/scripts/japa-entry.mjs
// `npm run test:japa` 的入口闸＝默认门禁那趟 Japa 走哪条腿，由这里一处决定。
//
// 口径：
//   · 全量（环境里没有 JAPA_FILES）＝走分片档 `run_japa_shards.mjs`，K 默认 4
//     （1 枚独占片＋3 枚池片；独占片数变动时须同步此默认值，保住池片数 3）。
//     2026-11-09 由 5 改 4：approval_flows.spec.ts 退出独占（服务层越权洞修掉后不再需要，
//     见 run_japa_shards.mjs 的 ISOLATE 注释）。
//     同树实测＝分片 18.4 s／单进程 51.8 s（「乙·现在就接进门禁」）。
//   · 域内裁剪（pre-commit 按 staged 文件算出 JAPA_FILES）＝照旧单进程。分片会把这份名单
//     拆开重跑全量，语义与「只跑命中域」相反，所以这条腿必须留在单进程上。
//   · 错峰预检拒跑（分片档 rc=2＝1 分钟负载／核数 ≥1）＝回退单进程全量照跑，
//     门禁不因机器忙而变红；确要强行分片用 `JAPA_SHARDS_FORCE=1`。
//   · 基建红（分片档 rc=3＝某片启动即崩、其余片零失败）＝同样回退单进程全量重跑一次。
//     这条腿是  门禁内实测加的：门禁里 Japa 分片与 pytest 并行段同窗抢核，超载时片内
//     AdonisJS 装载会半路炸（`logger.js` 读到 undefined 的 `booted`），那是「腿没跑成」不是「红」。
//     产品红照旧是 rc=1，本入口原样透传、绝不回退洗白。
//   · 逃生档＝`JAPA_SHARDS=0`（等价旧行为）、`JAPA_SHARDS_FACTOR=<n>` 调片数、
//     成本表是机器生成物、落 scripts/tmp、不入库）。
//
// 判据自证：分片档打印的合计行（passed／failed／skipped）＝各片之和；分片正确性由
// 每片各自的 bootstrap 前置腿保证（各片一套测试库＋各自起服）。

import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const SERVER_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const env = process.env

function runSingle(reason) {
  //  P2 L22 修法乙：调用方把 JAPA_FILES 置成空串时，tests/run_japa.ts 会把
  // 「空值」当显式裁剪并 fail-closed 拒跑（症状＝零 spec 且 rc=1）。单进程档一律按
  // 全量跑，先摘空值；非空值是真的域内裁剪名单，原样保留给单进程裁剪腿。
  if (env.JAPA_FILES !== undefined && env.JAPA_FILES.trim() === '') delete env.JAPA_FILES
  console.log(`[japa-entry] 单进程档（${reason}）`)
  const r = spawnSync(process.execPath, ['--import', 'tsx', 'tests/run_japa.ts'], {
    cwd: SERVER_ROOT,
    env,
    stdio: 'inherit',
  })
  process.exit(r.status ?? 1)
}

const files = (env.JAPA_FILES || '').trim()
if (files) runSingle(`JAPA_FILES 已给 ${files.split(',').length} 份 spec＝域内裁剪，分片不适用`)
if (env.JAPA_SHARDS === '0') runSingle('JAPA_SHARDS=0 逃生档')

const k = env.JAPA_SHARDS_FACTOR || '4'
const shardArgs = ['scripts/run_japa_shards.mjs', '--k', k]
if (env.JAPA_COST_FILE && existsSync(path.resolve(SERVER_ROOT, '..', env.JAPA_COST_FILE))) {
  shardArgs.push('--cost-file', env.JAPA_COST_FILE)
}
if (env.JAPA_SHARDS_FORCE === '1') shardArgs.push('--force')

console.log(`[japa-entry] 分片档 K=${k}${shardArgs.includes('--cost-file') ? `（成本表＝${env.JAPA_COST_FILE}）` : '（无实测成本表，按字节数装箱）'}`)
const shard = spawnSync(process.execPath, shardArgs, { cwd: SERVER_ROOT, env, stdio: 'inherit' })
const rc = shard.status ?? 1
if (rc === 0 || rc === 1) process.exit(rc)

// rc=3 ＝基建红：某一片连一行 `Tests …` 都没打出来（启动即崩），而其余片零失败。这属「这条腿没跑
// 成」，不属「用例红了」——同一条测试面换单进程腿重跑一次，禁把机器争用洗成门禁红，也禁把产品红
// 洗成基建红（有 failed 即 rc=1，走上面那行）。
if (rc === 3) runSingle('分片档报基建红＝片启动即崩、其余片零失败')

// rc=2 ＝错峰预检拒跑（负载高于核数）。分片在这种窗口换不到秒数，但门禁不能因此变红，
// 于是回退单进程全量照跑一次——同一条测试面，只是不摊薄。
console.log('[japa-entry] 分片预检拒跑（rc=2＝机器超载），回退单进程全量照跑')
runSingle('分片超载回退')
