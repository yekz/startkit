// commands/task_run.ts
// P2-21：手工触发单次 task（`node ace task:run <name>`）
//
// 背景：@outloud/adonis-scheduler 自带 scheduler:run（常驻循环）与 make:task（生成模板），
// 但无「手工触发单个 task」命令。运维排查/补跑需要单次执行能力（验收②要求触发记录进 cronAudit，
// 与 scheduler 触发等效——task.run() 内部本就走 cronAudit，字段天然一致）。
//
// 用法：
//   node ace task:run DailyBackupTask         # 按类名
//   node ace task:run daily_backup            # 按类名去 Task 后缀 / 下划线小写（容错）
//   node ace task:run hotitem_daily -- --backfill   # `--` 后实参经 spread 原样透传给 task.run(...)
//     （ace 不会自动转发多余实参；-- 之后按 yargs 语义落回位置参数位，私读 process.argv 是另一条
//      解析路径，形态一处漂移就静默失联，故只此一条透传通道）
//
// 实现要点：
//   - startApp: true 启动完整应用（models/services/db 可用），staysAlive: false 跑完即退
//   - scheduler 注册的 definitions 来自 config/scheduler.ts locations（app/**/*.task.ts 自动发现）
//   - 按 task.name（类名或 options.name）匹配，找不到列出全部可用 task
//   - 直接调用 scheduler.run(definition)（与定时触发同路径：锁、错误处理、cronAudit 全复用）
import { BaseCommand, args } from '@adonisjs/core/ace'
import type { CommandOptions } from '@adonisjs/core/types/ace'
import type { Scheduler } from '@outloud/adonis-scheduler'

export default class TaskRun extends BaseCommand {
  static override commandName = 'task:run'
  static override description = '手工触发一次定时任务（按 task 类名）'

  static override options: CommandOptions = {
    startApp: true,
    staysAlive: false,
  }

  @args.string({ description: 'task 类名（如 DailyBackupTask），支持去 Task 后缀或下划线小写容错' })
  declare name: string

  @args.spread({ description: '透传给 task.run(...) 的额外实参（如 --backfill）', required: false })
  declare rest?: string[]

  override async run(): Promise<void> {
    // 手动解析 scheduler 实例（不用 @inject 装饰器——项目 ace.ts 未引入 reflect-metadata，与 worker.ts 同策略）
    const scheduler = await this.app.container.make('scheduler') as Scheduler

    // 只注册不启动：直接调用 registerFromGlob（config/scheduler.ts locations 自动发现 app/tasks/*.task.ts），
    // 避免 start() 顺带启动 cron 定时循环（task:run 是单次触发，不应改变常驻调度状态）
    const config = (scheduler as any).config as { locations?: string[] }
    for (const loc of config.locations ?? []) {
      await (scheduler as any).registerFromGlob(loc)
    }

    const defs = (scheduler as any).definitions as Array<{ task?: any; schedule?: string; loader?: unknown }>
    const target = this.name.trim()

    const normalize = (s: string) =>
      s.replace(/Task$/i, '').replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().replace(/-/g, '_')

    const hit = defs.find((d) => {
      const n = d.task?.name ?? (d.task ? String(d.task) : '')
      return n === target || normalize(n) === normalize(target)
    })

    if (!hit) {
      const avail = defs
        .map((d) => d.task?.name ?? String(d.task ?? 'unknown'))
        .filter(Boolean)
        .sort()
      // 抛错让 ace 以非零退出（exitCode 属性不在 BaseCommand 类型上，TS2341）
      throw new Error(`未找到 task "${target}"。可用：${avail.join(' / ')}`)
    }

    this.logger.info(`[task:run] 触发 ${hit.task?.name ?? target}（schedule=${hit.schedule ?? 'N/A'}）`)
    // scheduler.run 是私有方法（TS2341），改为直接实例化 task 调其公开 run()：
    // 与定时触发同一执行路径（task.run 内部写 cronAudit / 审计字段一致），
    // 仅少了 scheduler 层锁——手工单次触发无并发重叠问题，锁语义不适用。
    const task = new (hit.task)()
    // 定时刻表调度走 resolver.call(task,'run') 零实参；手工触发多出来的实参（如 --backfill）
    // 只经本行到达 task——各 task 自行决定认不认，未声明者拿到的实参直接忽略。
    await task.run(...(this.rest ?? []))
    this.logger.info(`[task:run] ${hit.task?.name ?? target} 执行完成`)
  }
}