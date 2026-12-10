// server/app/services/thumbnails.ts — 服务端缩略图预生成（「服务端图片缩略图方案」）
//
// 职责：把上传 / 转存的图片源数据渲染成两档缩略图，经注入的 write 落盘到
//   `thumbs/<档>/<子目录>/<名>.webp`（写盘路径 = @app/common 的 thumbRelPath，与端上派生规则同源）。
//   目录名不带点：flydrive KeyNormalizer 会剥 key 首尾的点（`.thumbs`→`thumbs`），带点必 404（见 index.js 注）。
// 消费：端上按 `thumbUrl` 规则派生地址渲染；原图永久保留（全屏预览、AI 核验依赖）。
// 兜底：best-effort——任一档失败只告警，绝不回滚上传、绝不抛错（图片可用性优先）。
// 档位几何不进 canon：唯一消费方 = 本文件（端上只用档位名），无副本即无 SSOT 面；改档位须清 .thumbs 重建。
import sharp from 'sharp'
import logger from '@adonisjs/core/services/logger'
import { thumbRelPath, type ThumbTier } from '@app/common'

/** 档位 → 长边像素（单源）。sm 长边 480 覆盖 ≤200rpx 小图位；md 长边 1080 覆盖全宽 hero / KB。 */
export const THUMB_TIERS: Record<ThumbTier, number> = { sm: 480, md: 1080 }

/** 写盘接口（由调用方注入）：upload.ts 走 Drive/fs 双后端；回填命令走 fs 直写。 */
export type ThumbWriter = (rel: string, data: Buffer) => Promise<void>

// ECS 小机型（2 核）防多张并发上传互抢 CPU：单张略慢、并发更稳
sharp.concurrency(1)

/** 单档渲染：EXIF 旋转 → 只缩不放 → 透明底铺白 → WebP q80/effort 6。GIF 动图取首帧（sharp 默认非动画解码）。 */
export function renderTier(source: Buffer | string, longEdge: number): Promise<Buffer> {
  return sharp(source)
    .rotate()
    .resize({ width: longEdge, height: longEdge, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .webp({ quality: 80, effort: 6 })
    .toBuffer()
}

/**
 * 生成两档缩略图（best-effort，不抛错）。
 * @param source 图片源数据：multipart 的 tmpPath 或 Buffer（零额外 IO，不读回落盘原图）
 * @param rel 原图相对路径（如 photos/x.jpg）；写盘路径 = thumbRelPath(rel, tier)
 */
export async function generateThumbs(source: Buffer | string, rel: string, write: ThumbWriter): Promise<void> {
  for (const tier of Object.keys(THUMB_TIERS) as ThumbTier[]) {
    try {
      const buf = await renderTier(source, THUMB_TIERS[tier])
      await write(thumbRelPath(rel, tier), buf)
    } catch (e) {
      // 坏图 / 解不开的格式变体（如部分 HEIC、BMP）：跳过；端上 error 回退原图，回填命令可补扫统计
      logger.warn({ err: e, rel, tier }, '[thumbnails] 缩略图生成失败，跳过（不影响原图）')
    }
  }
}
