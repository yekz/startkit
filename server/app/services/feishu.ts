// server/app/services/feishu.ts
// - 告警 webhook 来源：ConfigService.feishuAlertWebhook()（DB → env fallback）
// - C5-中-3 修复：校验 HTTP 状态码（2xx 才算成功）+ 3s 超时，告警失败不再被当成功
import logger from '@adonisjs/core/services/logger'
import https from 'node:https'
import { URL } from 'node:url'
import { feishuAlertWebhook } from './ConfigService.js'

export interface FeishuResult {
  ok?: boolean
  statusCode?: number
  error?: string
  skipped?: boolean
}

/** 飞书告警（webhook 走 ConfigService → env fallback；未配置时跳过，返回 { skipped: true }）。 */
export async function alertFeishu(text: string): Promise<FeishuResult> {
  const webhook = await feishuAlertWebhook()
  if (!webhook) return Promise.resolve({ skipped: true })

  const body = JSON.stringify({ msg_type: 'text', content: { text } })

  return new Promise((resolve) => {
    let url: URL
    try {
      url = new URL(webhook)
    } catch {
      return resolve({ skipped: true })
    }

    const req = https.request(
      {
        hostname: url.hostname,
        path: url.pathname + url.search,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
        timeout: 3000,
      },
      (res) => {
        res.resume()
        const statusCode = res.statusCode ?? 0
        const ok = statusCode >= 200 && statusCode < 300
        res.on('end', () => resolve({ ok, statusCode }))
      },
    )
    req.on('error', (e) => {
      logger.warn('[cron] 飞书告警失败', e.message)
      resolve({ ok: false, error: e.message })
    })
    req.on('timeout', () => {
      req.destroy(new Error('飞书告警超时'))
    })
    req.write(body)
    req.end()
  })
}
