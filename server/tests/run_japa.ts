// 批 L-13 疑点⑨：本行必须是**第一条** import——它带入口校验的顶层副作用，
// 排在 `./bootstrap.js` 之后就会等一次起服才生效（详见该文件头注）。
import { FILES, isZeroExecution } from './japa_execution_guard.js'
import { configure, run } from '@japa/runner'
import { assert } from '@japa/assert'
import { finalizeRegistry } from './bootstrap.js'
import { japaTimeoutDiagnostics, resolveJapaTimeout } from './load_timeout.js'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
// P2-02：JAPA_FILES 单文件过滤时，若目标 spec 自身未 import factory_helper
// （74 个 spec 里有 13 个如此，如 member-resolution.spec.ts 直接 import database/factories/*），
// spec 主进程内无人 boot Ignitor → @adonisjs/core/services/app 的 app 单例仍是 undefined →
// @adonisjs/lucid/services/db 顶层 `await app.booted(...)` 抛
// TypeError: Cannot read properties of undefined (reading 'booted')。
// 全量跑时被其他 61 个 spec 的副作用导入掩盖。
//
// 引导文件见 tests/ignitor-boot.ts（只 boot Ignitor，不导入 54 个 Factory）。
// 时机约束（实测）：不能在 runner 入口无条件 import 它——那会在 bootstrap 之后、run() 之前
// boot Adonis，挤掉 bootstrap 的 mysql2 注册表连接（ETIMEDOUT /
// ER_NET_READ_INTERRUPTED at bootstrap.ts:51）。必须让它在 run() 内随测试文件一起被
// Planner 加载，且排在 FILES 之前（spec 顶层 import 就需要 app 已存在）。
//
// K-14「名字重排陷阱」根因与收口（实证，分片档暴露）：
// 「排在 FILES 之前」这件事不能靠数组下标表达。Japa 的 `FilesManager.getFiles`
// （`@japa/runner` build 内）只在 `files` 是数组／字符串时才 glob，随后
// `.sort(localeCompare(numeric))` 按**文件名**重排 ⇒ `tests/ignitor-boot.ts` 恒被排到
// 首字母 a–h 的 spec 之后（`i` 位），那些 spec 顶层求值时 app 单例仍不存在 ⇒
// `TypeError: Cannot read properties of undefined (reading 'booted')`，且抛在 hook 期
// ⇒ 聚合计数全 0（runner 报 exit 1 而 failed=0），形态与「零执行」难分。
// 单跑一份 spec 时命中与否只看那份 spec 自己带不带引导腿（自带 `factory_helper` 或自带
// 动态引导的照绿），**清单越长、越只靠这一枚前置引导时越必崩**：分片档 pool-2（111 份）
// 稳定复现，而同片字母序首枚 spec 单跑 rc=0（它自带引导）。
// 收口＝把清单交成**函数**：函数分支不经 glob／sort，原样返回（同一 `getFiles` 末尾的
// `return await files()`）⇒ 引导文件恒第一，与文件名无关，也不再有「下个 spec 起名靠前
// 就中招」的暗桩。各 spec 内那批「过滤模式置位就先动态 import 引导文件」的自保腿照旧留着
// （重复 boot 无害，`ApprovalRealtime.ts:17` 已记该形态）。自保腿在 spec 侧自己读环境变量，
// 本文件不复制那份判据（守卫 `test_single_source_no_duplicate_logic` 按字面量扫全文，
// 注释里出现同名字面量同样判红）。

// 注意：bootstrap.ts 会 spawn 独立 HTTP server 进程（stdio 管道持有事件循环）。
// 不能用 runner forceExit（它内部 process.exit()，绕过 killServer，让 server 变孤儿进程占用端口）。
// 原实现改为 run() 自然返回 → 显式 killServer()，期望进程自然退出；
// 但  实测（pre-commit 连挡 4 次提交）：Windows 上 spawn 的 tsx 包装进程被
// TerminateProcess 后其 stdio 句柄不触发 close → 事件循环不排空 → 父进程永不退出 →
// `npm run test:japa` 挂死 → pre-commit 卡住 → git-lock 锁被长期占用（JcE10b 实证：46/46
// passed 2s 完成，npm run 永不返回）。
// 修复：killServer() 显式清理子进程后，再 process.exit() 兜底强制退出。因为已先 killServer，
// 不会产生注释所担心的孤儿 server；Japa 测试结果已由 runner 写入 process.exitCode（失败 != 0），
// process.exit() 无参即按该码退出。

// —— Japa 结果回填注册表（test_run_registry.test_runs）——
// Japa 的 run() 不返回结果对象（返回 undefined）。计数改由 teardown 钩子从
// runner.getSummary().aggregates 程序化收集（确定性来源，不依赖外层 shell 写盘时序），
// 再把 aggregate 传给 finalizeRegistry() 写入注册表；bootstrap 兜底仍保留日志解析。
// exit_code 由 Japa 已设置的 process.exitCode（有错即 1）提供。
const regSummary: { passed?: number; failed?: number; skipped?: number } = {}

// 可选文件过滤：JAPA_FILES="tests/notifications.spec.ts,xxx" 只跑指定文件（开发期快速聚焦；
// 并行 WIP 污染全量套件时的隔离手段；默认跑全部）
//
// 批 L-13（「乙 本批顺手修」＝疑点⑨「静默零执行」）两层收口，判据单源在
// `./japa_execution_guard.ts`（本文件不复制一份，防两处漂移）：
//   ① 前置层＝该模块的顶层副作用（**必须排在首行 import**）——本批实测把校验写在本文件体内
//      无效：ESM 提升使 `import './bootstrap.js'` 先执行并起服，校验最快也要等一次建库＋起服
//      之后才生效（本机实测 188s，高载下还先撞 60s 起服超时）＝等于没校验；
//   ② 兜底层＝跑完用 `isZeroExecution(regSummary)` 判零执行（见文件末尾），兜住
//      「前缀写对但文件名打错」这类入口无法预见的匹配为空形态。

// 用例超时按**当前机器负载**解析（效率审计 §4 P3 甲；逃生口 JAPA_TIMEOUT_MS／JAPA_TIMEOUT_FIXED）。
// 空载即回落到原 10s ⇒ 干净窗口行为零变化，只有机器真被压满才放宽，且放宽有上界。
const JAPA_TIMEOUT_MS = resolveJapaTimeout()

configure({
  // 过滤模式下前置引导文件：保证 app 单例先于任何 spec 的顶层 import 就绪。
  // 清单交成**函数**＝Japa 不 glob 也不按文件名重排，引导文件恒排第一（K-14 收口，
  // 根因与实测见文件头注）。路径解析口径与 Japa 数组分支一致：`resolve(cwd, 相对路径)`
  // 后转 file URL（cwd 未显式配置时 Japa 取 process.cwd()）。
  // 全量模式不加——61 个 spec 自带 factory_helper 引导，保持既有行为零变化。
  files: FILES
    ? () => ['tests/ignitor-boot.ts', ...(FILES ?? [])].map((f) => pathToFileURL(resolve(process.cwd(), f)))
    : ['tests/**/*.spec.ts'],
  plugins: [
    assert(),
    // 插件：runner teardown 时收集聚合计数（与 retryPlugin 同机制）
    ({ config }: any) => {
      config.teardown.push(async (runner: any) => {
        const agg = runner.getSummary()?.aggregates
        if (agg) {
          regSummary.passed = agg.passed
          regSummary.failed = (agg.failed || 0) + (agg.regression || 0)
          regSummary.skipped = agg.skipped
        }
      })
    },
  ],
  // 用例超时必须写在**顶层**：Japa v3 的 `timeout`/`forceExit` 是 BaseConfig 属性
  // （见 @japa/runner types.d.ts），配置对象里并无 `runner` 键——写在 runner 内会被完全忽略，
  // 有效值回落 DEFAULTS.timeout = 2000ms，pre-commit 并行跑 Japa+pytest 时慢用例随机误报
  // `Error: Test timeout`（非断言失败）。
  // ⚠️ 该结论**不因自适应而失效**：值仍必须是顶层标量（在 configure 之前算好），
  //    改的只是「这个标量怎么来」（load_timeout.ts：空载=10s，有负载按压力比放宽、上界 4×）。
  // 顶层 forceExit 保持 false：runner 自带 process.exit() 会绕过 killServer 留下孤儿 server。
  timeout: JAPA_TIMEOUT_MS,
  // spec reporter：runner 3.x 内置（DEFAULTS reporters.activated = ['spec']，
  // 内置 SpecReporter），失败时输出测试名 + 完整 assertion + file:line，日志里直接可读。
  // 【 修复】误把 specReporter() 放进 plugins——其返回 boot 绑定函数，
  // 签名 (runner, emitter)，而 runner 对 plugin 的调用签名是 { runner, emitter, cliArgs,
  // config } 单对象 → emitter 收到 undefined → SpecReporter.boot 崩溃。
  // 修复：不覆盖 reporters 配置（让 DEFAULTS 生效），移除对 @japa/spec-reporter 包的运行时依赖。
})

// 把「本轮阈值为什么是这个数」打进日志头：超时红当场可解释（空载=10s／负载下按压力比放宽）。
console.log(`[japa] ${japaTimeoutDiagnostics(JAPA_TIMEOUT_MS)}`)

await run()
// 批 L-13 疑点⑨第二层兜底：聚合计数全 0 ⇒ 本轮一条用例都没被加载（典型＝JAPA_FILES 指到
// 不存在的文件名）。必须在 finalizeRegistry **之前**把 exitCode 置成非零——注册表读的就是
// process.exitCode，否则这次空跑会以「0 passed／0 failed／exit 0」的形态记成一次绿跑。
// 判据本体在 `japa_execution_guard.ts::isZeroExecution`（与入口校验同模块＝同一份口径可单测）。
if (isZeroExecution(regSummary) && process.exitCode === undefined) {
  console.error(
    '[japa] ❌ 零执行：runner 收口时 passed+failed+skipped＝0，且失败码为 0 ⇒ 判定为「没有用例被加载」' +
      '（JAPA_FILES 指向了匹配不到的路径？spec 目录／命名不符？），拒绝以零执行冒充通过。',
  )
  process.exitCode = 1
}
// 在 process.exit() 前可靠回填 run log + DROP 测试库（await 保证完成；process.on('exit') 不等 async）
await finalizeRegistry(regSummary)
process.exit() // 兜底：Windows 句柄残留导致不自然退出时强制收尾（exitCode 由 Japa 设置）
