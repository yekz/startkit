// ApprovalListener.ts — Phase 统一：审批流通用事件转接层
// 订阅 approval:completed（FlowEngine advanceChain 返回 allDone=true 后由各域 Service emit），
// 薄路由到对应域 Service 的 onApprovalCompleted 方法做领域后处理。
//    已经在事务 commit 前同步执行了——本 listener 只做**通知、审计、触发外部联动**，
//    不做 DB 写操作（避免和事务写重复）。

import emitter from '@adonisjs/core/services/emitter'
import logger from '@adonisjs/core/services/logger'
import { publishApprovalSignal } from '../services/ApprovalRealtime.js'
import type { ApprovalCompletedPayload } from '../../start/events.js'

let registered = false

/** 注册审批事件监听（惰性：HTTP 进程启动时 start/events.ts 调，非 HTTP 进程由各域 Service approve 路径保底） */
export function registerApprovalListener() {
  if (registered) return
  registered = true

  emitter.on('approval:completed', async (payload: ApprovalCompletedPayload) => {
    try {
      await handleApprovalCompleted(payload)
    } catch (err) {
      logger.error({ err, payload }, '[ApprovalListener] 处理 approval:completed 失败')
    }
  })

  logger.info('[ApprovalListener] approval:completed 监听已注册')
}

/** 通用事件处理主入口——按 businessType 路由 */
async function handleApprovalCompleted(payload: ApprovalCompletedPayload) {
  const { businessType, businessId, finalStatus, advanced } = payload

  // 中间节点推进不触发任何联动（只有 allDone=true 才处理）
  if (advanced && finalStatus == null) return

  // 日志（审计级）
  logger.info(
    `[ApprovalListener] ${businessType}#${businessId} → ${finalStatus}`,
  )

  // SSE 失效信号（审批中心实时推送方案）：本行即文件头预留的
  // 「通用审批完成通知」扩展点首消费。中间节点推进已在上方 early-return 挡掉。
  publishApprovalSignal(payload)

  // 域专属联动可以在这里扩展——但当前设计里各域 Service 的领域后处理已经在事务里同步做了
  // 本 listener 保留给未来扩展点（如通用审批完成通知、外部系统回调等）
  // 如需域专属联动，建议加在各域 Service 自己的 onApprovalCompleted 方法里，不要写在这里
}
