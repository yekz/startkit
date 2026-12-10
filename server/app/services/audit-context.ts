// audit-context.ts — 审计真实发起人（on_behalf_of）的请求级穿透上下文（B5）
//
// 【为什么需要它】
// 模拟登录（impersonate）下，真实发起人（老板）以被模拟成员身份执行写操作，审计调用点
// 70+ 处分散在 services/controllers，逐一携带真实发起人不可行（config/app.ts 未开
// useAsyncLocalStorage，Adonis HttpContext.get() 不可用，且 service 层普遍拿不到 ctx）。
// 收敛方案：请求入口（ApiController.handle）在 applyImpersonation 命中后，把真实发起人
// 注入 AsyncLocalStorage 作用域；audit() 组装 payload 时缺省补 on_behalf_of。
//
// 【语义】
//   - 模拟态：on_behalf_of = 真实发起人 id（老板）；user_id 仍为被模拟成员 id
//   - 非模拟态 / cron / 进程内直调：on_behalf_of = null（无行为反转）
//   - 显式传入优先：audit({ user_id, on_behalf_of: 123 }) 不被本上下文覆盖
import { AsyncLocalStorage } from 'node:async_hooks'

interface AuditRequestContext {
  /** 模拟登录态的真实发起人（老板）id；非模拟态为 null */
  onBehalfOf: number | null
}

const storage = new AsyncLocalStorage<AuditRequestContext>()

/** 请求级作用域：入口注入模拟态真实发起人（无模拟态 → { onBehalfOf: null }）。 */
export function withAuditContext(onBehalfOf: number | null, fn: () => Promise<void>): Promise<void> {
  return storage.run({ onBehalfOf: onBehalfOf == null ? null : Number(onBehalfOf) }, fn)
}

/** 读当前请求的模拟态真实发起人；无上下文 / 非模拟态 → null。 */
export function currentOnBehalfOf(): number | null {
  return storage.getStore()?.onBehalfOf ?? null
}