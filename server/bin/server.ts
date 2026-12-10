import 'dotenv/config'
import { Ignitor } from '@adonisjs/core'
import { assertProductionSecrets } from '../app/services/lib/startup-guard.js'

// 启动期硬检查：生产缺 C_SESSION_SECRET 直接拒启（失败点的判定逻辑见 startup-guard.ts）
assertProductionSecrets()

// ⚠️ 必须在 Ignitor 之前初始化 OTel——SDK 需要 monkey-patch HTTP/Knex 等 instrumentations
//    任何业务代码（包括框架 provider）加载前必须完成 patch
import './otel.ts'

// bin/server.ts — HTTP 服务器入口
// 注意：import.meta.url 在此文件指向 server/bin/，
// 必须向上一级才能找到 adonisrc.ts、config/、start/ 等
const appRoot = new URL('../', import.meta.url)
const ignitor = new Ignitor(appRoot)
const http = ignitor.httpServer()
await http.start()
