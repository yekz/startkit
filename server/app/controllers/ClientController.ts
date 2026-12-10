// ClientController.ts — 前端 JS 错误上报
// 设计：公开 action（登录前错误也可上报）；字段截断 + 批量上限
import logger from '@adonisjs/core/services/logger'
import type { HttpContext } from '@adonisjs/core/http'
import { ErrorLog } from '../services/lib/model-access.js'
import { actionBody } from '../api/action-body.js'
import { type ErrorLogKind, type ErrorLogSource } from '../canon-enums.generated.js'

const MAX_MESSAGE = 500
const MAX_STACK = 2000
const MAX_PAGE = 200
const MAX_BATCH = 20
const ALLOWED_SOURCE = new Set(['mp', 'web'])
const ALLOWED_TYPE = new Set(['error', 'unhandledrejection'])

function normalize(item: Record<string, unknown>, userId: number | null, openid: string | null) {
  const clientSource = ALLOWED_SOURCE.has(String(item.source || '')) ? String(item.source) : 'mp'
  const type = ALLOWED_TYPE.has(String(item.type || '')) ? String(item.type) : 'error'
  const message = String(item.message || 'unknown frontend error').slice(0, MAX_MESSAGE)
  const stack = String(item.stack || '').slice(0, MAX_STACK)
  const page = String(item.page || item.route || '').slice(0, MAX_PAGE)

  return {
    team_id: item.team_id ? Number(item.team_id) || null : null,
    user_id: userId,
    openid,
    action: 'client.error.report',
    source: 'client' as ErrorLogSource,
    client_source: clientSource,
    kind: 'js' as ErrorLogKind,
    client_type: type,
    page: page || null,
    message,
    stack: stack || null,
    created_at: new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString().replace('Z', '+08:00'),
  }
}

// ── errorReport ──────────────────────────────────────────
/**
 * 前端错误上报：单条 {source,type,message,stack,page,team_id} 或 {batch:[...]}
 * 批量上限 20 条，逐条写 error_log，单条失败不中断
 */
export async function errorReport({ request, response, auth_user }: HttpContext & { auth_user?: { id: number; openid: string } | null }) {
  const body = actionBody(request)
  const rawItems = Array.isArray(body.batch) ? body.batch : [body]
  const items = rawItems.slice(0, MAX_BATCH)

  const userId = auth_user?.id ?? null
  const openid = auth_user?.openid ?? null
  let written = 0

  for (const it of items) {
    try {
      const log = normalize(it as Record<string, unknown>, userId, openid)
      await ErrorLog.create(log)
      written++
    } catch (e) {
      // 单条失败不阻塞其余
      logger.warn('[client.errorReport] 单条写入失败:', (e as Error).message)
    }
  }

  return response.status(200).json({ code: 0, msg: 'ok', data: { received: written } })
}
