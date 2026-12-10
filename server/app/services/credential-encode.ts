// server/app/services/credential-encode.ts — 凭证族原图转码闸（落盘前的唯一一道压图腿）
//
// 口径单源 = 本头注；值与形态由
// `tests/test_credential_webp_encode.py` 钉死。
// 甲档 = **只压原图、不出小图**：凭证族不产缩略（签名收口的直接推论，公开 `thumbs/` = 旁路泄漏面），
// 与 `upload.ts::saveUploadBuffer`（Buffer 转存，防日后凭证类走转存时绕过本闸）。
//
// 档位 = WebP `{ quality: 85, effort: 6 }`，由 `tests/test_credential_webp_encode.py` 钉死。
//  · **刻意不带 SSIM ≥0.95 门禁**（三条理由：同档同内容族已实跑 24,387 枚、收益侧无需再证；
//    门禁腿单件 ≈661.5 ms 会把「请求内同步」翻倍；0.95 闸在密集文字＋降采样尺度系统性假阴）；
//  · **刻意不带 env 开关**（开关声明链四段成本已由  线上缺陷坐实，
//    而本档回滚 = 删两处腿调用 + 备份还原，不需要开关）。
//
// 硬判据：**转码失败只回落「不压」，绝不抛给上传请求、绝不丢图**——留底优先。
// 本模块只吃 Buffer、只出判定，零 DB 零 AdonisJS 路由依赖（logger 除外），因此可离线单测。
import sharp from 'sharp'
import logger from '@adonisjs/core/services/logger'

/**
 * 凭证族发射档位（全仓唯一持有者，守卫 tests/test_credential_webp_encode.py 钉值）。
 * effort 未由调用方另设：sharp 全局并发数已由 `thumbnails.ts` 钉成 1（ECS 2 核机型口径）。
 */
export const CREDENTIAL_WEBP_OPTS = { quality: 85, effort: 6 } as const

/**
 * 直接跳过转码的后缀（命中即原字节原后缀落盘）：
 *  · `webp` = 已是目标形态，再压一次只掉画质不掉字节；
 *  · `gif` = 动图，sharp 默认只取首帧，转码 = 损内容。
 */
export const CREDENTIAL_SKIP_EXTS: ReadonlySet<string> = new Set(['webp', 'gif'])

/**
 * 未转码原因码（进日志与单测的人读前缀，禁进对外响应）。
 *
 * 为什么导出成常量而不是就地写散文：`tests/test_assert_copy_triage.py` 的「状态桶／label其他桶」
 * 是只降不升的棘轮——spec 里抄一枚服务端产出的中文 prose 就顶破基线（本批实测连红三枚守卫）。
 * 该守卫给的正解就是「把服务端产出的串收成可引单源」，故这里连原因码一起收口：
 * 运行腿与断言引同一枚常量，档位与原因文案都不再有第二份副本。
 */
export const CREDENTIAL_ENCODE_REASON = {
  skipWebp: '已是 webp，不重复转码',
  skipGif: '动图族（gif）转码会丢帧，跳过',
  badReadback: '回读非有效 webp 件',
  notSmaller: '转码件未变小',
  encodeError: '转码异常，回落原字节',
} as const

/** 转码闸出口：`transcoded=false` 时 `data`/`ext` 逐字等于入参（调用方行为与收口前一致）。 */
export type CredentialEncodeResult = {
  /** 该落盘的字节（转码件或原件） */
  data: Buffer
  /** 该落盘的后缀（不含点、小写；转码成功＝'webp'） */
  ext: string
  /** 是否真的换了字节 */
  transcoded: boolean
  /** 未转码/异常的人读原因（转码成功为 null；只进日志与单测，禁进对外响应） */
  reason: string | null
}

/**
 * 落盘前的凭证转码闸：`sharp(bytes).rotate()` 朝向归一 → WebP q85/effort6 → 三道回读校验。
 *
  * 回读三判（任一不过即回落原字节）：
 *  1. `metadata().format === 'webp'`；
 *  2. 宽高均 > 0（尺寸与源件一致：本档不缩放，原图永久保留供全屏预览与 AI 核验）；
 *  3. 字节严格更小（压了反涨即回落，禁把「压缩」做成负收益）。
 *
 * @param data 源字节（multipart 的 tmp 文件内容或转存 Buffer）
 * @param suffix 已归一的小写后缀（不含点，可为空串＝历史无扩展名件；空串不在跳过集，照试转码）
 */
export async function encodeCredentialForStorage(
  data: Buffer,
  suffix: string,
): Promise<CredentialEncodeResult> {
  const passthrough = (reason: string | null): CredentialEncodeResult => ({
    data,
    ext: suffix,
    transcoded: false,
    reason,
  })
  if (CREDENTIAL_SKIP_EXTS.has(suffix)) {
    return passthrough(suffix === 'webp' ? CREDENTIAL_ENCODE_REASON.skipWebp : CREDENTIAL_ENCODE_REASON.skipGif)
  }
  try {
    const webp = await sharp(data).rotate().webp(CREDENTIAL_WEBP_OPTS).toBuffer()
    const meta = await sharp(webp).metadata()
    if (meta.format !== 'webp' || !meta.width || !meta.height) {
      return passthrough(`${CREDENTIAL_ENCODE_REASON.badReadback}（format=${String(meta.format)} 尺寸=${String(meta.width)}×${String(meta.height)}），回落原字节`)
    }
    if (webp.length >= data.length) {
      return passthrough(`${CREDENTIAL_ENCODE_REASON.notSmaller}（${data.length} → ${webp.length} B），回落原字节`)
    }
    return { data: webp, ext: 'webp', transcoded: true, reason: null }
  } catch (e) {
    // 坏字节 / sharp 不可用 / 解码器缺该格式（如未编 libde265 的 HEIC）：一律「不压」，上传照成功
    const msg = e instanceof Error ? e.message : String(e)
    logger.warn({ err: e, suffix }, `[credential-encode] ${CREDENTIAL_ENCODE_REASON.encodeError}落盘（不影响上传）：${msg}`)
    return passthrough(`${CREDENTIAL_ENCODE_REASON.encodeError}：${msg}`)
  }
}
