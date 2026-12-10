/**
 * tests/japa_execution_guard.ts — Japa 执行面守卫（批 L-13＝疑点⑨「静默零执行」，两层判据的单源）。
 *
 * 要拦的形态（实证＝批 L-12 第 21 枚追平头本会话第一趟 Japa 差点被写进取证）：
 *   `JAPA_FILES="box.spec.ts"` 少写 `tests/` 前缀 ⇒ Japa 的 files 匹配集为空 ⇒
 *   打印 `NO TESTS EXECUTED` 而**外层 rc 仍是 0**，一次「什么都没跑」被伪装成绿。
 *
 * 为什么必须单独成模块、而不是写在 run_japa.ts 里（本批实测踩到的第二层坑）：
 *   ESM 的 import 会被整体提升——`run_japa.ts` 体内的任何语句都在
 *   `import './bootstrap.js'` 的模块体**之后**执行，而 bootstrap 在导入期就拉起 HTTP server
 *   （waitForHealth）。于是写在 run_japa 体内的前置校验，最快也要等一次完整建库＋起服之后才生效
 *   （本机实测 188s 且在高载下先撞 60s 起服超时）＝校验本身失去意义。
 *   结论＝校验必须在 bootstrap 之前执行 ⇒ 放进被**排在首行 import** 的独立模块的顶层。
 *
 * 判据本体（单一口径，run_japa 侧不再复制一份，防两处漂移）：
 *   · 相对 server 根、必须带 `tests/` 前缀；绝对路径里含 `/tests/` 同样放行；
 *   · `./` 前缀剥掉再判（`./tests/x.spec.ts` 合法）；
 *   · `JAPA_FILES` 置了但归一后为空（如 `，`／纯空格）＝拒绝，不许以「空过滤集」冒充全量或零执行；
 *   · `--help`／`-h` ⇒ 打用法后 `process.exit(0)`，**不得**回落成跑全量（见下方 argv 短路段）；
 *   · 不合格 ⇒ 逐条点名 + 给正确写法示例 + `process.exit(2)`（在任何 DB／server 副作用之前退出）。
 */

/**
 * argv 帮助短路（待办行 72：把 runner 当 `--help` 调用＝白跑一轮全量套件）。
 *
 * 缺陷形状：`node --import tsx tests/run_japa.ts --help` 没有帮助分支，参数被静默忽略后照常
 *   起服务、建模板库并跑全量。与在册令「不要跑全量测试 有太多并行会话了」直接冲突：一次
 *   想查用法的调用会占满机器、抢走并行会话的窗口；再把输出接 `head` 会在写入窗口里 EPIPE
 *   打死 node，留下没有收尾的登记册行与未清测试库。
 *
 * 短路必须在**副作用之前**：故与本模块其余判据同置于顶层——`run_japa.ts` 把它排在首行
 *   import，早于 `./bootstrap.js` 的起服。
 *
 * 扫描口径＝遍历全部 argv 项（不假设 `--help` 落在固定下标）：`npm test` 形是
 *   `node --import tsx tests/run_japa.ts --help`、`npm run test:japa` 形是
 *   `tsx tests/run_japa.ts --help`，两形的下标不同，且 tsx 可能自带前置参数。
 *   只认整项相等（不做前缀匹配）：`--help-me-not` 一类词不是帮助请求，放行走正常路径。
 */
export function isHelpRequest(argv: readonly string[]): boolean {
  return argv.some((a) => a === '--help' || a === '-h')
}

export function printJapaUsage(): void {
  console.log(
    [
      '用法：跑 Japa 套件（tests/ 下的 *.spec.ts）',
      '',
      '  npm test                                  跑全量套件',
      '  JAPA_FILES="tests/<spec>.ts[,<spec>.ts]" npm test   只跑指定 spec（须带 tests/ 前缀）',
      '',
      '  --help / -h                               打印本用法后退出，**不跑任何用例**',
      '',
      '注意：JAPA_FILES 少写 tests/ 前缀会匹配到空集，本守卫会拦下并 rc=2。',
      '定向跑禁把输出接 head／tee（提前关闭的管道会在写入窗口里 EPIPE 打死 node），',
      '改重定向到 server/scripts/tmp/*.log 后再读。',
    ].join('\n'),
  )
}

if (isHelpRequest(process.argv)) {
  printJapaUsage()
  process.exit(0)
}

const raw = process.env.JAPA_FILES

/** 归一：剥首尾空白与 `./`；未设置 JAPA_FILES 返回 undefined（＝跑全量）。 */
export function normalizeJapaFiles(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined
  return value
    .split(',')
    .map((f) => f.trim().replace(/^\.\//, ''))
    .filter(Boolean)
}

/** 不合规项：既不以 `tests/` 开头，也不含绝对路径形态的 `/tests/`。 */
export function invalidJapaFiles(files: string[]): string[] {
  return files.filter((f) => !(f.startsWith('tests/') || f.includes('/tests/')))
}

export const FILES = normalizeJapaFiles(raw)

if (raw !== undefined && FILES !== undefined) {
  if (FILES.length === 0) {
    console.error('[japa] JAPA_FILES 置了空值（归一后零个文件项）⇒ 拒绝以「空过滤集」跑测，请 unset 该项以跑全量')
    process.exit(2)
  }
  const bad = invalidJapaFiles(FILES)
  if (bad.length) {
    console.error(
      `[japa] JAPA_FILES 必须是**相对 server 根、带 tests/ 前缀**的路径；不合规项＝${bad.join(', ')}\n` +
        '       正确写法示例：JAPA_FILES="tests/box.spec.ts,tests/schedule_flow.spec.ts"',
    )
    process.exit(2)
  }
}

/**
 * 零执行判据（兜底层）：聚合计数缺失或全 0 ⇒ 判定「本轮没有一条用例被加载」。
 * 与入口校验同模块＝同一份口径可脱离 runner 单测（runner 侧只在 finalizeRegistry 前消费它）。
 */
export function isZeroExecution(s: { passed?: number; failed?: number; skipped?: number }): boolean {
  return (s.passed ?? 0) + (s.failed ?? 0) + (s.skipped ?? 0) === 0
}
