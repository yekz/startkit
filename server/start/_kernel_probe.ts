// 探针依赖：静态 import services/server（模拟 start/kernel.ts）
export { default as server } from '@adonisjs/core/services/server'
export const marker = 'ok'