// tests/upload_tmp_cleanup.spec.ts — multipart 临时件收口验收（ECS 体检 §7 Q-新1）
//
// 缺陷本体（取证自装的这份包源码，不是文档口径）：`@adonisjs/bodyparser` 11.0.4 全包只有两处 unlink
// ＝落盘失败回滚（`build/bodyparser_middleware-*.js` 的 streamFile catch）与 EXDEV 跨盘复制后删源
// （`build/file-*.js` 的 moveFile）。包内没有「请求结束清扫临时件」的腿，也没有可配置的清理项。
// 而本仓三条消费腿（Drive `putStream` 读流／fs `readFileSync` 复制／凭证转码读 buffer）一律只读
// `tmpPath`、从不 `move()` ⇒ 每枚上传在 `/tmp` 留一枚永久副本。现查  11:3x＝295 枚／590 MB、
// 最老一枚已三日（≈197 MB/日），手工清过一轮后本 spec 锁住出口。
//
// 修法＝`saveUpload` 出口 `try { … } finally { discardMultipartTmp(file) }`（best-effort，删失败只 warn）。
//
// 覆盖面（离线：零 DB、零 HTTP，落盘走 upload.ts 的 fs fallback）：
//   C1 成功腿：照片落盘字节逐字一致，且 tmpPath 同批消失。
//   C2 抛错腿：bodyparser 置 `hasErrors` ⇒ 照常抛「附件落盘失败」，tmpPath 仍被删（finally 覆盖抛错腿）。
//   C3 缺席腿：tmpPath 被第三方删过 ⇒ 落盘腿照常抛 ENOENT（三条消费腿一律读它），收口腿不得吞掉或替换那个错。
//   C4 时序闸：真图两档缩略在场 ⇒ 证明删除发生在 `generateThumbs` 之后（删早了缩略打成坏图）。
//   C5 凭证转码腿（出口在 `return key` 那条支）：同样收口。
//   C6 连发 5 枚：`/tmp` 里按本 run 唯一前缀计数＝零残留（直判泄漏本身）。
//
// 落盘位置＝uploadDir()（server 下 ./shared/uploads，gitignored）；临时件写 os.tmpdir()。两处跑完自清。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import type { MultipartFile } from '@adonisjs/bodyparser'
import sharp from 'sharp'
import { thumbRelPath } from '@app/common'
import { saveUpload, uploadDir } from '../app/services/upload.js'
import { COPY } from './fixtures/error-copy.js'

/** 本 run 唯一前缀：tmpdir 计数判据只认这一枚，禁误伤同机其它会话的临时件。 */
const RUN_MARK = `app_tmpcleanup_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`

/** 本 spec 专用落盘子目录（非业务族，跑完按目录清派生物）。 */
const SPEC_SUB = 'tmpcleanup'

/** 写出的临时件绝对路径（teardown 兜底删；正常路径下应由被测代码自己删掉）。 */
const tmpPaths: string[] = []
/** 写出的落盘件相对路径（含缩略档）。 */
const landed: string[] = []
let seq = 0

/** 真 JPEG（sharp 合成，禁依赖外部素材）。 */
function makeJpeg(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 205, g: 195, b: 175 } } })
    .jpeg({ quality: 92 })
    .toBuffer()
}

/**
 * 造一枚 multipart 件：真实落盘到 `tmpdir()`（判据必须作用在实文件上，不能只比字段值）。
 * `extra` 用于覆盖 `hasErrors`／`errors`，复现「bodyparser 已置错但字节已落盘」那条腿。
 */
function fakeMultipartFile(
  bytes: Buffer,
  extname: string,
  extra: Partial<Pick<MultipartFile, 'hasErrors' | 'errors'>> = {},
): MultipartFile {
  const tmpPath = join(tmpdir(), `${RUN_MARK}_${++seq}.${extname || 'bin'}`)
  mkdirSync(dirname(tmpPath), { recursive: true })
  writeFileSync(tmpPath, bytes)
  tmpPaths.push(tmpPath)
  return { tmpPath, extname, hasErrors: false, errors: [], ...extra } as unknown as MultipartFile
}

/** 登记落盘件；`withThumbs` 时连带登记两档缩略，teardown 一并删。 */
function trackMain(rel: string, withThumbs: boolean): string {
  landed.push(rel)
  if (withThumbs) {
    for (const tier of ['sm', 'md'] as const) landed.push(thumbRelPath(rel, tier))
  }
  return rel
}

function assertTmpGone(file: MultipartFile, label: string): void {
  assert.ok(!existsSync(String(file.tmpPath)), `${label}：临时件应已被收口删除，实际仍在 ${String(file.tmpPath)}`)
}

/** 本 run 在 tmpdir 里留下的临时件计数（C6 的直判口径）。 */
function leakedTmpCount(): number {
  return readdirSync(tmpdir()).filter((n) => n.startsWith(`${RUN_MARK}_`)).length
}

/** 删一个路径：失败后**复查存在性**——目标确已不在即视为清干净。
 *  为什么需要：Windows 回收站 shim（沙箱注入的 safe-delete）在「整体已移走」的情况下仍可能
 *  报「Some operations were aborted」（实测：全量跑时 teardown 抛这错，而目录其实已被清空）。
 *  只吞这层噪声（目标仍在 ⇒ 原错照抛），不吞真失败，也不改任何断言口径。 */
function rmQuiet(path: string, recursive = false): void {
  try {
    rmSync(path, { recursive, force: true })
  } catch (e) {
    if (existsSync(path)) throw e
  }
}

function cleanup(): void {
  for (const rel of landed.splice(0)) rmQuiet(join(uploadDir(), rel))
  for (const abs of tmpPaths.splice(0)) rmQuiet(abs)
  // 专用目录整枚抹平：抛错腿拿不到 rel，只能按目录清；空目录也一并清掉，禁在 dev uploads 里留桩
  rmQuiet(join(uploadDir(), SPEC_SUB), true)
  for (const tier of ['sm', 'md'] as const) {
    rmQuiet(join(uploadDir(), dirname(thumbRelPath(`${SPEC_SUB}/x.jpg`, tier))), true)
  }
}

test.group('multipart 临时件收口（ECS 体检 §7 Q-新1）', (group) => {
  group.each.teardown(() => cleanup())

  test('C1 成功腿：照片落盘且临时件同批消失', async () => {
    const src = Buffer.from('multipart-success-leg-bytes')
    const file = fakeMultipartFile(src, 'jpg')
    assert.ok(existsSync(String(file.tmpPath)), '夹具前提＝tmpPath 是磁盘上的实文件')

    const rel = trackMain(await saveUpload(file, SPEC_SUB), false)
    assert.ok(rel.startsWith(`${SPEC_SUB}/`), `相对路径应以专用子目录开头，实际 ${rel}`)
    assert.ok(readFileSync(join(uploadDir(), rel)).equals(src), '落盘字节应与源件逐字一致')
    assertTmpGone(file, 'C1')
  })

  test('C2 抛错腿：bodyparser 置 hasErrors ⇒ 照常抛错，临时件仍被收口', async () => {
    const file = fakeMultipartFile(Buffer.from('oversized'), 'jpg', {
      hasErrors: true,
      errors: [{ fieldName: 'file', type: 'size', message: 'file size limit exceeded' }] as unknown as MultipartFile['errors'],
    })
    await assert.rejects(() => saveUpload(file, SPEC_SUB), COPY.attachment_save_failed_prefix, '置错件应被出口自检拦成异常')
    assertTmpGone(file, 'C2')
  })

  test('C3 缺席腿：tmpPath 已被第三方删掉 ⇒ 落盘腿照常抛 ENOENT，收口腿不得吞掉或替换那个错', async () => {
    const file = fakeMultipartFile(Buffer.from('already-moved-bytes'), 'png')
    rmSync(String(file.tmpPath))
    assert.ok(!existsSync(String(file.tmpPath)), '夹具前提＝tmpPath 已不在场')

    // 本模块三条消费腿一律读 tmpPath（Drive 读流／fs 读字节／转码读 buffer），源件不在 ⇒ 上传必失败。
    // 后端形态差异如实写进判据：Drive 腿由 flydrive 包成 E_CANNOT_WRITE_FILE，fs 腿透出裸 ENOENT。
    // 判据＝抛的是「落盘失败」这一件事本身，且 finally 的收口删（同一路径第二次删）不把它改成别的错、不额外抛。
    await assert.rejects(() => saveUpload(file, SPEC_SUB), /Cannot write file|ENOENT/u)
    assertTmpGone(file, 'C3')
  })

  test('C4 时序：两档缩略读得到源字节 ⇒ 删除发生在 generateThumbs 之后', async () => {
    const src = await makeJpeg(800, 600)
    const file = fakeMultipartFile(src, 'jpg')

    const rel = trackMain(await saveUpload(file, SPEC_SUB), true)
    for (const tier of ['sm', 'md'] as const) {
      const abs = join(uploadDir(), thumbRelPath(rel, tier))
      assert.ok(existsSync(abs), `${tier} 档缩略应在场（删早了＝tmpPath 读不到，缩略静默变坏图）`)
      assert.equal((await sharp(readFileSync(abs)).metadata()).format, 'webp', `${tier} 档应是解得开的 WebP`)
    }
    assertTmpGone(file, 'C4')
  })

  test('C5 凭证转码腿（走 return key 那条支）：同样收口', async () => {
    const src = await makeJpeg(600, 400)
    const file = fakeMultipartFile(src, 'jpg')

    const rel = trackMain(await saveUpload(file, 'credentials'), false)
    assert.ok(rel.startsWith('credentials/') && rel.endsWith('.webp'), `凭证族转码腿应换后缀，实际 ${rel}`)
    assertTmpGone(file, 'C5')
  })

  test('C6 连发 5 枚：tmpdir 里按本 run 前缀计数＝零残留', async () => {
    const files: MultipartFile[] = []
    for (let i = 0; i < 5; i++) {
      const file = fakeMultipartFile(Buffer.from(`batch-${i}`), 'png')
      files.push(file)
      trackMain(await saveUpload(file, SPEC_SUB), false)
    }
    assert.equal(leakedTmpCount(), 0, `五枚上传不得在 tmpdir 留副本，实际残留 ${leakedTmpCount()} 枚`)
    for (const [i, file] of files.entries()) assertTmpGone(file, `C6-${i + 1}`)
  })
})
