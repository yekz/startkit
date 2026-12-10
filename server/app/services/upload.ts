// server/app/services/upload.ts — P0-02 附件存储封装（§3.6.2）+ P2-19 Drive 统一
//
// 约定（E-18 / §3.6）：
//   - 附件统一落 Drive `uploads` disk（部署机 env 注入绝对路径；开发默认 ./shared/uploads）
//   - **落库只存相对路径**（如 avatars/u_12_169.jpg），禁止绝对 URL
//   - 子目录由调用方传（avatars / photos / attachments / credentials），文件名服务端生成（防注入、防覆盖）
//   - 静态访问由 nginx `location /uploads/` 直接服务；**例外**：`credentials/`（凭证类，老板
//     定「乙·新子目录＋只对它签名」）由 nginx carve-out 转服务端校验路由，URL 必带
//     签名 `?e=<过期毫秒>&s=<HMAC-SHA256>`，未带/过期/伪造一律 403（机制见本文件「凭证签名」段）
//
// 回退策略：@adonisjs/drive/services/main 需要 AdonisJS app boot 后才能解析。
// Japa 测试进程本身不 boot app（bootstrap.ts 只 spawn 独立 HTTP server），
// 故检测到 Drive 不可用时回退到裸 fs 实现——接口不变、Japa 进程零侵入。
// server 生产进程始终走 Drive（更优雅的抽象层，未来可换 S3/OSS）。

import { randomBytes, createHmac, timingSafeEqual } from 'node:crypto'
import { createReadStream, writeFileSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { MultipartFile } from '@adonisjs/bodyparser'
import logger from '@adonisjs/core/services/logger'
import { generateThumbs } from './thumbnails.js'
import { encodeCredentialForStorage } from './credential-encode.js'

// ─── Drive vs fs 运行时检测 ──────────────────────────────────────────
// server 进程（AdonisJS boot 后）→ 走 Drive；Japa 测试进程 → 走 fs fallback
enum Backend { DRIVE, FS }
let _backend: Backend | null = null
// 动态 import 到的 Drive 服务真实类型（从模块 default 导出派生，禁在此再引 any）
type DriveService = Awaited<typeof import('@adonisjs/drive/services/main')>['default']
let _driveInstance: DriveService | null = null

async function detectBackend(): Promise<Backend> {
  if (_backend !== null) return _backend
  try {
    // 动态 import —— 在 AdonisJS boot 后的 server 进程里成功，Japa 进程里抛
    const mod = await import('@adonisjs/drive/services/main')
    _driveInstance = (mod.default ?? mod) as DriveService
    _backend = Backend.DRIVE
  } catch {
    _backend = Backend.FS
  }
  return _backend
}

/** DRIVE 分支才调用到的私有取件：显式判空，避免模块级可空实例直接解引用。 */
function driveOrThrow(): DriveService {
  if (!_driveInstance) throw new Error('Drive backend not initialized')
  return _driveInstance
}

/** multipart 临时路径取件：显式判空（bodyparser 落盘后才会有值）。 */
function tmpPathOrThrow(file: MultipartFile): string {
  const p = file.tmpPath
  if (!p) throw new Error('multipart tmpPath missing')
  return p
}

function uploadDirAbs(): string {
  return process.env.UPLOAD_DIR || './shared/uploads'
}

// ─── 落盘扩展名白名单（单源，落盘侧唯一判定） ─────────────────────────
//
// 必要性：`/uploads/*` 是公开静态目录（nginx alias + AdonisJS 兜底两条路径），任意扩展名可落盘
// 即等于「上传即托管」→ 存储型 XSS 与滥用面。故所有落盘入口（multipart controller / Buffer 转存）
// 共判这一份名单（铁律 11.2 单源，禁在调用方各持副本）。
//
// 取 image 族：真实业务用法全部是图片（小程序 wx.chooseMedia mediaType ['image']、admin-web 贴图）。
// `heic` 保留 = iOS 拍照默认格式；`svg` **不在名单** —— 它是可携带脚本的图片格式，托管即 XSS。
export const ALLOWED_UPLOAD_EXTS: ReadonlySet<string> = new Set([
  'jpg', 'jpeg', 'png', 'webp', 'gif', 'heic', 'bmp',
])

/** 从入参取小写后缀（入参可为 '.jpg' / 'jpg' / 原始文件名 'a.b.JPG'）。 */
function extSuffix(ext: string): string {
  const raw = ext.includes('.') ? ext.slice(ext.lastIndexOf('.') + 1) : ext
  return raw.trim().toLowerCase()
}

/**
 * 落盘后缀闸门：命中白名单返回小写后缀（不含点），否则抛错。
 * 供本模块入口调用；也供 controller 复用同一判定（错误文案可自持）。
 */
export function assertAllowedUploadExt(ext: string): string {
  const suffix = extSuffix(ext)
  if (!suffix || !ALLOWED_UPLOAD_EXTS.has(suffix)) {
    throw new Error(`不支持的落盘扩展名: .${suffix || '(无扩展名)'}（仅允许 ${[...ALLOWED_UPLOAD_EXTS].join('/')}）`)
  }
  return suffix
}

/**
 * 附件根目录（供日志/诊断用；实际读写走 Drive 或 fs，见 detectBackend）。
 * 与 tasks/_utils.ts 的 UPLOAD_DIR 同口径：部署机 env 注入绝对路径，开发默认相对 server/ 运行目录。
 */
export function uploadDir(): string {
  return uploadDirAbs()
}

// ─── Drive 实现（server 生产进程） ────────────────────────────────────

/**
 * multipart 落盘后的自检（Drive / fs / 凭证转码三条腿共用，文案单源）。
 * 判据在场的原因：bodyparser 的 size 等限制只置 `hasErrors`，不拦落盘动作本身。
 */
function assertMultipartFileOk(file: MultipartFile): void {
  if (!file.hasErrors) return
  const first = file.errors[0]
  throw new Error(`附件落盘失败: ${first?.message ?? 'unknown'} (${first?.type ?? ''})`)
}

async function saveUploadViaDrive(file: MultipartFile, subDir: string): Promise<string> {
  const name = `${Date.now()}_${randomBytes(6).toString('hex')}${(file.extname ? `.${file.extname}` : '')}`
  const key = `${subDir}/${name}`
  const d = driveOrThrow()
  await d.use('uploads').putStream(key, createReadStream(tmpPathOrThrow(file)), { visibility: 'public' })
  assertMultipartFileOk(file)
  return key
}

async function saveUploadBufferViaDrive(data: Buffer, subDir: string, ext: string): Promise<string> {
  const cleanExt = ext.includes('.') ? ext.slice(ext.lastIndexOf('.')).toLowerCase() : `.${ext.toLowerCase()}`
  const name = `${Date.now()}_${randomBytes(6).toString('hex')}${cleanExt}`
  const key = `${subDir}/${name}`
  const d = driveOrThrow()
  await d.use('uploads').put(key, data, { visibility: 'public' })
  return key
}

async function readUploadViaDrive(rel: string): Promise<Buffer | null> {
  const disk = driveOrThrow().use('uploads')
  if (!(await disk.exists(rel))) return null
  return Buffer.from(await disk.getBytes(rel))
}

async function uploadDirReadyViaDrive(): Promise<boolean> {
  // 不探空 key（Drive 的 exists('') 抛 `Invalid key ""`，089e9770 回归）；与 FS 分支
  // 同语义检测盘 root 目录存在性（config/drive.ts uploads disk location == uploadDirAbs()）。
  return existsSync(uploadDirAbs())
}

// ─── fs 实现（Japa 测试进程 fallback） ────────────────────────────────

async function saveUploadViaFs(file: MultipartFile, subDir: string): Promise<string> {
  const name = `${Date.now()}_${randomBytes(6).toString('hex')}${(file.extname ? `.${file.extname}` : '')}`
  const rel = `${subDir}/${name}`
  const abs = join(uploadDirAbs(), rel)
  mkdirSync(dirname(abs), { recursive: true })
  // file.tmpPath 已由 bodyparser 落盘 → 复制到目标
  writeFileSync(abs, readFileSync(tmpPathOrThrow(file)))
  assertMultipartFileOk(file)
  return rel
}

async function saveUploadBufferViaFs(data: Buffer, subDir: string, ext: string): Promise<string> {
  const cleanExt = ext.includes('.') ? ext.slice(ext.lastIndexOf('.')).toLowerCase() : `.${ext.toLowerCase()}`
  const name = `${Date.now()}_${randomBytes(6).toString('hex')}${cleanExt}`
  const rel = `${subDir}/${name}`
  const abs = join(uploadDirAbs(), rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, data)
  return rel
}

async function readUploadViaFs(rel: string): Promise<Buffer | null> {
  const abs = join(uploadDirAbs(), rel)
  if (!existsSync(abs)) return null
  return readFileSync(abs)
}

async function uploadDirReadyViaFs(): Promise<boolean> {
  return existsSync(uploadDirAbs())
}

// ─── 公共接口（按 backend 路由） ───────────────────────────────────────

/**
 * multipart 临时件的收口删除（ECS 体检 §7 Q-新1）。
 *
 * 事实依据（读的是装的这份，不是文档口径）：`@adonisjs/bodyparser` 11.0.4 全包只有两处 unlink
 * ＝落盘失败回滚（`build/bodyparser_middleware-*.js` 的 streamFile catch）与 EXDEV 跨盘复制后删源
 * （`build/file-*.js` 的 moveFile）。包内没有任何「请求结束后清扫临时件」的腿，也没有可配置的清理项。
 * 而本模块三条消费腿（Drive `putStream` 读流／fs `readFileSync` 复制／凭证转码读 buffer）一律**只读
 * `tmpPath`、从不 `move()`** ⇒ 每枚上传（含被校验拒掉的）都在 `/tmp` 留一枚永久副本，
 * 现查 295 枚／590 MB、最老一枚已三日。故在 saveUpload 出口显式删。
 *
 * best-effort：删失败只 warn，绝不把已落盘的照片回滚成失败请求，也不掩盖调用方正要抛的那个错。
 */
function discardMultipartTmp(file: MultipartFile): void {
  const p = file.tmpPath
  if (!p) return
  try {
    rmSync(p)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      logger.warn({ err, path: p }, 'multipart 临时件收口删除失败（不影响本次上传结果）')
    }
  }
}

/**
 * 保存 multipart 上传文件 → uploads disk / fs，返回**相对路径**。
 *
 * 落盘成功后顺手预生成两档缩略图（best-effort：失败只告警、不回滚上传，见 thumbnails.ts）。
 * 凭证族两处特例＝**不产缩略**（旁路面）且**落盘前压原图**（WebP q85e6，见 `credential-encode.ts`）。
 *
 * @param file 官方 bodyparser 解析出的 MultipartFile（request.file('xxx')）
 * @param subDir 子目录（如 'avatars' / 'photos' / 'attachments'）
 * @returns 相对路径（如 avatars/u_12_169.jpg）；调用方直接存库
 */
export async function saveUpload(file: MultipartFile, subDir: string): Promise<string> {
  // 临时件收口＝函数级 finally：成功腿与抛错腿（白名单拒、落盘失败）都不得把副本留在 /tmp
  try {
    const backend = await detectBackend()
    // 凭证族落盘前过转码闸（甲档＝只压原图、不出小图，口径单源见 `credential-encode.ts`）：
    // 过闸＝以 WebP 字节 + `.webp` 后缀走同一命名通路；不过闸＝字节与后缀逐字不动，仍走下方收口前通路
    // （含历史无扩展名件）。转码腿失败只「不压」，绝不抛给上传请求、绝不丢图。
    if (isCredentialsSubDir(subDir) && file.tmpPath) {
      const enc = await encodeCredentialForStorage(readFileSync(file.tmpPath), extSuffix(String(file.extname ?? '')))
      if (enc.transcoded) {
        const key = backend === Backend.DRIVE
          ? await saveUploadBufferViaDrive(enc.data, subDir, enc.ext)
          : await saveUploadBufferViaFs(enc.data, subDir, enc.ext)
        assertMultipartFileOk(file)
        // 凭证族在此返回＝不产缩略：thumbs/ 属公开直出目录，凭证缩略＝签名收口的旁路泄漏面（收口批）。
        return key
      }
    }
    const rel = backend === Backend.DRIVE
      ? await saveUploadViaDrive(file, subDir)
      : await saveUploadViaFs(file, subDir)
    // 凭证图不产缩略（收口批）：thumbs/ 属公开直出目录，凭证缩略＝签名收口的旁路泄漏面。
    // 端上缩略派生失败会回退原图 URL（s-photo-grid/url.ts 既有兜底），显示不受影响。
    if (!isCredentialsRel(rel)) await generateThumbs(tmpPathOrThrow(file), rel, writeUploadBufferAt)
    return rel
  } finally {
    discardMultipartTmp(file)
  }
}

/**
 * 保存 Buffer 内容，返回**相对路径**。
 * 供非 multipart 场景（如云端拉取后转存）复用。
 *
 * 入口即闸：扩展名必须命中 ALLOWED_UPLOAD_EXTS（本模块单源），不合法直接抛错、不落盘。
 * 落盘成功后顺手预生成两档缩略图（best-effort，语义同 saveUpload）。
 *
 * @param data 文件内容
 * @param subDir 子目录
 * @param ext 扩展名（含点，如 '.jpg'；传原始文件名会自动取扩展名）
 */
export async function saveUploadBuffer(data: Buffer, subDir: string, ext: string): Promise<string> {
  assertAllowedUploadExt(ext)
  const backend = await detectBackend()
  // 凭证族转码闸（口径同 saveUpload，两条落盘入口共用 `credential-encode.ts` 单源，禁只挂一条）：
  // 只有真转码才同时换字节与后缀，其余情形出参逐字等于入参 ⇒ 非凭证族行为零变化。
  const enc = isCredentialsSubDir(subDir) ? await encodeCredentialForStorage(data, extSuffix(ext)) : null
  const payload = enc && enc.transcoded ? { data: enc.data, ext: enc.ext } : { data, ext }
  const rel = backend === Backend.DRIVE
    ? await saveUploadBufferViaDrive(payload.data, subDir, payload.ext)
    : await saveUploadBufferViaFs(payload.data, subDir, payload.ext)
  // 凭证图不产缩略（口径同 saveUpload）：防公开 thumbs/ 目录成为签名收口的旁路。
  if (!isCredentialsRel(rel)) await generateThumbs(data, rel, writeUploadBufferAt)
  return rel
}

/**
 * 在 uploads disk 的**原样相对路径**写入 Buffer（父目录自动创建）——供缩略图等派生物复用同一落盘后端。
 * 与 saveUploadBuffer 的差别：路径不由本模块命名（调用方给定），仍走 isSafeRelPath 防穿越。
 */
export async function writeUploadBufferAt(rel: string, data: Buffer): Promise<void> {
  if (!isSafeRelPath(rel)) throw new Error(`非法落盘路径: ${rel}`)
  const backend = await detectBackend()
  if (backend === Backend.DRIVE) {
    await driveOrThrow().use('uploads').put(rel, data, { visibility: 'public' })
    return
  }
  const abs = join(uploadDirAbs(), rel)
  mkdirSync(dirname(abs), { recursive: true })
  writeFileSync(abs, data)
}

/**
 * 校验相对路径是否安全（防路径穿越）。供读取侧防御性使用。
 */
export function isSafeRelPath(rel: string): boolean {
  if (!rel || typeof rel !== 'string') return false
  if (rel.includes('..') || rel.startsWith('/') || /^[a-zA-Z]:/.test(rel)) return false
  return true
}

/**
 * 通过相对路径读取文件内容（Buffer）。不存在返回 null。
 */
export async function readUpload(rel: string): Promise<Buffer | null> {
  if (!isSafeRelPath(rel)) return null
  const backend = await detectBackend()
  return backend === Backend.DRIVE
    ? readUploadViaDrive(rel)
    : readUploadViaFs(rel)
}

/** `/uploads/*` 静态前缀（nginx location 与 uploadUrl 的对外形态，单源）。 */
export const UPLOADS_URL_PREFIX = '/uploads/'

// ─── 凭证签名（乙·新子目录＋只对它签名，方案 ） ────────────────
//
// 凭证类上传落 `credentials/` 子目录，其对外 URL 一律带签名：
//   `/uploads/credentials/<file>?e=<过期毫秒时间戳>&s=<hex HMAC-SHA256>`
// HMAC 载荷 = `<相对路径（不含 /uploads/ 前缀）>|<e>`，密钥 = env `UPLOADS_SIGN_SECRET`
// （真值单源 canon.secrets.yaml，生产注入 ECS shared/.env）。
// 有效期 = env `UPLOADS_SIGN_TTL_DAYS`（默认 7 天，与 nginx 7d 缓存口径一致）。
// fail-closed：缺密钥时**拒绝签发**（uploadUrl 返回 null，调用方禁回落成公开 URL）。
// 校验侧单源 = verifyUploadSignature（routes.ts 兜底路由与发布自检共用）。
// 端上/后台渲染零改动：签名在「服务端生成对外 URL 的那一层」追加，过期后页面重新取数即刷新。

/** 凭证类子目录名单源（上传白名单与读侧校验同用此值）。 */
export const CREDENTIALS_SUBDIR = 'credentials'

const SIGN_SECRET_ENV = 'UPLOADS_SIGN_SECRET'
const SIGN_TTL_DAYS_ENV = 'UPLOADS_SIGN_TTL_DAYS'
const DEFAULT_SIGN_TTL_DAYS = 7

/** 签名查询串形态（?e=<毫秒>&s=<64hex>）——剥签名与自证共用单源正则。 */
const SIGN_QUERY_RE = /\?e=\d+&s=[0-9a-f]{64}$/

/** rel 是否落凭证子目录（`credentials/<file>`，相对路径形态）。 */
export function isCredentialsRel(rel: string): boolean {
  return typeof rel === 'string' && rel.startsWith(`${CREDENTIALS_SUBDIR}/`)
}

/**
 * 落盘入参的 `subDir` 是否凭证类（写侧判定，与 rel 侧的 `isCredentialsRel` 同一份名单源）。
 * 消费方＝转码闸挂点（`saveUpload` / `saveUploadBuffer`）：凭证族是唯一压原图的族。
 */
export function isCredentialsSubDir(subDir: string): boolean {
  return typeof subDir === 'string' && subDir.trim() === CREDENTIALS_SUBDIR
}

function uploadsSignSecret(): string {
  return String(process.env[SIGN_SECRET_ENV] || '').trim()
}

/** 签名有效期毫秒：env 天数（非法/缺省回 7 天）。 */
export function uploadsSignTtlMs(): number {
  const days = Number(process.env[SIGN_TTL_DAYS_ENV] || '')
  const d = Number.isFinite(days) && days > 0 ? days : DEFAULT_SIGN_TTL_DAYS
  return d * 24 * 60 * 60 * 1000
}

function hmacSign(rel: string, e: number, secret: string): string {
  return createHmac('sha256', secret).update(`${rel}|${e}`).digest('hex')
}

/**
 * 为凭证类相对路径签发带签名对外 URL。
 * 非 credentials 路径返回 null（签名机制只覆盖凭证子目录，其余保持公开直读）；
 * 缺密钥返回 null = **拒签**（fail-closed，调用方必须当作错误处理，禁回落公开 URL）。
 */
export function signUploadUrl(rel: string, nowMs: number = Date.now()): string | null {
  if (!isSafeRelPath(rel) || !isCredentialsRel(rel)) return null
  const secret = uploadsSignSecret()
  if (!secret) return null
  const e = nowMs + uploadsSignTtlMs()
  return `${UPLOADS_URL_PREFIX}${rel}?e=${e}&s=${hmacSign(rel, e, secret)}`
}

/**
 * 校验凭证类读取请求的签名：rel 必须在 credentials 下、e 为纯数字毫秒且未过期、
 * s 与重算值常量时间一致。任一不满足返回 false（调用方一律 403，不泄露文件是否存在）。
 */
export function verifyUploadSignature(rel: unknown, eRaw: unknown, sRaw: unknown, nowMs: number = Date.now()): boolean {
  const relStr = String(rel ?? '')
  if (!isSafeRelPath(relStr) || !isCredentialsRel(relStr)) return false
  const secret = uploadsSignSecret()
  if (!secret) return false
  const eStr = String(eRaw ?? '')
  if (!/^\d+$/.test(eStr)) return false
  const e = Number(eStr)
  if (!Number.isFinite(e) || e <= nowMs) return false
  const s = String(sRaw ?? '')
  if (!/^[0-9a-f]{64}$/.test(s)) return false
  const expected = Buffer.from(hmacSign(relStr, e, secret), 'hex')
  const provided = Buffer.from(s, 'hex')
  return expected.length === provided.length && timingSafeEqual(expected, provided)
}

/** 剥掉 URL 尾部的凭证签名查询串（仅精确形态命中才剥；其余字符串原样返回）。 */
export function stripUploadSignature(raw: string): string {
  const s = String(raw ?? '').trim()
  if (!SIGN_QUERY_RE.test(s)) return s
  return s.slice(0, s.indexOf('?'))
}

/**
 * 读投影单源：把落库的上传引用转成「可直接渲染」的对外 URL。
 * 凭证类（credentials/）重签发现签名 URL（密钥缺失时原样返回——无签读取照被 403，fail-closed 不落公开）；
 * 其余形态（photos/avatars/… 与外链、空值）原样返回，行为与收口前逐字节一致。
 */
export function displayUploadRef(raw: unknown): unknown {
  if (typeof raw !== 'string' || !raw) return raw
  const rel = stripUploadsPrefix(raw)
  if (!isCredentialsRel(rel)) return raw
  return signUploadUrl(rel) ?? raw
}

/**
 * 通过相对路径生成可访问 URL（本地磁盘 + nginx proxy_pass → http://host/uploads/xxx）。
 * 返回相对路径（调用方自行拼 nginx 前缀）。
 * 凭证子目录例外：返回带签名 URL（?e=&s=）；密钥缺失返回 null = 拒签（fail-closed）。
 */
export function uploadUrl(rel: string): string | null {
  if (!isSafeRelPath(rel)) return null
  if (isCredentialsRel(rel)) return signUploadUrl(rel)
  return `${UPLOADS_URL_PREFIX}${rel}`
}

/**
 * 归一「对外形态」的上传 URL：剥一层 `/uploads/` 前缀 ＋ 剥凭证签名查询串。
 * 消费场景：客户端（小程序 uploadPhoto）拿到的是 uploadUrl() 的**对外形态**，回传进
 * file_ids 时须先剥回相对路径，否则会被 isSafeRelPath 的「不以 / 开头」判据拒绝；
 * 凭证类对外形态带 `?e=&s=`，签名是**每次投影的临时派生量**，禁随回传写进库，故一并剥掉。
 * 只剥一层：二次嵌套（`/uploads//uploads/x`）剥后仍以 `/` 开头 → 下游照样拒绝，
 * 杜绝「加前缀洗白」路径；剥完仍走 isSafeRelPath，穿越项（`..`）不变。
 */
export function stripUploadsPrefix(raw: string): string {
  const s = stripUploadSignature(String(raw ?? '').trim())
  return s.startsWith(UPLOADS_URL_PREFIX) ? s.slice(UPLOADS_URL_PREFIX.length) : s
}

/** 仅供测试/自检：uploads disk 是否就绪。 */
export async function uploadDirReady(): Promise<boolean> {
  const backend = await detectBackend()
  return backend === Backend.DRIVE
    ? uploadDirReadyViaDrive()
    : uploadDirReadyViaFs()
}
