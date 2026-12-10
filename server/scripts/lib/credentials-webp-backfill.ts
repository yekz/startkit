// server/scripts/lib/credentials-webp-backfill.ts — 凭证族存量件 WebP 回填的作业逻辑单源
//
// 口径单源 = docs/方案/-凭证原图WebP转码压缩方案.md §4（逐字裁「甲 生产写」）。
// 本文件只管「判据 + 步骤 + 计数」，入口（Ignitor boot／打印／退出码）在同目录上一级的
// `scripts/credentials-webp-backfill.ts`，形状照 `lib/md5-vendor-backfill.ts` 的先例：
// 逻辑与判据只在这一份里，spec 直测这一份（离线：临时目录 + 内存 RawClient，零 DB 零 Adonis）。
//
// 为什么档位不可能漂移：本文件**不写第二份档位**，直接 import 运行腿的同一枚
// `credential-encode.ts::encodeCredentialForStorage`（含 q85e6 常量与回读三判与「失败只不压」）。
// 于是「存量件」与「新上传件」走的是同一个函数，方案 §7 那条硬前提由 import 关系保证，不靠人对账。
//
// 单件顺序（禁乱序，方案 §4.4＝这是「404 窗口」与「孤儿件」两条线的分界）：
//   → 复核库内引用全部可达 → 删旧源件。
// 刷列永远排在删源之前；删源永远排在引用复核之后。任一步失败即**该件停止**（已写的 .webp 留着，
// 它是无害的多余件；旧源绝不删），下一件继续——一件坏不该让整批停摆，也不该把坏状态删掉。
//
// 幂等判据：目标 `.webp` 已在盘 ⇒ 只在「旧件已不在盘 且 库内已无旧引用」时判 done，
// 否则判 needs_attention 并停止（有则不覆＝绝不覆盖同名产物）。
//
// 隐私口径（凭证＝财务单据）：出口只打计数、字节与**序号**，不打文件名、不打图片内容、
// 不打引用串；单件失败只报 `#序号 + 步骤 + 原因码`。
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import {
  CREDENTIAL_SKIP_EXTS,
  encodeCredentialForStorage,
} from '../../app/services/credential-encode.js'

/** 凭证子目录名（与 `upload.ts::CREDENTIALS_SUBDIR` 同值；本脚本按目录整体扫描，禁自持副本改判逻辑）。 */
export const CREDENTIALS_SUBDIR = 'credentials'

/** 表名与列名（引用面单源＝`expenses.attachments`，TEXT 存 JSON.stringify 后的字符串数组）。 */
export const EXPENSES_TABLE = 'expenses'
export const ATTACHMENTS_COLUMN = 'attachments'

/** rawQuery 客户端接口（与 lib/md5-vendor-backfill.ts 同形状，脚本／spec 两处共用）。 */
export type RawClient = {
  rawQuery(sql: string, bindings?: readonly unknown[]): Promise<unknown>
}

/** SELECT 侧解包：mysql2 给 [rows, fields]，两形态兼容。 */
async function selectRows<T>(db: RawClient, sql: string, bindings?: readonly unknown[]): Promise<T[]> {
  const r = await db.rawQuery(sql, bindings)
  return (Array.isArray(r) ? (r[0] as T[]) : (r as T[])) ?? []
}

/** 盘上一枚凭证文件 */
export type DiskFile = { rel: string; bytes: number }
/** 库内一处引用（同一文件可被多行、同行多次引用） */
export type RefEntry = { expenseId: number; ref: string }

export type PlanAction =
  /** 会转码 */
  | 'transcode'
  /** 后缀在跳过集（已是 webp / gif 动图） */
  | 'skip_ext'
  /** 盘上有件、库内零引用 ⇒ 不动（改它没有可刷的列，删它属另一条清理决策） */
  | 'skip_unreferenced'
  /** 目标 .webp 已在盘 ⇒ 有则不覆，停手待人工 */
  | 'skip_target_exists'

export type PlanItem = {
  /** 盘上相对路径（credentials/<name>） */
  rel: string
  /** 新件相对路径（同目录同基名，后缀换 .webp） */
  newRel: string
  bytes: number
  /** 小写后缀（不含点；无扩展名＝空串） */
  suffix: string
  action: PlanAction
  refs: RefEntry[]
  reason: string | null
}

/** 只读扫描读数（`--status` 的口径） */
export type BackfillStatus = {
  files: number
  fileBytes: number
  /** 盘上是 .webp 的件数（转码终态） */
  onDiskWebp: number
  /** 库内凭证引用处数 */
  refs: number
  /** 库内引用但盘上缺件（缺件＝已删源而引用未刷，属事故面） */
  missingOnDisk: number
  /** 盘上有件但库内零引用 */
  unreferenced: number
  /** attachments 解析失败的行数（禁猜、禁写这些行） */
  malformedRows: number
  /** 计划会转码的件数与字节 */
  plannedFiles: number
  plannedBytes: number
  /** 计划产物字节＝dry-run 与 apply 同口径的真实读数（dry-run 也会真转码一次） */
  plannedOutBytes: number
}

/** 回填结果 */
export type BackfillResult = {
  status: BackfillStatus
  plan: PlanItem[]
  /** 实改（dry-run 下＝计划命中） */
  transcoded: number
  skippedExt: number
  skippedUnreferenced: number
  skippedTargetExists: number
  /** 转码腿判「不压」（坏字节／回读不过／字节未变小）⇒ 原样留盘，非失败 */
  fellBack: number
  failed: number
  bytesBefore: number
  bytesAfter: number
  refsUpdated: number
  rowsUpdated: number
  /** 单件失败台账：只带序号、步骤与原因码，禁带文件名 */
  failures: Array<{ index: number; step: string; reason: string }>
}

/** 后缀（小写不含点，无扩展名＝空串） */
function suffixOf(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot <= 0 ? '' : name.slice(dot + 1).toLowerCase()
}

/** 同基名换 .webp 的目标相对路径 */
function webpRel(rel: string): string {
  const dot = rel.lastIndexOf('.')
  return dot <= 0 ? `${rel}.webp` : `${rel.slice(0, dot)}.webp`
}

/**
 * 把库内引用串归一成盘上相对路径：剥 `/uploads/` 前缀 ＋ 剥凭证签名串。
 * 认不出的形态（外链 https）返回 null＝外部引用，本作业绝不触碰。
 */
export function refToRel(ref: unknown): string | null {
  const s = String(ref ?? '').trim()
  if (!s || s.includes('://')) return null
  const bare = s.replace(/\?e=\d+&s=[0-9a-f]{64}$/, '')
  const rel = bare.startsWith('/uploads/') ? bare.slice('/uploads/'.length) : bare
  return rel.startsWith(`${CREDENTIALS_SUBDIR}/`) ? rel : null
}

/** 递归列 `credentials/` 下的全部件（符号链接不跟，防逃出 uploads 根） */
export function listCredentialFiles(uploadsRoot: string): DiskFile[] {
  const out: DiskFile[] = []
  const walk = (absDir: string, relDir: string): void => {
    for (const ent of readdirSync(absDir, { withFileTypes: true })) {
      const abs = join(absDir, ent.name)
      const rel = `${relDir}/${ent.name}`
      if (ent.isSymbolicLink()) continue
      if (ent.isDirectory()) walk(abs, rel)
      else if (ent.isFile()) out.push({ rel, bytes: statSync(abs).size })
    }
  }
  const root = join(uploadsRoot, CREDENTIALS_SUBDIR)
  if (existsSync(root)) walk(root, CREDENTIALS_SUBDIR)
  return out.sort((a, b) => a.rel.localeCompare(b.rel))
}

/** 库内凭证引用台账：rel → 引用处，另带回「解析失败行数」计数 */
export type RefLedger = {
  byRel: Map<string, RefEntry[]>
  refs: number
  malformedRows: number
}

/** 读全量凭证引用行（只认 attachments 里含 credentials 的行；禁全表扫之外的隐式条件） */
export async function loadRefLedger(db: RawClient): Promise<RefLedger> {
  const rows = await selectRows<{ id: number | string; attachments: string | null }>(
    db,
    `SELECT id, ${ATTACHMENTS_COLUMN} AS attachments FROM ${EXPENSES_TABLE} WHERE ${ATTACHMENTS_COLUMN} LIKE ?`,
    [`%${CREDENTIALS_SUBDIR}/%`],
  )
  const byRel = new Map<string, RefEntry[]>()
  let refs = 0
  let malformedRows = 0
  for (const row of rows) {
    const id = Number(row.id)
    const raw = row.attachments
    if (raw === null || raw === undefined || raw === '') continue
    let arr: unknown
    try {
      arr = JSON.parse(String(raw))
    } catch {
      malformedRows += 1
      continue
    }
    if (!Array.isArray(arr)) {
      malformedRows += 1
      continue
    }
    for (const item of arr) {
      const rel = refToRel(item)
      if (!rel) continue
      refs += 1
      const list = byRel.get(rel) ?? []
      list.push({ expenseId: id, ref: String(item) })
      byRel.set(rel, list)
    }
  }
  return { byRel, refs, malformedRows }
}

/** 盘上件 ∪ 库内引用 的对账（缺件＝库说有、盘上没有） */
export function countMissing(ledger: RefLedger, files: DiskFile[]): number {
  const present = new Set(files.map((f) => f.rel))
  let missing = 0
  for (const [rel, entries] of ledger.byRel) {
    if (!present.has(rel)) missing += entries.length
  }
  return missing
}

/** 只出读数与计划，绝不动盘、绝不动库 */
export function buildPlan(files: DiskFile[], ledger: RefLedger, uploadsRoot: string): PlanItem[] {
  return files.map((f) => {
    const suffix = suffixOf(f.rel)
    const refs = ledger.byRel.get(f.rel) ?? []
    const target = webpRel(f.rel)
    if (CREDENTIAL_SKIP_EXTS.has(suffix)) {
      return { rel: f.rel, newRel: target, bytes: f.bytes, suffix, action: 'skip_ext', refs, reason: `后缀 ${suffix || '(无)'} 属跳过集` }
    }
    if (refs.length === 0) {
      return { rel: f.rel, newRel: target, bytes: f.bytes, suffix, action: 'skip_unreferenced', refs, reason: '库内零引用（改它无可刷的列）' }
    }
    const targetRef = ledger.byRel.get(target)
    if (existsSync(join(uploadsRoot, target)) || (targetRef && targetRef.length > 0)) {
      return { rel: f.rel, newRel: target, bytes: f.bytes, suffix, action: 'skip_target_exists', refs, reason: '目标件已在盘或已在库（有则不覆）' }
    }
    return { rel: f.rel, newRel: target, bytes: f.bytes, suffix, action: 'transcode', refs, reason: null }
  })
}

/** uploads 根属运行环境（env UPLOAD_DIR），逻辑层不持有 ⇒ 由调用方逐层显式传入。 */

/** `--status` 读数（零写） */
export async function readStatus(db: RawClient, uploadsRoot: string): Promise<BackfillStatus> {
  const files = listCredentialFiles(uploadsRoot)
  const ledger = await loadRefLedger(db)
  const plan = buildPlan(files, ledger, uploadsRoot)
  const transcodable = plan.filter((p) => p.action === 'transcode')
  return {
    files: files.length,
    fileBytes: files.reduce((s, f) => s + f.bytes, 0),
    onDiskWebp: files.filter((f) => suffixOf(f.rel) === 'webp').length,
    refs: ledger.refs,
    missingOnDisk: countMissing(ledger, files),
    unreferenced: plan.filter((p) => p.action === 'skip_unreferenced').length,
    malformedRows: ledger.malformedRows,
    plannedFiles: transcodable.length,
    plannedBytes: transcodable.reduce((s, p) => s + p.bytes, 0),
    plannedOutBytes: 0,
  }
}

export type ApplyOptions = {
  dryRun: boolean
  /** 旧件备份根目录（其下按 rel 原样建目录树） */
  backupRoot: string
  /** uploads 根（credentials 的父目录） */
  uploadsRoot: string
}

function md5(buf: Buffer): string {
  return createHash('md5').update(buf).digest('hex')
}

/** 单件落地（顺序硬约束；任一步抛错即停止该件，旧件绝不删） */
async function applyItem(
  db: RawClient,
  item: PlanItem,
  opts: ApplyOptions,
): Promise<{ ok: boolean; fellBack: boolean; bytesAfter: number; step: string; reason: string }> {
  const absOld = join(opts.uploadsRoot, item.rel)
  const absNew = join(opts.uploadsRoot, item.newRel)
  const source = readFileSync(absOld)

  const enc = await encodeCredentialForStorage(source, item.suffix)
  if (!enc.transcoded) {
    return { ok: true, fellBack: true, bytesAfter: item.bytes, step: 'encode', reason: enc.reason ?? '转码腿判不压' }
  }
  // 这里只真转码一次拿实产字节，备份腿与新件腿都不跑。
  if (opts.dryRun) {
    return { ok: true, fellBack: false, bytesAfter: enc.data.length, step: 'plan', reason: 'dry-run' }
  }

  // 1) 备份旧件（先备份后动盘＝回滚面在场）
  const backupAbs = join(opts.backupRoot, item.rel)
  mkdirSync(join(backupAbs, '..'), { recursive: true })
  writeFileSync(backupAbs, source)
  if (md5(readFileSync(backupAbs)) !== md5(source)) {
    return { ok: false, fellBack: false, bytesAfter: item.bytes, step: 'backup', reason: '备份件指纹与源件不一致' }
  }

  // 2) 写新件 + 回读校验（可解码／是 webp／尺寸>0／字节等于发射字节）
  mkdirSync(join(absNew, '..'), { recursive: true })
  writeFileSync(absNew, enc.data)
  const onDisk = readFileSync(absNew)
  if (onDisk.length !== enc.data.length) {
    return { ok: false, fellBack: false, bytesAfter: item.bytes, step: 'write', reason: '落盘字节与发射字节不等' }
  }
  const meta = await sharp(onDisk).metadata()
  if (meta.format !== 'webp' || !meta.width || !meta.height) {
    return { ok: false, fellBack: false, bytesAfter: item.bytes, step: 'verify', reason: '新件回读非有效 webp' }
  }

  // 3) 刷列：按行 parse → 换引用 → JSON.stringify（与 AppBaseModel 写侧序列化同形）
  const ids = [...new Set(item.refs.map((r) => r.expenseId))]
  for (const id of ids) {
    const rows = await selectRows<{ attachments: string | null }>(
      db,
      `SELECT ${ATTACHMENTS_COLUMN} AS attachments FROM ${EXPENSES_TABLE} WHERE id = ?`,
      [id],
    )
    if (rows.length !== 1) {
      return { ok: false, fellBack: false, bytesAfter: enc.data.length, step: 'db-read', reason: `行读回 ${String(rows.length)} 条` }
    }
    const parsed = JSON.parse(String(rows[0]?.attachments ?? '[]'))
    if (!Array.isArray(parsed)) {
      return { ok: false, fellBack: false, bytesAfter: enc.data.length, step: 'db-read', reason: 'attachments 非数组' }
    }
    const swapped = parsed.map((x: unknown) => {
      const rel = refToRel(x)
      return rel === item.rel ? String(x).replace(item.rel, item.newRel) : x
    })
    const nextText = JSON.stringify(swapped)
    const res = (await db.rawQuery(
      `UPDATE ${EXPENSES_TABLE} SET ${ATTACHMENTS_COLUMN} = ? WHERE id = ?`,
      [nextText, id],
    )) as unknown
    const affected = Number(
      (res as Array<{ affectedRows?: number }> & { affectedRows?: number } & [{ affectedRows?: number }])[0]?.affectedRows ??
        (res as { affectedRows?: number }).affectedRows ??
        1,
    )
    if (affected < 1) {
      return { ok: false, fellBack: false, bytesAfter: enc.data.length, step: 'db-write', reason: 'UPDATE 零命中' }
    }
    // 4) 复核：该行已无旧引用、且新引用串在场
    const after = await selectRows<{ attachments: string | null }>(
      db,
      `SELECT ${ATTACHMENTS_COLUMN} AS attachments FROM ${EXPENSES_TABLE} WHERE id = ?`,
      [id],
    )
    const text = String(after[0]?.attachments ?? '')
    const rels = (JSON.parse(text || '[]') as unknown[]).map((x) => refToRel(x))
    if (rels.includes(item.rel)) {
      return { ok: false, fellBack: false, bytesAfter: enc.data.length, step: 'db-verify', reason: '刷列后旧引用仍在场' }
    }
    if (!rels.includes(item.newRel)) {
      return { ok: false, fellBack: false, bytesAfter: enc.data.length, step: 'db-verify', reason: '刷列后新引用缺席' }
    }
  }

  // 5) 复核新件可达（库内引用指向的盘上件必须在）→ 才允许删旧源
  if (!existsSync(absNew)) {
    return { ok: false, fellBack: false, bytesAfter: enc.data.length, step: 'fs-verify', reason: '删源前新件已不在盘' }
  }
  rmSync(absOld, { force: true })
  return { ok: true, fellBack: false, bytesAfter: enc.data.length, step: 'done', reason: '' }
}

/** 主作业：扫描 → 计划 → （dry-run 停在这里）→ 逐件串行落地 */
export async function backfillCredentialsWebp(
  db: RawClient,
  opts: ApplyOptions,
): Promise<BackfillResult> {
  const files = listCredentialFiles(opts.uploadsRoot)
  const ledger = await loadRefLedger(db)
  const plan = buildPlan(files, ledger, opts.uploadsRoot)
  const status: BackfillStatus = {
    files: files.length,
    fileBytes: files.reduce((s, f) => s + f.bytes, 0),
    onDiskWebp: files.filter((f) => suffixOf(f.rel) === 'webp').length,
    refs: ledger.refs,
    missingOnDisk: countMissing(ledger, files),
    unreferenced: plan.filter((p) => p.action === 'skip_unreferenced').length,
    malformedRows: ledger.malformedRows,
    plannedFiles: plan.filter((p) => p.action === 'transcode').length,
    plannedBytes: plan.filter((p) => p.action === 'transcode').reduce((s, p) => s + p.bytes, 0),
    plannedOutBytes: 0,
  }
  const r: BackfillResult = {
    status,
    plan,
    transcoded: 0,
    skippedExt: 0,
    skippedUnreferenced: 0,
    skippedTargetExists: 0,
    fellBack: 0,
    failed: 0,
    bytesBefore: 0,
    bytesAfter: 0,
    refsUpdated: 0,
    rowsUpdated: 0,
    failures: [],
  }
  // ECS 2 核机型：逐件串行、禁多进程（同 thumbnails.ts 的 sharp.concurrency(1) 口径）
  sharp.concurrency(1)
  for (const [index, item] of plan.entries()) {
    if (item.action === 'skip_ext') {
      r.skippedExt += 1
      continue
    }
    if (item.action === 'skip_unreferenced') {
      r.skippedUnreferenced += 1
      continue
    }
    if (item.action === 'skip_target_exists') {
      r.skippedTargetExists += 1
      continue
    }
    // 单件异常（读盘失败／SQL 抛错／磁盘写错）也必须**只停该件**：整批 36 件里一件抛错，
    // 不该让后面 35 件白跑，更不该把已成功的件状态留在半程。件内步骤自带 ok/fail 判定，
    // 这里兜住的是「判定之外的抛错」，落账 step='exception'（原因只到消息级，禁带路径外的敏感串）。
    let out: Awaited<ReturnType<typeof applyItem>>
    try {
      out = await applyItem(db, item, opts)
    } catch (e) {
      // 隐私口径兜底：fs 类异常的 message 天生带全路径（ENOENT: no such file or directory, open '<abs>'），
      // 落账前把 uploads 根与本件相对路径抹成占位符，出口只剩「哪一步的什么错」，不留单据名。
      const raw = e instanceof Error ? e.message : String(e)
      const scrubbed = raw.split(opts.uploadsRoot).join('<UPLOADS>').split(item.rel).join('<FILE>').slice(0, 200)
      out = { ok: false, fellBack: false, bytesAfter: item.bytes, step: 'exception', reason: scrubbed }
    }
    if (!out.ok) {
      r.failed += 1
      r.failures.push({ index, step: out.step, reason: out.reason })
      continue
    }
    if (out.fellBack) {
      r.fellBack += 1
      continue
    }
    r.transcoded += 1
    r.bytesBefore += item.bytes
    r.bytesAfter += out.bytesAfter
    r.refsUpdated += item.refs.length
    r.rowsUpdated += new Set(item.refs.map((x) => x.expenseId)).size
    status.plannedOutBytes += out.bytesAfter
  }
  return r
}

/** CLI 参数解析（三档：`--status` 只读数／`--dry-run` 出计划零写／落地需 `--backup=<目录>`） */
export type Invocation = { status: boolean; dryRun: boolean; backupRoot: string; error: string | null }
const FLAG_RE = /^--(status|dry-run|backup=.+)$/
export function parseInvocation(argv: string[]): Invocation {
  const unknown = argv.filter((a) => !FLAG_RE.test(a))
  if (unknown.length > 0) {
    return { status: false, dryRun: false, backupRoot: '', error: `未知参数：${unknown.join(' ')}` }
  }
  const backups = argv.filter((a) => a.startsWith('--backup='))
  if (backups.length > 1) {
    return { status: false, dryRun: false, backupRoot: '', error: '--backup 只允许一枚' }
  }
  const status = argv.includes('--status')
  const dryRun = argv.includes('--dry-run')
  const backupRoot = (backups[0] ?? '').slice('--backup='.length).trim()
  if (status && dryRun) {
    return { status: false, dryRun: false, backupRoot: '', error: '--status 与 --dry-run 互斥（前者只读数、后者出计划）' }
  }
  if (status && backupRoot) {
    return { status: false, dryRun: false, backupRoot: '', error: '--status 是只读档，不该给 --backup' }
  }
  if (!status && !dryRun && !backupRoot) {
    return { status: false, dryRun: false, backupRoot: '', error: '落地档必须显式给 --backup=<旧件备份目录>（禁无备份写盘写库）' }
  }
  return { status, dryRun, backupRoot, error: null }
}
