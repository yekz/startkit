// UploadController.ts — 小程序 multipart 文件上传（头像/照片 → Drive uploads disk）
//
// 迁移背景：小程序头像原走 wx.cloud.uploadFile，
// 仅微信 <image> 组件原生支持该协议，admin-web（Vue <img>）/外部无法渲染。
// 彻底迁到自建后端：multipart → saveUpload() 落 Drive uploads disk → 返回
// 相对路径 /uploads/avatars/xxx.jpg，三端拼各自 base URL 成完整 https。
//
// 鉴权：公开路由（登录页填资料时用户尚无 token），通过 subDir 白名单 + 大小限制防滥用。
import type { HttpContext } from '@adonisjs/core/http'
import { saveUpload, uploadUrl, isCredentialsRel, ALLOWED_UPLOAD_EXTS } from '../services/upload.js'
import { err } from '../services/util.js'
import { actionBody } from '../api/action-body.js'

/** 允许的子目录白名单（防滥用）。 */
const ALLOWED_SUBDIRS = new Set([
  'avatars',        // 头像（登录页）
  'photos',         // 任务现场照片 / 表单图片
  'attachments',    // 报销凭证 / 审批附件（历史通道，存量不动；新凭证走 credentials）
  'receipts',       // 报销发票（历史通道，存量不动；新凭证走 credentials）
  'credentials',    // 凭证类（报销单据等；对外 URL 必带签名，读取走校验路由，2026-09-30 收口批）
])

/**
 * 允许的文件扩展名白名单：单源消费 `services/upload.ts` 的 ALLOWED_UPLOAD_EXTS
 * （DEBT-E15 立起来的 image 族名单；口径与 svg 排除理由见该处注释）。
 * 本 controller 只负责把它映射成 HTTP 400 文案，禁再持名单副本。
 */
const ALLOWED_EXTS = ALLOWED_UPLOAD_EXTS

export async function upload({ request, response }: HttpContext) {
  const { systemUploadMaxBytes } = await import('../services/ConfigService.js')
  const MAX_SIZE = await systemUploadMaxBytes()

  const subDir = String((actionBody(request).subDir as string) || 'avatars').trim()
  if (!ALLOWED_SUBDIRS.has(subDir)) {
    throw err.badRequest('非法上传目录')
  }

  const file = request.file('file', { size: MAX_SIZE })
  if (!file) {
    throw err.badRequest('缺少上传文件')
  }
  // 扩展名白名单（fail-closed）：名单本体在 `services/upload.ts`（单源），本处只做 multipart 侧判定与文案。
  //
  // 不用 bodyparser 的 `extnames`：它在**流式**模式下会
  // 先跑 `#validateWhenGettingStreamed`，而该分支在 `extname` 尚未填充时 **`if (!extname) return`
  // 直接放行**（fail-open），把 `validated` 留空后再由 `#validateAfterConsumed` 以
  // `extname || ""` 报错 —— 实测同一份白名单下 `.jpg` 被判「Invalid file extension undefined」
  // 而 `.JPG` 反而通过，行为不可预期（大小写都能改变结果）。故自持判定：
  // 只用 `clientName`（原始文件名）派生后缀，行为确定、可测试、可解释。
  const rawName = String((file as { clientName?: string }).clientName || '')
  const ext = rawName.includes('.') ? rawName.slice(rawName.lastIndexOf('.') + 1).toLowerCase() : ''
  if (!ext || !ALLOWED_EXTS.has(ext)) {
    throw err.badRequest(`不支持的文件类型: .${ext || '(无扩展名)'}（仅允许 ${[...ALLOWED_EXTS].join('/')}）`)
  }
  // 体积校验独立于类型校验（size 由 bodyparser 的 sizeLimit 之外再兜一层）
  if (!file.isValid && !file.errors.some((e: { type?: string }) => e?.type === 'size')) {
    const first = file.errors[0]
    throw err.badRequest(`文件不合法: ${first?.message ?? first?.type ?? 'unknown'}`)
  }

  const rel = await saveUpload(file, subDir)
  const signed = uploadUrl(rel)
  // 凭证类 fail-closed：缺 UPLOADS_SIGN_SECRET 时 uploadUrl 返回 null（拒签），
  // 禁回落成公开 URL——那等于把「签名收口」静默打穿。其余子目录维持原兜底。
  if (!signed && isCredentialsRel(rel)) {
    throw new Error('UPLOADS_SIGN_SECRET 未配置：凭证上传拒签发公开 URL')
  }
  const url = signed || `/uploads/${rel}`

  return response.status(200).json({
    code: 0,
    msg: 'ok',
    data: { url, rel, subDir },
  })
}
