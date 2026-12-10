// AuthScope —— HttpContext.state 的类型安全定义
//
// 由 auth middleware 注入（requireTeamAccess / requirePrimaryShopTeam / rbac）：
//   teamId  number               当前请求作用域的 team id（全店聚合时为 null）
//   team    Teams | null        完整 team document（requireTeamAccess 注入）
//   role     string               当前用户在该店的角色档位名（owner / manager / staff）
//   perms    string[]             该用户在该店的有效权限列表
//   member   Members | null      当前用户在该租户的成员行（用于 member_id / 状态过滤）
//
// 注意：state 可能为 undefined（未过 requireTeamAccess 的接口，如跨店聚合）。

import type Teams from '../models/Teams.js';
import type Members from '../models/Members.js';

export interface AuthScope {
  teamId?: number | null;
  team?: Teams | null;
  role?: string;
  perms?: string[];
  member?: Members | null;
}

/** 判断 AuthScope 是否包含完整的单店访问权限（teamId + perms）。 */
export function hasFullTeamAccess(state: AuthScope | undefined): state is Required<AuthScope> & { teamId: number; perms: string[] } {
  return !!state && state.teamId != null && Array.isArray(state.perms);
}

// ── AuthCtx —— auth middleware 共享的最小 ctx 类型 ──
//
// 覆盖 auth/ 层所有函数实际用到的 ctx 属性：
//   auth_user: 当前登录用户（由 auth_extract_middleware 注入）
//   state: 动态字典（AuthScope 为其子集），rbac/team-access 会塞 teamId/role/perms/team/member
//   trx/_trx: 可选事务连接（事务内查询复用以读到未提交写入，见 visible-teams）
//   user: extract middleware 归一化后的 Users 实例
//   real_openid/real_auth_user/impersonating/impersonate_team_id: impersonate middleware 标记
//
// 设计取舍：
//   - 不加 [key: string] index signature —— 否则 HttpContext 无法结构化赋值给 AuthCtx
//     （registry.ts 里 Controller 直接把 HttpContext 传给 rbac，需要 TS 兼容）
//   - 所有属性 optional —— auth 函数内部开头都会调 requireUser(ctx) / getMemo(ctx) 收窄
//   - auth_user 逐键声明 auth/ 层的实际读面（id / openid / status）：
//     rbac·visible-teams·member-resolution·team-access·ai-scope 一律以 **openid** 为
//     跨身份域锚（`auth_user` 可能是 PlatformAdmins／Members／Users 三种实例，`.id` 不同空间）；
//     `.id` 只作无 openid 时的兜底锚与存在性判定、impersonate 读 .openid、extract 校验 .status。
//     写入侧（AuthExtractMiddleware / impersonate）挂的是完整模型实例，
//     模型字段是本视图的超集 ⇒ 结构子类型直接可赋值，索引签名对本视图无用面。
//     需要读视图外列（display_name / theme / team_id / …）的消费点自行把 auth_user 标成更宽的局部型
//     （如 AuthController 标 Users），不在本视图开口子。
//   - state ＝ AuthScope 五枚定型槽 ∪ 单请求 memo 袋，逐键声明（不设 [key: string] 索引签名）：
//     teamId/role/perms/team/member 保留类型（team-access 与 rbac 写、Controller 读）；
//     memo 键按各缓存文件的写点清单逐个列出，值面取 unknown——袋里存的确实是异构缓存条目，
//     由各文件用「本文件键清单」的本地视图收窄后读写（rbac.RbacMemo、visible-teams.VisibleMemo、
//     ai-scope.AiScopeMemo 三枚同族视图；`_cachedMembershipRows` 由 services/member-resolution.ts
//     的 MembershipRowsMemo 视图读写、`_cachedRolePermsByRole` 由 services/lib/grant-rows.ts 读写
//     ——两枚写入方都在 auth/ 之外、键仍在此声明）。
//     之所以用 interface 而非 `AuthScope & Record<string, unknown>`：交叉型的索引签名会要求源类型
//     也带索引签名，而 ApiController / RequestController 侧的 ctx 只声明成 AuthScope，
//     那样写会让这些调用点无法结构化赋值给 AuthCtx。
//     `_cachedTeamContext_<adminPerms>` 一组键名随权限组合动态拼接，无法逐个声明，
//     其读写点在 visible-teams 内部按 Record<string, TeamContextEntry> 视图转达。

/** AuthCtx.state 的形状：AuthScope 定型槽 ＋ auth/ 层各文件的单请求 memo 键（值面 unknown，由本文件视图收窄） */
export interface AuthCtxState extends AuthScope {
  _cachedVisible?: unknown
  _cachedTenantTeamIds?: unknown
  _cachedReadableTenantTeamIds?: unknown
  _cachedAiScope?: unknown
  _cachedPermsByTeam?: unknown
  // 写入方是 services/lib/grant-rows.ts（rbac 与 visible-teams 经该件取用同一枚缓存），
  // 键在此声明、值形状由该文件定——与下方 `_cachedMembershipRows` 同一条口径。
  _cachedRolePermsByRole?: unknown
  // 写入方是 services/member-resolution.ts 的 `membershipRowsForRequest`（挂在同一枚请求袋上，
  // 供 rbac 与 visible-teams 的按租户判定取用），故键在此声明、值形状由该文件自己定。
  _cachedMembershipRows?: unknown
}

export interface AuthCtx {
  auth_user?: { id: number; openid?: string; status?: string }
  state?: AuthCtxState
  trx?: unknown
  _trx?: unknown
  user?: unknown
  real_openid?: string
  real_auth_user?: unknown
  impersonating?: boolean
  impersonate_team_id?: number
  /** 登录分流解析出的会话（login-router.ResolvedSession），由 auth_extract_middleware 注入；
   *  平台域鉴权与只读 impersonation 门禁据此读取，值面 unknown 由 login-router 单源收窄。 */
  admin_session?: unknown
}
