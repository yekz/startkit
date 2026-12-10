// config/static.ts — AdonisJS 官方静态文件中间件配置
//
// 用途：给小程序端提供静态资源（`server/public/` → URL 路径即文件路径，无前缀）。
//   例：server/public/mp/themes/tab/hello-kitty/1.png
//     → https://api.example.com/mp/themes/tab/hello-kitty/1.png?v=<内容hash>
//
// 与 /uploads 的分工（勿混）：
//   - public/  = 代码资产（设计/主题资源），git 跟踪，随 git clone 部署自动发布，只读。
//   - /uploads = 用户运行态数据（头像/单据照片），Drive 管理，gitignore，不入库。
//   两者性质不同，故并存两套静态服务：uploads 走 start/routes.ts 手写路由 + nginx 直出，
//   public 走本中间件（fallthrough=true，未命中即放行后续路由，互不干扰）。
//
// ⚠️ 契约：public/ 下资源必须内容 hash 版本化（URL 带 ?v=<内容hash>）。
//   本配置启用 immutable + 长 maxAge，客户端会长期缓存；不带 hash 的 URL 改图后不会更新。
//   主题资源由 tools/gen_theme_code.py 自动拼 hash（canon.d/design.yaml 只声明逻辑路径）。
import { defineConfig } from '@adonisjs/static'

const staticServerConfig = defineConfig({
  enabled: true,
  // 条件请求：ETag + Last-Modified（hash 版本化后为二道保险）
  etag: true,
  lastModified: true,
  // 点文件拒绝服务（防误放 .env 等被直出）
  dotFiles: 'ignore',
  acceptRanges: true,
  // 内容 hash 版本化 → 资源不可变，长缓存
  cacheControl: true,
  maxAge: '365d',
  immutable: true,
})

export default staticServerConfig
