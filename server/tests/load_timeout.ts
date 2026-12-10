// Japa 用例超时：从「空载标定的固定值」改为「按机器负载自适应」（效率审计 §3.4 B4／§4 P3 甲）。
//
// 为什么要动：`timeout: 10_000` 是按**空载机器**标定的（空载最慢用例 2000ms、P99 385ms），
// 而本仓常态是**多会话并行**。 load≈25 的窗口里 Japa 全量 4 例红**全部**是该阈值
// 触发的超时、**无一是断言失败** ⇒ 红灯与改动无关，把人训练成习惯性 `--no-verify`（门禁信用损耗）。
//
// 为什么不是「单纯抬高固定值」（审计 §六 明确不采纳）：那会把真挂死的等待一起放大。
// 本模块的形态是**以负载为函数**：空载仍是 10s（零行为变化），只有机器确实被压满才放宽，
// 且**有上界**（超上界即认为是「真有问题」而不是「机器忙」，仍然判红）。
import os from 'node:os'

/** 空载基准＝原固定值 10s（不变，保证干净窗口行为零漂移）。 */
export const JAPA_TIMEOUT_BASE_MS = 10_000

/** 上界倍数 4×（=40s）。取值依据：再高就会把「真挂死」拖成同量级等待，违背 P3 的初衷。 */
export const JAPA_TIMEOUT_MAX_MULT = 4

/**
 * 压力比＝1 分钟 load average / 可用核数。
 * loadavg 非有限值或 Windows（Node 的 os.loadavg() 恒返回 [0,0,0]）一律按 0 处理
 * ⇒ 倍率回落到 1，即**在拿不到负载信号的平台上等价于原固定阈值**，不会静默放宽。
 */
export function loadPressureRatio(loadavg1m: number, cores: number): number {
  if (!Number.isFinite(loadavg1m) || !Number.isFinite(cores) || cores <= 0) return 0
  return Math.max(0, loadavg1m) / cores
}

/**
 * 由压力比算倍率：1 + ratio，夹在 [1, MAX_MULT]。
 * ratio=0→1.0／ratio=1（刚好占满）→2.0／ratio≥3→4.0（上界）。
 */
export function timeoutMultiplier(ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return 1
  return Math.min(JAPA_TIMEOUT_MAX_MULT, 1 + ratio)
}

export interface ResolveOptions {
  loadavg1m?: number
  cores?: number
  env?: Record<string, string | undefined>
}

/**
 * 解析本轮生效的用例超时（ms）。两条逃生口（都为了「守卫/排障要可复现」）：
 *   · `JAPA_TIMEOUT_MS=<正整数>`   —— 显式钉死绝对值（禁用自适应），排障/取证用；
 *   · `JAPA_TIMEOUT_FIXED=1`       —— 只要基值 10s，禁用自适应（对照实验用）。
 */
export function resolveJapaTimeout(opts: ResolveOptions = {}): number {
  const env = opts.env ?? process.env
  if (env.JAPA_TIMEOUT_FIXED === '1') return JAPA_TIMEOUT_BASE_MS
  const pinned = Number(env.JAPA_TIMEOUT_MS)
  if (Number.isFinite(pinned) && pinned > 0) return Math.floor(pinned)
  const la = opts.loadavg1m ?? os.loadavg()[0]
  const cores = opts.cores ?? os.availableParallelism?.() ?? os.cpus().length
  return Math.round(JAPA_TIMEOUT_BASE_MS * timeoutMultiplier(loadPressureRatio(la!, cores)))
}

/** 一行诊断串（打进日志头，让「超时红」当场可解释）。 */
export function japaTimeoutDiagnostics(timeoutMs: number, opts: ResolveOptions = {}): string {
  const la = opts.loadavg1m ?? os.loadavg()[0]
  const cores = opts.cores ?? os.availableParallelism?.() ?? os.cpus().length
  const ratio = loadPressureRatio(la!, cores)
  return `timeout=${timeoutMs}ms（基值 ${JAPA_TIMEOUT_BASE_MS}ms × ${timeoutMultiplier(ratio).toFixed(2)}；` +
    `load1m=${Number.isFinite(la) ? la!.toFixed(2) : 'n/a'}，cores=${cores}，压力比=${ratio.toFixed(2)}）`
}
