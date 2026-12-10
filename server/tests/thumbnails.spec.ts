// tests/thumbnails.spec.ts — 服务端缩略图预生成验收（「服务端图片缩略图方案」§6）
//
// 覆盖面（4 组）：
//   1. 上传钩子：saveUploadBuffer 真图 → 两档缩略图落盘、长边/格式/路径符合契约，原图保留
//   2. 坏图不阻断：非图内容照常上传成功、无缩略图、不抛错（best-effort 语义）
//   3. 几何契约：小图不放大小（withoutEnlargement）/ 透明 PNG 铺白底（flatten）
//   4. writeUploadBufferAt 安全闸：穿越/绝对/盘符路径拒绝，合法路径写入可读回
//
// 落盘位置：uploadDir()（server cwd 下 ./shared/uploads，dev 目录，gitignored）——与
// upload_service.spec.ts 同口径；Japa 进程 bootless，upload.ts 走 fs fallback 后端。
import { test } from '@japa/runner'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { thumbRelPath } from '@app/common'
import { saveUploadBuffer, writeUploadBufferAt, uploadDir } from '../app/services/upload.js'
import { THUMB_TIERS, renderTier } from '../app/services/thumbnails.js'
import { COPY } from './fixtures/error-copy.js'

/** 生成指定尺寸的实色 JPEG（sharp 合成，无需外部素材）。 */
function makeJpeg(width: number, height: number): Promise<Buffer> {
  return sharp({ create: { width, height, channels: 3, background: { r: 180, g: 60, b: 60 } } })
    .jpeg()
    .toBuffer()
}

test.group('缩略图预生成', () => {
  test('上传真图：两档缩略图落盘，长边 480/1080、WebP、原图保留', async () => {
    const rel = await saveUploadBuffer(await makeJpeg(3000, 2000), 'photos', '.jpg')
    assert.ok(existsSync(join(uploadDir(), rel)), '原图应保留')
    for (const [tier, longEdge, expectH] of [['sm', THUMB_TIERS.sm, 320], ['md', THUMB_TIERS.md, 720]] as const) {
      const abs = join(uploadDir(), thumbRelPath(rel, tier))
      assert.ok(existsSync(abs), `${tier} 档缩略图应落盘：${abs}`)
      const meta = await sharp(abs).metadata()
      assert.equal(meta.format, 'webp')
      assert.equal(meta.width, longEdge)
      assert.equal(meta.height, expectH)
    }
  })

  test('坏图不阻断上传：非图内容无缩略图、不抛错', async () => {
    const rel = await saveUploadBuffer(Buffer.from('not an image'), 'photos', '.png')
    assert.ok(existsSync(join(uploadDir(), rel)), '原文件应照常落盘')
    assert.ok(!existsSync(join(uploadDir(), thumbRelPath(rel, 'sm'))), 'sm 不应存在')
    assert.ok(!existsSync(join(uploadDir(), thumbRelPath(rel, 'md'))), 'md 不应存在')
  })

  test('几何契约：小图不放大小；透明 PNG 铺白底输出 WebP', async () => {
    const small = await renderTier(await makeJpeg(100, 80), THUMB_TIERS.sm)
    const smallMeta = await sharp(small).metadata()
    assert.equal(smallMeta.width, 100, 'withoutEnlargement：小图不被放大')
    assert.equal(smallMeta.height, 80)

    const transparent = await sharp({
      create: { width: 20, height: 16, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } },
    })
      .png()
      .toBuffer()
    const flat = await renderTier(transparent, THUMB_TIERS.sm)
    const flatMeta = await sharp(flat).metadata()
    assert.equal(flatMeta.format, 'webp')
    assert.equal(flatMeta.hasAlpha, false, 'flatten 后无 alpha 通道')
    const [r, g, b] = await sharp(flat).raw().toBuffer()
    assert.deepEqual([r, g, b], [255, 255, 255], '透明区域应铺 #ffffff 白底')
  })

  test('writeUploadBufferAt 拒绝穿越/绝对/盘符路径', async () => {
    await assert.rejects(() => writeUploadBufferAt('../evil.jpg', Buffer.from('x')), COPY.upload_illegal_path)
    await assert.rejects(() => writeUploadBufferAt('/tmp/evil.jpg', Buffer.from('x')), COPY.upload_illegal_path)
    await assert.rejects(() => writeUploadBufferAt('C:/evil.jpg', Buffer.from('x')), COPY.upload_illegal_path)
  })

  test('writeUploadBufferAt 合法路径写入可读回', async () => {
    const rel = `photos/probe_${Date.now()}.jpg`
    await writeUploadBufferAt(rel, Buffer.from('probe-bytes'))
    const abs = join(uploadDir(), rel)
    assert.ok(existsSync(abs))
    assert.equal(readFileSync(abs, 'utf-8'), 'probe-bytes')
  })
})
