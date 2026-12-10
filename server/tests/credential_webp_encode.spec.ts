// tests/credential_webp_encode.spec.ts — 凭证族原图转码闸验收（方案  甲档 §6 判据 1）
//
// 覆盖面（三组，全部离线：零 DB、零 HTTP，落盘走 upload.ts 的 fs fallback）：
//   E1 闸本体（encodeCredentialForStorage）：真图转码／尺寸不变／已是 webp 与 gif 跳过／
//      坏字节回落／转码件未变小回落（禁把「压缩」做成负收益）。
//   E2 落盘入口 saveUploadBuffer：凭证族换 webp 字节与后缀、且仍不产缩略；
//      photos 族逐字不变（零回归面，含后缀形态）。
//   E3 落盘入口 saveUpload（multipart）：凭证族真件转码落 `.webp`；坏字节仍上传成功、
//      后缀与字节原样（绝不因转码腿丢图或 5xx）。
//
// 档位与政策 A 逐字同源的判据在 python 守卫 tests/test_credential_webp_encode.py（文本对账），
// 本 spec 只管行为。落盘位置＝uploadDir()（server 下 ./shared/uploads，gitignored），跑完自清。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { MultipartFile } from '@adonisjs/bodyparser'
import sharp from 'sharp'
import { thumbRelPath } from '@app/common'
import { saveUpload, saveUploadBuffer, uploadDir, uploadUrl, isCredentialsRel } from '../app/services/upload.js'
import {
  CREDENTIAL_ENCODE_REASON,
  CREDENTIAL_SKIP_EXTS,
  CREDENTIAL_WEBP_OPTS,
  encodeCredentialForStorage,
} from '../app/services/credential-encode.js'

/** 生成指定尺寸的实色 JPEG（sharp 合成，禁依赖外部素材）。 */
function makeJpeg(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 210, g: 200, b: 180 } } })
    .jpeg({ quality: 95 })
    .toBuffer()
}

/** 造一枚 multipart 件（写 tmp 文件 + 只填本模块实际读取的四个字段）。 */
function fakeMultipartFile(bytes: Buffer, extname: string): MultipartFile {
  const tmpPath = join(tmpdir(), `app_cred_${Date.now()}_${Math.random().toString(36).slice(2)}.${extname || 'bin'}`)
  mkdirSync(dirname(tmpPath), { recursive: true })
  writeFileSync(tmpPath, bytes)
  tmpFiles.push(tmpPath)
  return { tmpPath, extname, hasErrors: false, errors: [] } as unknown as MultipartFile
}

/** 本 spec 写出的落盘件与 multipart 临时件（跑完删，禁在 dev 凭证目录与 tmpdir 里堆样本）。 */
const written: string[] = []
const tmpFiles: string[] = []
function track(rel: string): string {
  written.push(rel)
  return rel
}
function cleanup(): void {
  for (const rel of written.splice(0)) rmSync(join(uploadDir(), rel), { force: true })
  for (const abs of tmpFiles.splice(0)) rmSync(abs, { force: true })
}

test.group('凭证原图 WebP 转码闸', (group) => {
  group.each.teardown(() => cleanup())

  // ── E1 闸本体 ────────────────────────────────────────────────────
  test('E1-1 真图：转码成功，字节严格更小，尺寸与源件一致（本档不缩放）', async () => {
    const src = await makeJpeg(1200, 900)
    const enc = await encodeCredentialForStorage(src, 'jpg')
    assert.equal(enc.transcoded, true, `应转码，实际原因=${String(enc.reason)}`)
    assert.equal(enc.ext, 'webp')
    assert.equal(enc.reason, null)
    assert.ok(enc.data.length < src.length, `转码件应更小：${src.length} → ${enc.data.length}`)
    const srcMeta = await sharp(src).metadata()
    const outMeta = await sharp(enc.data).metadata()
    assert.equal(outMeta.format, 'webp')
    assert.equal(outMeta.width, srcMeta.width)
    assert.equal(outMeta.height, srcMeta.height)
  })

  test('E1-2 已是 webp / gif：跳过转码，出参逐字等于入参', async () => {
    for (const suffix of ['webp', 'gif']) {
      assert.ok(CREDENTIAL_SKIP_EXTS.has(suffix), `跳过集缺 ${suffix}`)
      const bytes = Buffer.from(`raw-${suffix}-bytes`)
      const enc = await encodeCredentialForStorage(bytes, suffix)
      assert.equal(enc.transcoded, false)
      assert.equal(enc.ext, suffix)
      assert.equal(enc.data, bytes, '跳过腿必须原样返回同一 Buffer 实例')
      assert.ok(enc.reason && enc.reason.length > 0)
    }
  })

  test('E1-3 坏字节：回落原字节并带原因，绝不抛错（上传不因转码腿失败而 5xx）', async () => {
    const bytes = Buffer.from('not an image at all')
    const enc = await encodeCredentialForStorage(bytes, 'jpg')
    assert.equal(enc.transcoded, false)
    assert.equal(enc.data, bytes)
    assert.equal(enc.ext, 'jpg')
    assert.ok(
      enc.reason !== null && enc.reason.startsWith(CREDENTIAL_ENCODE_REASON.encodeError),
      '原因应点名异常腿（单源常量，spec 禁抄中文面值）',
    )
  })

  test('E1-4 转码件未变小：回落原字节（禁负收益的「压缩」）', async () => {
    // 真实形态＝厂商字节已是 webp、却以 .jpg 名义进来：重编码 q85e6 字节数持平 ⇒ 判据 `>=` 命中回落
    const already = await sharp({ create: { width: 40, height: 40, channels: 3, background: { r: 9, g: 8, b: 7 } } })
      .webp({ quality: 9, effort: 6 })
      .toBuffer()
    const enc = await encodeCredentialForStorage(already, 'jpg')
    assert.equal(enc.transcoded, false, '字节未严格变小 ⇒ 不得判成功')
    assert.equal(enc.data, already)
    assert.equal(enc.ext, 'jpg')
    assert.ok(
      enc.reason !== null && enc.reason.startsWith(CREDENTIAL_ENCODE_REASON.notSmaller),
      '原因应点名「未变小」回落腿（单源常量，spec 禁抄中文面值）',
    )
  })

  test('E1-5 档位常量＝q85/effort6（政策 A 同源，判据本体在此、文本对账在 python 守卫）', () => {
    assert.deepEqual({ ...CREDENTIAL_WEBP_OPTS }, { quality: 85, effort: 6 })
  })

  // ── E2 Buffer 落盘入口 ───────────────────────────────────────────
  test('E2-1 credentials：落盘件是 WebP、后缀 .webp、且仍不产缩略', async () => {
    const src = await makeJpeg(1600, 1200)
    const rel = track(await saveUploadBuffer(src, 'credentials', '.jpg'))
    assert.ok(isCredentialsRel(rel))
    assert.ok(rel.endsWith('.webp'), `凭证转码件应换后缀，实际=${rel}`)
    const onDisk = readFileSync(join(uploadDir(), rel))
    assert.ok(onDisk.length < src.length, `落盘字节应严格小于源字节：${src.length} → ${onDisk.length}`)
    assert.equal((await sharp(onDisk).metadata()).format, 'webp')
    for (const tier of ['sm', 'md'] as const) {
      assert.ok(
        !existsSync(join(uploadDir(), thumbRelPath(rel, tier))),
        `凭证族禁产 ${tier} 缩略（公开 thumbs/ = 签名收口旁路）`,
      )
    }
  })

  test('E2-2 photos：不转码，字节与后缀逐字不动（零回归面）', async () => {
    const src = await makeJpeg(1000, 800)
    const rel = track(await saveUploadBuffer(src, 'photos', 'my-receipt.JPG'))
    assert.ok(rel.endsWith('.jpg'), `后缀形态应与收口前一致，实际=${rel}`)
    assert.ok(readFileSync(join(uploadDir(), rel)).equals(src), '非凭证族落盘字节必须逐字等于入参')
    assert.ok(existsSync(join(uploadDir(), thumbRelPath(rel, 'sm'))), 'photos 族缩略腿照旧在场')
  })

  test('E2-3 凭证坏字节：照常落盘、原后缀、上传不失败', async () => {
    const junk = Buffer.from('junk-bytes')
    const rel = track(await saveUploadBuffer(junk, 'credentials', '.png'))
    assert.ok(rel.endsWith('.png'))
    assert.ok(readFileSync(join(uploadDir(), rel)).equals(junk), '坏字节应逐字原样落盘')
  })

  test('E3-1 multipart credentials：真件转码落 .webp 且字节更小', async () => {
    const src = await makeJpeg(1400, 1000)
    const rel = track(await saveUpload(fakeMultipartFile(src, 'jpg'), 'credentials'))
    assert.ok(rel.startsWith('credentials/') && rel.endsWith('.webp'), `实际=${rel}`)
    const onDisk = readFileSync(join(uploadDir(), rel))
    assert.ok(onDisk.length < src.length)
    assert.equal((await sharp(onDisk).metadata()).format, 'webp')
  })

  test('E3-2 multipart credentials：坏字节仍按原后缀原字节落盘（转码腿绝不丢图）', async () => {
    const junk = Buffer.from('definitely-not-an-image')
    const rel = track(await saveUpload(fakeMultipartFile(junk, 'jpg'), 'credentials'))
    assert.ok(rel.startsWith('credentials/') && rel.endsWith('.jpg'), `回落腿应保持原后缀，实际=${rel}`)
    assert.ok(readFileSync(join(uploadDir(), rel)).equals(junk), '回落腿应逐字原样落盘')
  })

  test('E3-3 multipart photos：不受转码腿影响（原后缀原字节）', async () => {
    const src = await makeJpeg(800, 600)
    const rel = track(await saveUpload(fakeMultipartFile(src, 'jpg'), 'photos'))
    assert.ok(rel.endsWith('.jpg'))
    assert.ok(readFileSync(join(uploadDir(), rel)).equals(src), 'photos 族落盘字节应逐字等于入参')
  })

  // ── 正交性：转码在落盘层，签名在 URL 派生层 ──────────────────────
  test('E4 转码后的 .webp 相对路径照旧可签名（两层正交）', () => {
    const prev = process.env.UPLOADS_SIGN_SECRET
    process.env.UPLOADS_SIGN_SECRET = 'spec-secret-for-credential-webp'
    try {
      const url = uploadUrl('credentials/1728000000000_aabbcc.webp')
      assert.ok(url && /^\?/.test(url.slice(url.indexOf('?'))), `应带签名串，实际=${String(url)}`)
      assert.match(url ?? '', /[?&]e=\d+&s=[0-9a-f]{64}$/u)
    } finally {
      if (prev === undefined) delete process.env.UPLOADS_SIGN_SECRET
      else process.env.UPLOADS_SIGN_SECRET = prev
    }
  })
})
