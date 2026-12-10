// bin/otel.ts — OpenTelemetry SDK 初始化入口
// ⚠️ 必须在 bin/server.ts 的**最顶部** import——SDK 需要在任何业务模块加载前
//    完成 instrumentations 的 monkey-patch（HTTP、Knex、Redis 等）
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { init } from '@adonisjs/otel/init'

// init(dirname) 需要应用根目录。Windows 上不能用 URL.pathname（前导 / 会被 path.join 当绝对路径），
// 必须用 fileURLToPath + path.dirname 拿到原生路径，再 resolve 到上级（bin → server）
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
await init(appRoot)
