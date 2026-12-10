// tests/fixtures/lock-probe.ts — @adonisjs/lock 原语探针（独立进程，非 Japa 用例文件）
//
// 用途：P0-05 验收需要证明「锁状态跨进程 / 跨重启生效」。Japa 主进程没有 ignite 应用，
// 拿不到 `locks` 服务；而 server 又是 bootstrap.ts spawn 出的另一个进程。
// 因此把锁操作放到这个独立进程里跑：本进程 ignite（testRunner，不占 HTTP 端口）→
// 操作 locks 表 → 退出。Japa 通过 execSync 调它，即可构造「另一个进程上锁」的真实场景。
//
// 【daemon 常驻模式（测试性能专项）】
// 原实现：每个锁原语 execSync 冷启一个 Ignitor 进程 ≈2.05s/次，7 次 ≈14s，
// 占 Japa 套件（~15.5s）63% 耗时。改为 `lock-probe.ts daemon`：
//   - 进程启动后经 **stdin** 逐行收 JSON 命令 {"cmd":"acquire","key":"...","ttlMs":600000}
//   - 每处理一条，向 **stdout** 写一行 `__LOCK_PROBE__<json>`（前缀防 pino 日志污染）
//   - 收到 {"cmd":"exit"} 或 stdin 关闭即退出
// 一次 Ignitor 启动服务全部锁原语，跨进程/跨重启语义不变（锁状态在 locks 表，进程无关）。
//
// 用法（cwd = server/）：
//   tsx tests/fixtures/lock-probe.ts daemon                    # 常驻模式
//   tsx tests/fixtures/lock-probe.ts concurrent <key> <ttlMs>  # 单次模式（向后兼容）
//   tsx tests/fixtures/lock-probe.ts acquire    <key> <ttlMs>
//   tsx tests/fixtures/lock-probe.ts locked     <key>
import { Ignitor } from '@adonisjs/core'
import { createInterface } from 'node:readline'

const argv = process.argv.slice(2)
const [cmd = '', key = '', ttlRaw = '600000'] = argv
const ttl = Number(ttlRaw)

const ignitor = new Ignitor(new URL('../../', import.meta.url))

/** 执行单个锁原语（Ignitor 已 boot 后调用；locks 服务 import 缓存，多次调用无额外成本） */
async function runLockOp(c: string, k: string, ttlMs: number): Promise<Record<string, unknown>> {
  const { default: locks } = await import('@adonisjs/lock/services/main')
  if (c === 'concurrent') {
    // 同一 key 并发 10 次：database team 依赖主键约束 + 过期判定，应当只有 1 次成功
    const CONCURRENCY = 10
    const outcomes = await Promise.all(
      Array.from({ length: CONCURRENCY }, () => locks.createLock(k, ttlMs).acquireImmediately()),
    )
    return { ok: true, cmd: c, key: k, concurrency: CONCURRENCY, acquired: outcomes.filter(Boolean).length }
  }
  if (c === 'acquire') {
    return { ok: true, cmd: c, key: k, acquired: await locks.createLock(k, ttlMs).acquireImmediately() }
  }
  if (c === 'locked') {
    return { ok: true, cmd: c, key: k, locked: await locks.createLock(k, ttlMs).isLocked() }
  }
  if (c === 'release') {
    await locks.createLock(k, ttlMs).forceRelease()
    return { ok: true, cmd: c, key: k, released: true }
  }
  return { ok: false, cmd: c, key: k, error: `unknown cmd: ${c}` }
}

// ── daemon 模式：一次 boot 服务 N 条命令 ─────────────────────────────────────
if (cmd === 'daemon') {
  await ignitor.testRunner().run(async () => {
    const rl = createInterface({ input: process.stdin })
    for await (const line of rl) {
      if (!line.trim()) continue
      let req: any
      try {
        req = JSON.parse(line)
      } catch {
        process.stdout.write('\n__LOCK_PROBE__' + JSON.stringify({ ok: false, error: 'bad json' }) + '\n')
        continue
      }
      if (req.cmd === 'exit') break
      const res = await runLockOp(String(req.cmd || ''), String(req.key || ''), Number(req.ttlMs) || 600000)
      process.stdout.write('\n__LOCK_PROBE__' + JSON.stringify(res) + '\n')
    }
  })
  await ignitor.terminate()
  process.exit(0)
}

// ── 单次模式（向后兼容） ─────────────────────────────────────────────────────
let result: Record<string, unknown> = { ok: false, cmd, key }

await ignitor.testRunner().run(async () => {
  result = await runLockOp(cmd, key, ttl)
})

await ignitor.terminate()

const payload = JSON.stringify(result)

// 结果落盘优先（stdout 经管道时 process.exit 可能来不及 flush，Windows 上更明显）：
// 宿主设 LOCK_PROBE_OUT 指定文件路径，本脚本同步写文件后再退出，保证结果不丢。
const outFile = process.env.LOCK_PROBE_OUT
if (outFile) {
  const { writeFileSync } = await import('node:fs')
  writeFileSync(outFile, payload, 'utf8')
}

process.stdout.write('\n__LOCK_PROBE__' + payload + '\n')
process.exit(result.ok ? 0 : 2)
