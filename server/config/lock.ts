// config/lock.ts
// @adonisjs/lock 配置（scheduler Task lock 支撑）
// - database store：跨进程互斥（PM2 单 worker 进程，locks 表持久化，防任务重叠执行）
// - 本项目无 env.ts，default 直接硬编码 'database'（不依赖 LOCK_STORE env）
import { defineConfig, stores } from '@adonisjs/lock'
import type { InferLockStores } from '@adonisjs/lock/types'

const lockConfig = defineConfig({
  default: 'database',
  stores: {
    database: stores.database({
      tableName: 'locks',
    }),
  },
})

export default lockConfig

declare module '@adonisjs/lock/types' {
  export interface LockStoresList extends InferLockStores<typeof lockConfig> {}
}
