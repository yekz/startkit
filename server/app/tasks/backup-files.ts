// server/app/tasks/backup-files.ts
// L2-files＝uploads 目录备份腿。dump 腿原语单源＝`backup-dump.ts`，文件腿独立成件，
//   便于判定面单测覆盖（见 tests/daily_backup_files.spec.ts）。
//
// ── 当前机制＝快照硬链接（hard link）：覆盖率不设上限，失败面全部显式化 ──
//   ① 前一晚快照（目录内有 `MANIFEST_NAME` 才算收过口）里 size＋mtime 均未变的文件走 `fs.linkSync`
//      接力（同 inode、不占新块），只有新增／变更的才真复制 ⇒ 一夜新增收敛到日增量。
//   ①b 硬链接的**源**由 `system.backup_snapshot_link_live` 决定（开关缺省 false）：
//      开＝指向**现役原件**，快照不再持有一份独立基线，该基线随主面保留窗（`BACKUP_RETENTION_DAYS`）轮转释放；
//      关＝指向**前一夜快照**，每晚接力只增日增量、但基线被最新一夜长期钉住。
//      指向现役的前提＝没有写入方原地改写 uploads 原件（落盘名一律
//      `Date.now()+randomBytes(6)`、写 uploads 的落点仅三处、`thumbs/` 不进备份）。
//      前提失效的形态（同名同 mtime 却换了一枚 inode＝rename 顶替）由名单里的 `ino` 列绊线抓：
//      抓到即按「变更」真复制，并把枚数记进审计的 `rewritten`（不判 partial——复制走的就是新内容，没少备）。
//   ② 不截断；`status='partial'` 只在**真有失败**时出现（超单文件体积／复制失败／磁盘预算不够被延后），
//      逐类计数写进 `error`，禁止出现「`status=partial` 而 `error=NULL`」的无理由行。
//   ③ 磁盘预算显式闸：`fs.statfsSync` 取实际可用量，减 `DISK_MARGIN_BYTES` 余量后放不下
//      「本夜需新增写的字节」时，按目录序取放得下的那一段，其余计入 `missing`＋写进 `error`
//      （宁可报不完整，禁静默少备）。
//   ④ `file_ids` 是 TEXT（65,535 B），整串塞入海量相对路径会写失败
//      ⇒ 入册名单只取前 `system.backup_max_files` 枚（键义＝名单入册上限，见 canon.d 描述），
//      全量名单落在 `uploads/.manifest.tsv`（每行 rel＋size＋mtime＋落地面），还原与巡检都以它为凭。
//
// 心跳面：本腿不另落 `.running`／`.done`——它与主 dump 腿在同一次 `run()` 里，主腿收口落在
//   `prod/<日>/.done`。哨兵 `backup-sentinel.sh` 以本腿的 `uploads/.manifest.tsv` 为凭，
//   把「现役 uploads 里有、名单里没有」的件报成覆盖缺口。
import logger from '@adonisjs/core/services/logger'
import fs from 'node:fs'
import path from 'node:path'
import { cronAudit, BACKUP_ROOT, UPLOAD_DIR } from './_utils.js'
import { now } from '../services/util.js'
import {
  systemBackupMaxFileBytes,
  systemBackupMaxFiles,
  systemBackupSnapshotLinkLive,
} from '../services/ConfigService.js'
import BackupLogs from '../models/BackupLogs.js'

/** uploads 面在日期目录下的子目录名。 */
export const FILES_SUBDIR = 'uploads'
/** 快照名单文件名（落在 `uploads/` 内；它在＝该夜本腿收过口，才作数成为接力源）。 */
export const MANIFEST_NAME = '.manifest.tsv'
/**
 * 名单文件表头（解析面据此跳过注释行）。
 * v2＝列尾多一枚 `ino`（**现役原件**的 inode 号，随 link-live 模式加）：
 * 它是「无写入方原地改写 uploads 原件」这条前提的绊线，v1 行（四列）照样能读，缺 ino 即当晚不设绊线。
 */
export const MANIFEST_HEADER = '# app-uploads-manifest v2'
/** `file_ids` 落库字节上限（列是 TEXT，65,535 B；留余量防 JSON 转义膨胀）。 */
export const LEDGER_ROSTER_BYTES = 60_000
/** 磁盘预算余量：低于这条线就不在本夜新写文件（报 partial，禁把盘写满）。 */
export const DISK_MARGIN_BYTES = 1024 * 1024 * 1024

/** 一枚 uploads 源文件（rel 为相对 uploads 根的 / 分隔路径；ino＝现役原件的 inode 号）。 */
export interface UploadEntry {
  rel: string
  abs: string
  size: number
  mtimeMs: number
  ino: number
}

/** 名单行＝落地后的事实（kind 记这一枚是复制来的还是接力来的；ino 恒指**现役原件**，禁写成快照自己的 inode）。 */
export interface ManifestRow {
  rel: string
  size: number
  mtimeMs: number
  kind: 'copy' | 'link'
  ino: number
}

/** 前一晚快照定位结果。 */
export interface PrevSnapshot {
  date: string
  uploadDir: string
  manifestFile: string
}

/**
 * 同步计划＝接力面／需新写面／超体积面（`copyBytes` 是本夜真实需要的新增字节）。
 * `srcAbs`＝硬链接的源；`rewritten`＝绊线命中数（size＋mtime 与前夜名单相同、却已是另一枚 inode＝
 * 有写入方以 rename 顶替了原件），这些件一律改走真复制，绝不把「换过内容的原件」当成没变。
 */
export interface SyncPlan {
  link: Array<{ rel: string; abs: string; size: number; mtimeMs: number; ino: number; srcAbs: string }>
  copy: UploadEntry[]
  oversize: UploadEntry[]
  copyBytes: number
  rewritten: number
}

/** 磁盘预算切分结果（`deferred` 一律计入缺失，禁当成「备份好了」）。 */
export interface BudgetSplit {
  kept: UploadEntry[]
  deferred: UploadEntry[]
  fits: boolean
}

/** 执行结果（landed 即名单行；bytesNew 为真实新写量，bytesTotal 为该夜快照的逻辑量）。 */
export interface ExecOutcome {
  copied: number
  linked: number
  failed: Array<{ rel: string; reason: string }>
  landed: ManifestRow[]
  bytesNew: number
  bytesTotal: number
}

/** 本腿汇总（返回给 Task 做告警与报告；`error` 非空即 partial 的理由）。 */
export interface UploadsLegResult {
  ok: number
  total: number
  missing: number
  bytes: number
  bytesNew: number
  status: string
  copied: number
  linked: number
  oversize: number
  deferred: number
  rewritten: number
  linkLive: boolean
  listed: number
  rosterTruncated: boolean
  error: string | null
}

/** 依赖注入面：单测用它把真实的 DB／配置／statfs 全部换成假件，生产调用一个都不传。 */
export interface UploadsLedgerRow {
  type: string
  file: string
  file_ids?: string | null
  size?: number
  count?: number
  total?: number
  missing?: number
  status: string
  error?: string | null
  created_at: string
}

export interface UploadsLegDeps {
  uploadsDir?: string
  backupRoot?: string
  rosterCap?: number
  maxFileBytes?: number
  linkLive?: boolean
  availBytes?: (dir: string) => number
  diskMarginBytes?: number
  writeLedger?: (row: UploadsLedgerRow) => Promise<void>
  writeAudit?: (params: Record<string, unknown>) => Promise<void>
}

/**
 * 递归列出目录内全部文件（相对路径以 / 分隔）。
 * 跳过 `thumbs`（缩略图派生物）：可经 `npx tsx ace.ts thumbnails:backfill` 全量重建，不进备份语义。
 * mtime 取整毫秒＝与名单文件里的可比对面（不同卷的 mtime 精度差异只会多复制一次＝偏安全，不会漏）。
 */
export function listUploadFiles(dir: string): UploadEntry[] {
  const out: UploadEntry[] = []
  const walk = (cur: string, prefix: string) => {
    for (const ent of fs.readdirSync(cur, { withFileTypes: true })) {
      if (ent.name === 'thumbs') continue
      const rel = prefix ? `${prefix}/${ent.name}` : ent.name
      const abs = path.join(cur, ent.name)
      if (ent.isDirectory()) {
        walk(abs, rel)
      } else {
        let size = 0
        let mtimeMs = 0
        let ino = 0
        try {
          const st = fs.statSync(abs)
          size = st.size
          mtimeMs = Math.round(st.mtimeMs)
          ino = Number(st.ino)
        } catch (e) {
          logger.debug({ err: e, file: rel }, '[backup] stat 失败，size/mtime 按 0（本夜按新文件处置）')
        }
        out.push({ rel, abs, size, mtimeMs, ino })
      }
    }
  }
  walk(dir, '')
  return out
}

/** 名单渲染：表头一行＋每枚一行（rel\tsize\tmtimeMs\tkind\tino）。 */
export function renderManifest(rows: readonly ManifestRow[]): string {
  const lines = [MANIFEST_HEADER]
  for (const r of rows) lines.push(`${r.rel}\t${r.size}\t${r.mtimeMs}\t${r.kind}\t${r.ino}`)
  return `${lines.join('\n')}\n`
}

/** 名单解析：坏行（缺列／非数字）跳过而不抛——名单是观测面，不能反过来把备份腿顶死。 */
export function parseManifest(text: string): Map<string, { size: number; mtimeMs: number; ino: number }> {
  const m = new Map<string, { size: number; mtimeMs: number; ino: number }>()
  for (const line of text.split('\n')) {
    if (!line.trim() || line.startsWith('#')) continue
    const [rel, size, mtimeMs, , ino] = line.split('\t')
    if (!rel) continue
    const s = Number(size)
    const t = Number(mtimeMs)
    if (!Number.isFinite(s) || !Number.isFinite(t)) continue
    // v1 名单没有第 5 列 ⇒ ino=0＝该枚不设绊线（宁可不绊，禁把旧名单读成「全被改写过」）
    const i = Number(ino)
    m.set(rel, { size: s, mtimeMs: t, ino: Number.isFinite(i) ? i : 0 })
  }
  return m
}

/**
 * 找接力源＝`<backupRoot>/<env>/` 下**早于本夜**、且带名单文件的最新日期目录。
 * 只认日期形态的目录名（YYYY-MM-DD 字典序＝时间序）；无名单＝那一夜没收过口，禁拿半截快照当基准。
 */
export function previousSnapshot(envRoot: string, t: string): PrevSnapshot | null {
  if (!fs.existsSync(envRoot)) return null
  const dates: string[] = []
  for (const ent of fs.readdirSync(envRoot, { withFileTypes: true })) {
    if (ent.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(ent.name) && ent.name < t) dates.push(ent.name)
  }
  dates.sort()
  for (const d of dates.reverse()) {
    const uploadDir = path.join(envRoot, d, FILES_SUBDIR)
    const manifestFile = path.join(uploadDir, MANIFEST_NAME)
    if (fs.existsSync(manifestFile)) return { date: d, uploadDir, manifestFile }
  }
  return null
}

/**
 * 出计划：未变（size＋mtime 都对得上，且绊线没命中）＝硬链接；其余＝新写；超单文件体积＝显式剔除。
 *
 * 硬链接的源随 `linkLive` 分两形（该值由调用方从 `system.backup_snapshot_link_live` 读，本函数不设缺省语义）：
 *   `linkLive=true`＝指向**现役原件** ⇒ 快照不再持有一份独立基线，那份基线能随保留窗轮转释放。
 *   `linkLive=false`＝指向**前一夜的快照件**（在跑的接力形）⇒ 基线被最新一夜长期钉住，永不释放。
 * 两种形态都必须先确认源在盘上：前夜件可能已被保留窗摘掉，此时真复制退回的是「再拷一次」而不是「少备一枚」。
 */
export function planUploadSync(
  files: readonly UploadEntry[],
  manifest: Map<string, { size: number; mtimeMs: number; ino: number }> | null,
  prev: PrevSnapshot | null,
  maxFileBytes: number,
  exists: (p: string) => boolean = fs.existsSync,
  linkLive: boolean = false,
): SyncPlan {
  const plan: SyncPlan = { link: [], copy: [], oversize: [], copyBytes: 0, rewritten: 0 }
  for (const f of files) {
    if (maxFileBytes > 0 && f.size > maxFileBytes) {
      plan.oversize.push(f)
      continue
    }
    const before = manifest?.get(f.rel)
    if (before && before.size === f.size && before.mtimeMs === f.mtimeMs) {
      if (before.ino !== 0 && f.ino !== 0 && before.ino !== f.ino) {
        plan.rewritten += 1 // 原件被换过一枚 inode ⇒ 一律真复制，本夜绝不链接「看着没变」的件
      } else {
        const srcAbs = linkLive ? f.abs : prev ? path.join(prev.uploadDir, f.rel) : null
        if (srcAbs && exists(srcAbs)) {
          plan.link.push({ rel: f.rel, abs: f.abs, size: f.size, mtimeMs: f.mtimeMs, ino: f.ino, srcAbs })
          continue
        }
      }
    }
    plan.copy.push(f)
    plan.copyBytes += f.size
  }
  return plan
}

/**
 * 磁盘预算闸：可用量减余量后放得下就全写；放不下就按目录序取放得下的那一段，其余延后（计入缺失）。
 * `availBytes` 取不到（非有限值）＝不设闸，让真实的复制失败去报 partial，而不是在这里静默少备。
 */
export function applyDiskBudget(plan: SyncPlan, availBytes: number, marginBytes: number = DISK_MARGIN_BYTES): BudgetSplit {
  const budget = availBytes - marginBytes
  if (!Number.isFinite(budget) || plan.copyBytes <= budget) {
    return { kept: plan.copy, deferred: [], fits: true }
  }
  let left = Math.max(0, Math.floor(budget))
  const kept: UploadEntry[] = []
  const deferred: UploadEntry[] = []
  for (const f of plan.copy) {
    if (f.size <= left) {
      kept.push(f)
      left -= f.size
    } else {
      deferred.push(f)
    }
  }
  return { kept, deferred, fits: false }
}

/** 执行：接力面 linkSync（失败退回真复制），新写面 copyFileSync；件件落进名单，半截不算落。 */
export function executeUploadSync(plan: SyncPlan, split: BudgetSplit, destUploads: string): ExecOutcome {
  const out: ExecOutcome = { copied: 0, linked: 0, failed: [], landed: [], bytesNew: 0, bytesTotal: 0 }
  for (const it of plan.link) {
    const dest = path.join(destUploads, it.rel)
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.rmSync(dest, { force: true }) // linkSync 撞已存在的路径会 EEXIST（重跑同一夜即此形）
      fs.linkSync(it.srcAbs, dest)
      out.linked += 1
      out.bytesTotal += it.size
      out.landed.push({ rel: it.rel, size: it.size, mtimeMs: it.mtimeMs, kind: 'link', ino: it.ino })
    } catch (e) {
      // 跨卷（EXDEV）／前夜件已被保留窗摘掉／权限——退回真复制，退不掉才记失败
      const msg = e instanceof Error ? e.message : String(e)
      logger.debug(`[backup] L2-files 接力退回复制 rel=${it.rel}: ${msg}`)
      copyInto(it.abs, dest, { rel: it.rel, size: it.size, mtimeMs: it.mtimeMs, ino: it.ino }, out)
    }
  }
  for (const f of split.kept) copyInto(f.abs, path.join(destUploads, f.rel), f, out)
  return out
}

function copyInto(
  abs: string,
  dest: string,
  src: { rel: string; size: number; mtimeMs: number; ino: number },
  out: ExecOutcome,
): void {
  try {
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.copyFileSync(abs, dest)
    out.copied += 1
    out.bytesNew += src.size
    out.bytesTotal += src.size
    // 名单里的 ino 恒写**原件**的 inode（复制件的 inode 与原件不同，写复制件 inode 会让绊线每晚都命中）
    out.landed.push({ rel: src.rel, size: src.size, mtimeMs: src.mtimeMs, kind: 'copy', ino: src.ino })
  } catch (e) {
    out.failed.push({ rel: src.rel, reason: `copy failed: ${e instanceof Error ? e.message : String(e)}` })
    logger.warn(`[cron] L2-files 复制失败 rel=${src.rel}`, e instanceof Error ? e.message : String(e))
  }
}

/** `file_ids` 入册名单：条数上限＝`system.backup_max_files`（键义＝名单入册上限），另设字节上限防 TEXT 溢出。 */
export function buildLedgerRoster(rels: readonly string[], cap: number): { json: string; listed: number; truncated: boolean } {
  const limit = Math.max(0, Math.floor(Number.isFinite(Number(cap)) ? Number(cap) : 0))
  const picked: string[] = []
  let used = 2 // 首尾方括号
  for (const rel of rels) {
    if (picked.length >= limit) break
    const cost = JSON.stringify(rel).length + (picked.length ? 1 : 0)
    if (used + cost > LEDGER_ROSTER_BYTES) break
    picked.push(rel)
    used += cost
  }
  return { json: JSON.stringify(picked), listed: picked.length, truncated: picked.length < rels.length }
}

/** 沿目录上溯到存在的祖先取真实可用字节；取不到返回 Infinity＝不拦（失败面自有 partial）。 */
export function freeBytes(dir: string): number {
  let cur = path.resolve(dir)
  for (let i = 0; i < 12; i++) {
    if (fs.existsSync(cur)) break
    const up = path.dirname(cur)
    if (up === cur) break
    cur = up
  }
  try {
    const st = fs.statfsSync(cur)
    return Number(st.bavail) * Number(st.bsize)
  } catch (e) {
    logger.debug({ err: e, dir: cur }, '[backup] statfs 取不到可用量，本夜不设磁盘闸')
    return Number.POSITIVE_INFINITY
  }
}

/** partial 的理由（写进 `error` 列）：按命中类别拼出非空串，禁止无理由的 partial。 */
function failureReason(parts: Array<[string, number]>): string | null {
  const hit = parts.filter(([, n]) => n > 0).map(([k, n]) => `${k}=${n}`)
  return hit.length ? hit.join(' ') : null
}

/**
 * L2-files 腿主入口。
 * 状态口径：`skipped`＝UPLOAD_DIR 不在位；`failed`＝列目录失败；`partial`＝超体积／复制失败／被磁盘闸延后；
 * 其余 `success`。**不再有任何「按上限截断」的分支。**
 */
export async function backupUploads(
  env: string,
  t: string,
  destRoot: string,
  deps: UploadsLegDeps = {},
): Promise<UploadsLegResult> {
  const uploadsDir = deps.uploadsDir ?? UPLOAD_DIR
  const backupRoot = deps.backupRoot ?? BACKUP_ROOT
  const relBase = `${env}/${t}/${FILES_SUBDIR}`
  const writeLedger = deps.writeLedger ?? (async (row: UploadsLedgerRow) => { await BackupLogs.create(row) })
  const writeAudit =
    deps.writeAudit ??
    (async (params) => { await cronAudit(null, 'cron.backup_files', 'backup_logs', `L2-files:${t}`, null, params) })
  const rosterCap = deps.rosterCap ?? (await systemBackupMaxFiles())
  const maxFileBytes = deps.maxFileBytes ?? (await systemBackupMaxFileBytes())
  const linkLive = deps.linkLive ?? (await systemBackupSnapshotLinkLive())
  const avail = deps.availBytes ?? freeBytes
  const marginBytes = deps.diskMarginBytes ?? DISK_MARGIN_BYTES

  const empty: UploadsLegResult = {
    ok: 0, total: 0, missing: 0, bytes: 0, bytesNew: 0, status: 'success',
    copied: 0, linked: 0, oversize: 0, deferred: 0, rewritten: 0, linkLive, listed: 0, rosterTruncated: false, error: null,
  }

  if (!fs.existsSync(uploadsDir)) {
    const error = `UPLOAD_DIR not exists: ${uploadsDir}`
    await writeLedger({ type: 'L2-files', file: relBase, status: 'skipped', error, created_at: now() })
    await writeAudit({ ok: 0, total: 0, missing: 0, bytes: 0, skipped: true, error })
    return { ...empty, status: 'skipped', error }
  }

  let all: UploadEntry[]
  try {
    all = listUploadFiles(uploadsDir)
  } catch (e) {
    const error = `list uploads failed: ${e instanceof Error ? e.message : String(e)}`
    logger.error('[cron] L2-files 列目录失败', e)
    await writeLedger({ type: 'L2-files', file: relBase, size: 0, count: 0, total: 0, missing: 0, status: 'failed', error, created_at: now() })
    await writeAudit({ ok: 0, total: 0, missing: 0, bytes: 0, status: 'failed', error })
    return { ...empty, status: 'failed', error }
  }

  const envRoot = path.join(backupRoot, env)
  const prev = previousSnapshot(envRoot, t)
  let manifest: Map<string, { size: number; mtimeMs: number; ino: number }> | null = null
  if (prev) {
    try {
      manifest = parseManifest(fs.readFileSync(prev.manifestFile, 'utf8'))
    } catch (e) {
      logger.warn(`[cron] L2-files 前夜名单读失败 dir=${prev.date}，本夜全量复制`, e instanceof Error ? e.message : String(e))
      manifest = null
    }
  }

  const plan = planUploadSync(all, manifest, prev, maxFileBytes, fs.existsSync, linkLive)
  const split = applyDiskBudget(plan, avail(destRoot), marginBytes)
  const destUploads = path.join(destRoot, FILES_SUBDIR)
  fs.mkdirSync(destUploads, { recursive: true })
  const exec = executeUploadSync(plan, split, destUploads)

  // 名单＝本夜真实落地面（失败的件不入名单 ⇒ 下一夜还会重来一次）
  let manifestError: string | null = null
  try {
    fs.writeFileSync(path.join(destUploads, MANIFEST_NAME), renderManifest(exec.landed))
  } catch (e) {
    manifestError = `manifest write failed: ${e instanceof Error ? e.message : String(e)}`
    logger.error('[cron] L2-files 名单写失败（接力源下夜会缺，本夜已落盘件不受影响）', e)
  }

  const failedCopy = exec.failed.length
  const missing = plan.oversize.length + split.deferred.length + failedCopy
  const reason = failureReason([
    ['oversize', plan.oversize.length],
    ['deferred-for-space', split.deferred.length],
    ['copy-failed', failedCopy],
    ['manifest-failed', manifestError ? 1 : 0],
  ])
  const status = missing > 0 || manifestError !== null ? 'partial' : 'success'
  const roster = buildLedgerRoster(exec.landed.map((r) => r.rel), rosterCap)

  await writeLedger({
    type: 'L2-files',
    file: relBase,
    file_ids: roster.json,
    size: exec.bytesTotal,
    count: exec.landed.length,
    total: all.length,
    missing,
    status,
    error: reason,
    created_at: now(),
  })
  await writeAudit({
    ok: exec.landed.length,
    total: all.length,
    missing,
    bytes: exec.bytesTotal,
    bytes_new: exec.bytesNew,
    copied: exec.copied,
    linked: exec.linked,
    oversize: plan.oversize.length,
    deferred: split.deferred.length,
    rewritten: plan.rewritten,
    link_live: linkLive,
    prev_snapshot: prev?.date ?? null,
    listed: roster.listed,
    roster_truncated: roster.truncated,
    status,
    error: reason,
  })

  return {
    ok: exec.landed.length,
    total: all.length,
    missing,
    bytes: exec.bytesTotal,
    bytesNew: exec.bytesNew,
    status,
    copied: exec.copied,
    linked: exec.linked,
    oversize: plan.oversize.length,
    deferred: split.deferred.length,
    rewritten: plan.rewritten,
    linkLive,
    listed: roster.listed,
    rosterTruncated: roster.truncated,
    error: reason,
  }
}
