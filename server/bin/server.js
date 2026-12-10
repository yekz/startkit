// bin/server.js — 纯 Node HTTP 过渡版
// 绕开 AdonisJS config/hash/logger 等启动问题，直接用 node:http 起 action server + 静态托管
// 后续迁到正式 AdonisJS middleware（start/routes.ts + config/*.ts 全部修正格式）
import { createServer } from 'node:http'
import { join, dirname, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { readdirSync } from 'node:fs'
import { readFile } from 'node:fs/promises'

process.env.ENV = process.env.ENV || 'test'

const __dirname = dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const cloud = require('../lib/wx-server-sdk-mock.cjs')

function colName(raw) {
  const ENV = process.env.ENV || 'test'
  return ENV === 'prod' ? raw : `${ENV}_${raw}`
}

// ========== Action 自动发现 ==========
const routesDir = join(__dirname, '..', 'app', 'services', 'routes')
const actions = {}
let fileCount = 0
for (const f of readdirSync(routesDir)) {
  if (!f.endsWith('.cjs')) continue
  fileCount++
  try {
    const mod = require(join(routesDir, f))
    for (const v of Object.values(mod)) {
      if (typeof v === 'function' && v.__action) actions[v.__action] = v
    }
  } catch (e) {
    console.error(`[discover] ${f} FAILED:`, e.message)
  }
}
console.log(`[discover] ${fileCount} route files → ${Object.keys(actions).length} actions loaded`)

// ========== 工具函数 ==========
function readBody(nodeReq) {
  return new Promise((resolve) => {
    let chunks = []
    nodeReq.on('data', c => chunks.push(c))
    nodeReq.on('end', () => {
      const text = Buffer.concat(chunks).toString('utf8')
      try { resolve(JSON.parse(text)) } catch { resolve(text || {}) }
    })
    nodeReq.on('error', () => resolve({}))
  })
}

const staticRoot = join(__dirname, '..', '..', 'admin-web', 'dist')
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
}

// ========== HTTP Server ==========
const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)

  // --- /health ---
  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' })
    return res.end(JSON.stringify({ status: 'ok', ts: Date.now(), actions: Object.keys(actions).length }))
  }

  // --- POST /api ---
  if (req.method === 'POST' && url.pathname === '/api') {
    res.setHeader('Content-Type', 'application/json; charset=utf-8')

    const body = await readBody(req)
    const action = body?.action || ''
    const data = body?.data || {}

    if (!action) {
      res.writeHead(400)
      return res.end(JSON.stringify({ code: 400, msg: 'action 必填', data: null }))
    }

    const handler = actions[action]
    if (!handler) {
      res.writeHead(200)
      return res.end(JSON.stringify({ code: 404, msg: `未知 action: ${action}`, data: null }))
    }

    const db = cloud.database()
    const headers = req.headers
    const ctx = {
      openid: headers['x-openid'] || '',
      real_openid: '',
      impersonating: false,
      teamId: '',
      clientIP: (headers['x-forwarded-for'] || '').split(',')[0].trim() || '',
      event: { action, data, ...body },
      cloud,
      db,
      command: db.command,
      request: req,
      user: null,
      __memo: new Map(),
      logger: console,
    }

    // ====== Bearer token 解析 ======
    if (!ctx.openid) {
      const authHeader = (headers['authorization'] || headers['Authorization'] || '')
      const m = String(authHeader).match(/^Bearer\s+(.+)$/i)
      if (m) {
        const token = m[1].trim()
        try {
          const sessionCol = db.collection(colName('admin_sessions'))
          const sessionRec = await sessionCol.where({ token }).limit(1).get()
            .then(r => r.data[0] || null).catch(() => null)
          if (sessionRec) {
            ctx.openid = sessionRec.user_id
            ctx.__tokenDeviceId = sessionRec.device_id
          }
        } catch { /* token 无效 → 保持 openid 为空 */ }
      }
    }

    try {
      const result = await handler(ctx)
      res.writeHead(200)
      res.end(JSON.stringify({ code: 0, msg: 'ok', data: result ?? null }))
    } catch (e) {
      const code = e?.code || 500
      const msg = e?.msg || e?.message || '服务端错误'
      console.error(`[api] ${action}:`, e instanceof Error ? e.stack : e)
      res.writeHead(200)
      res.end(JSON.stringify({ code, msg, data: null }))
    }
    return
  }

  // --- 静态托管 admin-web/dist ---
  if (req.method === 'GET' || req.method === 'HEAD') {
    let rel = ''
    if (url.pathname === '/') rel = 'index.html'
    else if (url.pathname === '/favicon.ico') rel = 'favicon.ico'
    else if (url.pathname === '/logo.png') rel = 'logo.png'
    else if (url.pathname.startsWith('/assets/')) rel = url.pathname.replace(/^\/+/, '')

    console.log('[static]', url.pathname, '→', rel ? join(staticRoot, rel) : '(skip)')
    if (rel) {
      try {
        const buf = await readFile(join(staticRoot, rel))
        res.writeHead(200, { 'Content-Type': MIME[extname(rel).toLowerCase()] || 'application/octet-stream' })
        res.end(req.method === 'HEAD' ? undefined : buf)
        return
      } catch (e) {
        console.error('[static] READ FAIL:', e.message)
      }
    }
  }

  // --- 其他 → 404 ---
  res.writeHead(404, { 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify({ code: 404, msg: 'Not Found', data: null }))
})

const host = process.env.HOST || '0.0.0.0'
const port = Number(process.env.PORT || '3333')

await new Promise((resolve) => {
  server.listen(port, host)
  server.once('listening', resolve)
})

console.log(`🚀 HTTP server listening on http://${host}:${port}`)
console.log(`   actions: ${Object.keys(actions).length}  static: ${staticRoot}`)
