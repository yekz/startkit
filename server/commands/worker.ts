// commands/worker.ts
// 同进程同时起 HTTP server + scheduler —— PM2 只托管这一个进程，
// 进程数与内存零增加（ECS 2核2G 紧张，避免再增常驻 Node 进程）。
// 参照 @outloud/adonis-scheduler 官方 worker 示例（startApp + staysAlive + scheduler.start(true)）。
import { createServer, type Server as HttpServer } from 'node:http'
import { BaseCommand } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import type { Scheduler } from '@outloud/adonis-scheduler'

export default class Worker extends BaseCommand {
  static override commandName = 'worker'
  static override description = 'Run HTTP server with scheduler in the same process.'

  static override options: CommandOptions = {
    startApp: true,
    staysAlive: true,
  }

  private server?: HttpServer
  private scheduler?: Scheduler

  override prepare() {
    this.app.terminating(() => {
      this.server?.close()
    })
    this.app.terminating(() => this.scheduler?.stop())
  }

  override async run(): Promise<void> {
    // 手动解析 scheduler 实例（不用 @inject 装饰器——项目 ace.ts 未引入 reflect-metadata）
    this.scheduler = await this.app.container.make('scheduler')

    await Promise.all([
      this.startServer(),
      this.scheduler.start(true),
    ])
  }

  private async startServer() {
    const server = await this.makeServer()
    await server.boot()

    const httpServer = createServer(server.handle.bind(server))
    server.setNodeServer(httpServer)
    this.server = httpServer

    const host = process.env.HOST || '0.0.0.0'
    const port = Number(process.env.PORT || 3000)

    httpServer.once('listening', () => this.logger.info(`listening to http server, host: ${host}, port: ${port}`))

    return httpServer.listen(port, host)
  }

  private async makeServer() {
    const server = await this.app.container.make('server')
    const router = server.getRouter()

    router.get('/health', () => ({ status: 'ok' }))

    return server
  }
}
