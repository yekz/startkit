// ApprovalRealtime.ts — 审批中心 SSE 实时推送（@adonisjs/transmit memory 总线）
// 方案单源：docs/方案/-admin-web审批中心SSE实时推送方案.md（D1 放行／D2 仅失效信号／D3 轮询兜底）
//
// 载荷契约＝**仅失效信号**：频道只说「该店审批有变」，单据数据一律仍走 POST /api RPC 面
// （权限、审计、脱敏口径零扩面——推送通道绝不借道传业务数据）。
// 频道命名用 `/` 分隔（`approval/team/<id>`）——transmit 频道授权闸是 matchit，
// 只按 `/` 切段提取 `:param`；冒号层级不产生参数（装机实测）。
import logger from '@adonisjs/core/services/logger'
import app from '@adonisjs/core/services/app'
import transmit from '@adonisjs/transmit/services/main'
import { hasPermission } from '../auth/rbac.js'
import type { AuthCtx } from '../auth/scope.js'
import type { ApprovalCompletedPayload } from '../../start/events.js'

// 实例单源＝@adonisjs/transmit/services/main（三个 transmit controller 运行时用的同一枚）。
// 禁改用 app.container.make('transmit')：JAPA_FILES 模式 spec 进程会双次 boot Ignitor
// （ignitor-boot + factory_helper 各一次），第二次 boot 重注册 provider 后 make 到的是
// 孤儿实例，而 controller 恒用 services/main 首枚＝授权闸挂错实例、广播发往无人消费的第二总线
//（T2/T6 联调现证：bus===container-made: false）。
let busReady = false

/** 注册频道授权闸（start/events.ts preload 调；services/main 内部 await app.booted，经 booted 回调取用免时序假设） */
export function registerApprovalRealtime(): void {
  void app.booted(async () => {
    transmit.authorize<{ teamId: string }>('approval/team/:teamId', async (ctx, params) => {
      try {
        const teamId = Number(params.teamId)
        if (!Number.isInteger(teamId) || teamId <= 0) return false
        // 与 approval.center action 级鉴权同口径：该用户在该店持 approval.view（含 owner 全权）
        return await hasPermission(ctx as unknown as AuthCtx, 'approval.view', teamId)
      } catch {
        // requireUser 抛错（匿名/失效 token）与任何判定异常一律 fail-closed 拒订
        return false
      }
    })
    busReady = true
    logger.info({ pid: process.pid }, '[ApprovalRealtime] transmit 频道授权闸已注册（approval/team/:teamId）')
  })
}

/**
 * 审批终态 → 该店频道发失效信号。
 * 中间节点推进（advanced 且无 finalStatus）不发——由调用方 ApprovalListener 的既有
 * early-return 统一把关，此处不复写第二份判据（单源）。
 * 推送是加速器不是真相源：广播失败只 warn，代价＝客户端退化为手动刷新/慢轮询兜底。
 */
export function publishApprovalSignal(payload: ApprovalCompletedPayload): void {
  if (!busReady) return
  try {
    transmit.broadcast(`approval/team/${payload.teamId}`, {
      kind: 'approval:completed',
      businessType: payload.businessType,
      businessId: payload.businessId,
      finalStatus: payload.finalStatus,
      actorId: payload.actorId,
      ts: new Date().toISOString(),
    })
  } catch (err) {
    logger.warn({ err, businessType: payload.businessType, businessId: payload.businessId }, '[ApprovalRealtime] SSE 失效信号广播失败（退化为手动刷新）')
  }
}
