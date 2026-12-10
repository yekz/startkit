// config/transmit.ts — 审批中心 SSE 实时推送（@adonisjs/transmit v3）
// 方案单源：docs/方案/-admin-web审批中心SSE实时推送方案.md
// transport: null ⇒ memory driver（进程内总线）——PM2 fork 单实例拓扑下等价全量总线，
// 不引入 Redis（「ECS 上不上 Redis」是独立在册待裁面，本批不绑定）。
// pingInterval 25s：给 nginx 代理链一个远小于任何空闲超时的保活心跳。
import { defineConfig } from '@adonisjs/transmit'

export default defineConfig({
  pingInterval: '25 seconds',
  transport: null,
})
