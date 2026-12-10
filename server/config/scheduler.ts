// config/scheduler.ts
// @outloud/adonis-scheduler 配置（定时任务调度）
// - httpServer：生产环境随 HTTP server 自动启动调度（provider ready() 在 web 环境 + httpServer 为真时
//   自动 scheduler.start()，等价 Laravel「注册即生效」）。按 NODE_ENV 收敛——本地 dev 不自启，
//   防误触发通知/备份类任务副作用；dev 手工触发用 `node ace task:run <Task>`。
//   修复记录： 实锤线上 PM2 跑 bin/server.ts 而 worker 入口从未接上 → cron 全停摆
//   （audit_logs cron.* 为 0），改用 provider 自动启动修复（P1 待办同日裁定方案①）。
// - locations 自动发现 app/tasks/*.task.ts（项目以 tsx 直跑 TS 源码；包内部会把 .ts/.js 归一为 .{js,ts} glob）
// - lockDuration：Task lock 默认 TTL（@adonisjs/lock 支撑，防 task-gen/task-remind 重叠执行）
// - 未用 #start/env（本项目无 env.ts，env 直读 process.env 风格）
import { defineConfig } from '@outloud/adonis-scheduler'

const schedulerConfig = defineConfig({
  httpServer: process.env.NODE_ENV === 'production',
  warnWhenLocked: false,
  lockDuration: '10m',
  locations: ['./app/**/*.task.ts'],
})

export default schedulerConfig
