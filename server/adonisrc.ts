import { defineConfig } from '@adonisjs/core/app'

/**
 * AdonisJS v7 + Lucid (Eloquent) ORM 配置
 * Phase 0 骨架：只注册框架原生 provider 与启动 preloads。
 *
 * Provider 子路径必须匹配各包 package.json exports：
 *   @adonisjs/core/providers/*            → 内置通配导出
 *   @adonisjs/cors/cors_provider          → 显式命名导出（非 providers/ 子路径）
 *   @adonisjs/lucid/database_provider     → 显式命名导出（非 providers/ 子路径）
 *   @adonisjs/bodyparser                  → 无 provider；官方 BodyParserMiddleware 仅命名导出，
 *                                           经 app/middleware/body_parser_middleware.ts 适配为
 *                                           default export 后在 start/kernel.ts 引用（P0-01 收敛）
 */
export default defineConfig({
  directories: {
    config: 'config',
    start: 'start',
    app: 'app',
    tmp: 'tmp',
    public: 'public',
    providers: 'providers',
    commands: 'commands',
    httpControllers: 'app/controllers',
    middleware: 'app/middleware',
    exceptions: 'app/exceptions',
    models: 'app/models',
    migrations: 'database/migrations',
    seeders: 'database/seeders',
  },

  preloads: [
    () => import('#start/kernel'),
    () => import('#start/routes'),
    // 审计事件化（R12 首个落地）：listener 注册必须先于请求处理
    () => import('#start/events'),
  ],

  providers: [
    () => import('@adonisjs/core/providers/app_provider'),
    () => import('@adonisjs/core/providers/hash_provider'),
    { file: () => import('@adonisjs/core/providers/repl_provider'), environment: ['repl', 'test'] },
    () => import('@adonisjs/cors/cors_provider'),
    () => import('@adonisjs/lucid/database_provider'),
    // 定时任务调度 + 任务锁（@outloud/adonis-scheduler 依赖 @adonisjs/lock）
    () => import('@outloud/adonis-scheduler/provider'),
    () => import('@adonisjs/lock/lock_provider'),
    // P2-19：统一文件存储层
    () => import('@adonisjs/drive/drive_provider'),
    // 小程序端静态资源服务（server/public/ → URL 路径即文件路径）
    // 分工：public=代码资产（git 跟踪，随部署发布）；/uploads=用户运行态数据（Drive 管理）
    () => import('@adonisjs/static/static_provider'),
    // P2-21：OpenTelemetry 自动 trace HTTP + Knex
    () => import('@adonisjs/otel/otel_provider'),
    // 多态关联（morphOne/morphMany/morphTo）—— Comments 多态 module_type/module_id
    () => import('@holoyan/adonisjs-polymorphic/provider'),
    // 审批中心 SSE 实时推送（方案）：memory driver，容器绑定 'transmit'
    () => import('@adonisjs/transmit/transmit_provider'),
  ],

  commands: [
    () => import('@adonisjs/core/commands'),
    () => import('@adonisjs/lucid/commands'),
    // make:task / scheduler:list / scheduler:run 等
    () => import('@outloud/adonis-scheduler/commands'),
    // P2-21：task:run 命令放 commands/ 目录（FsLoader 自动发现），无需在此注册
  ],
})
