import { defineConfig } from '@adonisjs/cors'
import { PROD_CORS_ORIGINS } from '../app/services/lib/canon-endpoints.generated.js'

/**
 * CORS 白名单。
 * dev 期宽松（*），prod 收紧到自己的域名。
 * 严格域名白名单防止任意网站跨域调用后端。
 * 域名单一事实源 = canon.d/env.yaml（经 tools/gen_endpoints.py 生成 PROD_CORS_ORIGINS；
 * 轮换域名改 canon 后跑 `python tools/canon_orchestrator.py --all`，禁在此写裸字面量）。
 */
const isProd = process.env.NODE_ENV === 'production'

export default defineConfig({
  origin: isProd
    ? (origin: string | undefined) => {
        if (!origin) return true // 无 Origin 头（server-to-server curl）放行
        return PROD_CORS_ORIGINS.includes(origin)
      }
    : true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  headers: ['Content-Type', 'Authorization', 'X-Device-Id'],
  exposeHeaders: [],
  // credentials: false — 小程序和 admin-web 全部走 Authorization: Bearer 头，无 cookie；保留 cookie 支持会扩大暴露面
  credentials: false,
  maxAge: 86400,
})
