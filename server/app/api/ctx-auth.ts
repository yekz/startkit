// server/app/api/ctx-auth.ts — ctx 上「auth middleware 注入槽」的唯一定型读取入口
//
// 为什么存在：AdonisJS 的 `HttpContext` 类型里没有 `auth_user` / `state` 这两枚槽位
// （它们由本仓 auth 链在运行时挂到 ctx 上），所以读取点要么自行 cast、要么走本文件。
// 散写 `as any` 会让显式 any 存量随控制器数量增长，且各写各的形状必然漂移——
// 本文件是该形态的**唯一** cast 落点（同族先例 = `api/action-body.ts` 的 body_ 读取口）。
//
// 语义纪律：各出口保持原样取值，不新增默认值、不改变对象身份——
//   ctxAuthUser(ctx)  ≡ (ctx as any).auth_user
//   ctxState(ctx)     ≡ (ctx as any).state
//   asAuthCtx(ctx)    ≡ ctx as unknown as AuthCtx
// 构造「伪 ctx」交给 auth/ 层函数的调用点不在这里 cast：目标形参本就是结构型 `AuthCtx`，
// 字面量直接可赋值（保留字面量的键集合＝运行时对象形状不变）。
import type { HttpContext } from '@adonisjs/core/http'
import type { AuthCtx, AuthScope } from '../auth/scope.js'

/** auth 链注入的当前登录用户形状（单源 = `AuthCtx['auth_user']`，本文件不另立字段表） */
export type CtxAuthUser = NonNullable<AuthCtx['auth_user']>

/** ctx.state 的读取形状：rbac/team-access 写入的已知键保留类型，其余键值不隐式 any */
export type CtxState = AuthScope & Record<string, unknown>

/** 取当前登录用户（未过 auth → `undefined`） */
export function ctxAuthUser(ctx: HttpContext): CtxAuthUser | undefined {
  return (ctx as unknown as { auth_user?: CtxAuthUser }).auth_user
}

/** 取团队作用域 state（未过 requireTeamAccess → `undefined`，调用方自己决定兜底） */
export function ctxState(ctx: HttpContext): CtxState | undefined {
  return (ctx as unknown as { state?: CtxState }).state
}

/** 把整个 HttpContext 交给 auth/ 层函数（其形参是结构型 AuthCtx，而非 HttpContext） */
export function asAuthCtx(ctx: HttpContext): AuthCtx {
  return ctx as unknown as AuthCtx
}
