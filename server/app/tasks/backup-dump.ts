// server/app/tasks/backup-dump.ts
// 夜备份主 dump 腿的 mysqldump 原语与心跳（消费方＝`daily_backup.task.ts`）。
// 心跳（`.running`／`.done`）的存在理由＝宿主进程可能在 dump 中途被 SIGKILL：
//   `backup_logs` 写入与飞书告警都排在 dump 之后、又依赖同一个进程和同一个库，
//   进程被杀时二者都发不出。心跳**不经 DB、不经 `backup_logs`**，进程被杀时仍在盘上留下「起跑过没收口」的痕，
//   由独立载体 `scripts/backup-sentinel.sh`（ECS www crontab 08:10）核对并兜报。
// dump 一律 spawn｜gzip｜文件流式：避免 stdout 进内存触发 execFile maxBuffer 上限，
//   且内存有限，禁整串驻留后 gzipAsync。
import logger from '@adonisjs/core/services/logger'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { createGzip } from 'node:zlib'
import { pipeline } from 'node:stream/promises'
import { addDays } from './_utils.js'

/**
 * 主面（`data/` ＋ `uploads/`）保留天数＝**档位单源**（当前 3 天）。
 * 档位约束＝单枚日期目录体量随库规模变，窗口越短盘越稳，须在不吃掉整机余量的前提下取满窗；
 * 快照接力后未变件不占新块，但满窗仍是「窗口 × 日增量」的乘数，窗口越短盘越稳。
 * 消费方＝`daily_backup.task.ts::retainBackups`（日期目录与 `backup_logs` 旧记录同批用同一截止日）；
 * 文档同口径见 `docs/ops/定时任务.md`「保留策略」行与 `docs/architecture/系统架构.md` 三层备份表，
 * 三处一致性由 `tests/unit_bundle.spec.ts` 拦。
 */
export const BACKUP_RETENTION_DAYS = 3
/** 起跑心跳文件名（同目录内）。 */
export const HEARTBEAT_RUNNING = '.running'
/** 收口心跳文件名（同目录内；写出即摘 `.running`）。 */
export const HEARTBEAT_DONE = '.done'

/** mysqldump 连接底数（口令只进子进程 env）。 */
export interface DumpBase {
  cmd: string
  conn: string[]
  password: string
  database: string
}

/** 一趟 dump 的产出（字节数＝gzip 后、md5＝对 gzip 产物）。 */
export interface DumpResult {
  bytes: number
  checksum: string
}

/** 组装 mysqldump 连接参数（与 config/database.ts 同口径读 DB_* 环境变量；口令只进子进程 env，不落 argv／文件）。 */
export function dumpBase(): DumpBase {
  const host = process.env.DB_HOST || '127.0.0.1'
  const port = process.env.DB_PORT || '3306'
  const user = process.env.DB_USER || 'root'
  const password = process.env.DB_PASSWORD || ''
  const database = process.env.DB_DATABASE || 'app'
  const cmd = process.env.MYSQLDUMP_BIN || 'mysqldump'
  return { cmd, password, database, conn: [`--host=${host}`, `--port=${port}`, `--user=${user}`] }
}

/** 主库 dump 参数：整库一致性快照。 */
export function buildMainDumpArgs(conn: string[], database: string): string[] {
  return [
    ...conn,
    '--single-transaction', // InnoDB 一致性快照，不锁表
    '--routines',           // 存储过程/函数一并备份
    '--no-tablespaces',     // 避免 PROCESS 权限要求
    '--skip-comments',      // 减体积，去版本噪声
    '--set-gtid-purged=OFF', // 非主从场景，避免 GTID 语句
    '--hex-blob',           // binary 列十六进制导出，保真
    database,
  ]
}

/** 一趟 mysqldump 流式写进（尚未 end 的）目标文件：spawn｜gzip(-1)｜writeStream，逐块喂 md5/字节计数。 */
async function pipeDump(base: DumpBase, args: string[], ws: fs.WriteStream, tap: (chunk: Buffer) => void): Promise<void> {
  const child = spawn(base.cmd, args, { env: { ...process.env, MYSQL_PWD: base.password } })
  let stderr = ''
  child.stderr.on('data', (c) => { stderr = (stderr + String(c)).slice(-2000) })
  const gz = createGzip({ level: 1 })
  gz.on('data', tap)
  // ⚠️ 退出码监听必须在 `await pipeline` **之前**挂上（禁挪回 await 之后）：
  //   `close` 的发出条件＝子进程退出且 stdio 管道全部收尾，而 pipeline 的 resolve 还要等 gz→ws 末块 flush
  //   （若干个 tick）。若在 await 之后才 `child.on('close')`，mysqldump 早已退出、事件早已发完
  //   ⇒ 监听 Promise 永不 settle，整条腿就地卡死：`.done` 不落、`backup_logs` 零行、飞书零告警，
  //   而盘上的 dump 件却是**完整**的（末块已 flush，gzip -t 通过）。
  //   回归测＝server/tests/daily_backup_files.spec.ts ⑦（快退子进程 ×30 次，带时限断言）。
  const exited = new Promise<number>((resolve, reject) => {
    child.once('close', resolve)
    child.once('error', reject)
  })
  // 兜未处理拒绝：pipeline 先抛时本条不会再被 await，`error` 后到也不能让进程崩在 unhandledRejection 上。
  //   留痕而非吞掉：子进程的 spawn／退出失败原因在这条路上不会被上面那个 try 抛出，只会在 debug 里留下痕，
  //   与「本函数只在夜备份里跑、失败由调用方落 `.running` 无 `.done`＋`backup_logs`」的心跳口径配套。
  exited.catch((err) => { logger.debug({ err, database: base.database }, '[backup] dump 子进程退出 Promise 事后拒绝，已由调用方抛出') })
  try {
    await pipeline(child.stdout, gz, ws, { end: false })
    const code = await exited
    if (code !== 0) throw new Error(`mysqldump rc=${code}${stderr.trim() ? `：${stderr.trim()}` : ''}`)
  } catch (e) {
    child.kill()
    throw e
  }
}

async function closeStream(ws: fs.WriteStream): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    ws.on('error', reject)
    ws.end(() => resolve())
  })
}

/** L2 主 dump：整库单趟流式 gzip member。 */
export async function backupMainDb(base: DumpBase, destDb: string): Promise<DumpResult> {
  const hash = crypto.createHash('md5')
  let bytes = 0
  const tap = (c: Buffer) => { hash.update(c); bytes += c.length }
  const ws = fs.createWriteStream(destDb)
  try {
    await pipeDump(base, buildMainDumpArgs(base.conn, base.database), ws, tap)
    await closeStream(ws)
    return { bytes, checksum: hash.digest('hex') }
  } catch (e) {
    ws.destroy()
    fs.rmSync(destDb, { force: true }) // 半截件不留（同 scripts/deploy-ecs.sh::db_backup 处置口径）
    throw e
  }
}

/** 心跳写盘：失败只记日志——心跳是观测面，绝不能反过来打断备份腿。 */
function writeBeat(dir: string, name: string, lines: string[]): void {
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, name), `${lines.join('\n')}\n`)
  } catch (e) {
    logger.warn(`[cron] 心跳写入失败 dir=${dir} file=${name}`, e instanceof Error ? e.message : String(e))
  }
}

/** 起跑心跳：落 `.running`（key=value 行，供 `scripts/backup-sentinel.sh` 直读，零解析依赖）。 */
export function markRunning(dir: string, leg: string): void {
  writeBeat(dir, HEARTBEAT_RUNNING, [`leg=${leg}`, `started_at=${new Date().toISOString()}`])
}

/**
 * 收口心跳：落 `.done` 并摘掉 `.running`。
 * 哨兵判据＝「有 `.running` 无 `.done`」＝被杀或卡死；「两者都无」＝未起跑——两种情形报不同文案。
 */
export function markDone(
  dir: string,
  leg: string,
  status: string,
  extra: Record<string, string | number> = {},
): void {
  const lines = [`leg=${leg}`, `status=${status}`, `finished_at=${new Date().toISOString()}`]
  for (const [k, v] of Object.entries(extra)) lines.push(`${k}=${v}`)
  writeBeat(dir, HEARTBEAT_DONE, lines)
  try {
    fs.rmSync(path.join(dir, HEARTBEAT_RUNNING), { force: true })
  } catch (e) {
    logger.warn(`[cron] 摘 .running 失败 dir=${dir}`, e instanceof Error ? e.message : String(e))
  }
}

/**
 * 主面保留窗截止日（纯函数）：早于它的日期目录才删，等于它的目录保留（含边界）。
 * 口径＝+08:00 墙钟（`addDays` 单源），跨月／跨年由 `addDays` 兜。
 * 导出供 `daily_backup.task.ts::retainBackups` 与 `tests/unit_bundle.spec.ts` 消费——
 * 禁在调用方另写一份 `addDays(t, -N)`，否则档位改动只落在一处＝文档与实际裁剪窗分叉。
 */
export function retainCutoffDate(runDate: string, days: number = BACKUP_RETENTION_DAYS): string {
  return addDays(runDate, -days)
}
