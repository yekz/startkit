// 共享类型声明（编码规范 A·后端 checkJs）：供 routes/lib 的 JSDoc 引用
// 注意：此文件仅供 tsc --checkJs 类型检查，运行时无实际模块（import 类型引用）
import type { Db, DbCommand } from './db-types';

/** getVisibleTeamIds 返回的可见店铺元素。 */
export interface VisibleTeam {
  team_id: string;
  role: string;
  is_view?: boolean;
  user_id?: string;
  status?: string;
}

/** 请求上下文：由 AdonisJS HTTP 上下文承载。 */
export interface Ctx {
  /** 原始 event（含 data 业务参数）。 */
  event: Record<string, unknown>;
  /** 云数据库实例（MockDb 或 wx-server-sdk database()）。 */
  db: Db;
  /** db.command 命令操作符。 */
  command: DbCommand;
  /** 云能力实例（wx-server-sdk；getTempFileURL/openapi 等）。 */
  cloud: unknown;
  /** HTTP 请求客户端（单测注入，AI 调用用）。 */
  httpFetch?: unknown;
  /** 当前用户 openid（由 getOpenId 注入；HTTP 网关按 token 注入）。 */
  openid: string;
  /** 当前用户（users 集合文档，requireUser 后存在）。 */
  user?: Record<string, unknown>;
  /** 当前店铺 ID（requireTeamAccess 后注入）。 */
  teamId?: string | null;
  /** 兼容旧字段（部分调用方写 ctx.team_id）。 */
  team_id?: string | null;
  /** 当前角色（owner/manager/staff，requireTeamAccess 后注入；非成员授权用户按等级合成）。 */
  role?: string;
  /** 当前店铺权限点集合（hasPermission 判定依据；owner 为全部权限点）。 */
  perms?: string[];
  /** 当前店铺文档（requireTeamAccess 后注入）。 */
  team?: Record<string, unknown>;
  /** HTTP 网关解析的客户端 IP（admin 登录限流用，可空）。 */
  clientIP?: string;
  /** 模拟登录标记（老板以成员身份操作成员视角时置 true）。 */
  impersonating?: boolean;
  /** 模拟登录前的真实 openid（applyImpersonation 注入）。 */
  real_openid?: string;
  /** 请求级 memo 缓存（ctxMemo 装饰器写入，替代散落 _cachedXxx）。 */
  __memo?: Record<string, unknown>;
  /** 统一日志对象（lib/context.js buildContext 注入；console + error_log 双通道，T7 起 Event/HTTP 双路径一致）。 */
  logger?: { warn(action: string, ...args: unknown[]): void; error(action: string, ...args: unknown[]): void };
  /** 有效权限点缓存（rbac loadPerms 惰性填充，PD-03-B；空数组＝该店无授权，也是有效结果）。 */
  _cachedPermsByTeam?: Record<string, string[]> | null;
  /** 业务 owner 缓存（schedule-service resolveBusinessOwnerId 惰性填充，PERF-1）。 */
  _cachedBusinessOwnerId?: string | null;
  /** AI 用户缓存（ai memberNameMap 跨店聚合共享，PERF-7：同一批 user 只拉一次）。 */
  _cachedAiUsers?: { loaded: Set<string>; map: Record<string, string> };
}

/** 分页返回体。 */
export interface Page<T> {
  page: number;
  page_size: number;
  total: number;
  list: T[];
}

/** 店铺文档。 */
export interface Team {
  id: string | number;
  owner_id: string;
  name: string;
  status: 'active' | 'inactive' | 'deleted';
  version: number;
}

/** 成员文档。 */
export interface Member {
  id: string | number;
  team_id: string;
  user_id: string;
  role: 'owner' | 'manager' | 'staff';
  status: 'active' | 'left';
}

/** 角色文档（平台级角色库；team_ids 绑定店铺，空=全店生效）。 */
export interface Role {
  id: string | number;
  name: string;
  permissions: string[];
  team_ids: string[];
  builtin: boolean;
  desc?: string;
  created_by?: string;
  created_at?: string;
  updated_at?: string;
}

/** 人-角色授权（店铺绑定在角色定义 roles.team_ids，授权时无需再选店）。 */
export interface UserRoleTeam {
  id: string | number;
  user_id: string;
  role_id: string;
  granted_by?: string;
  created_at?: string;
}

/** 出库/入库原因规则的响应形状单源 = app/transformers/stock-reason.ts（此处禁第二份声明）。 */

/** 入库单（轻量，便于流转历史）。 */
export interface Batch {
  id: string | number;
  team_id: string;
  source_type: 'purchase' | 'transfer_in' | 'direct';
  status: 'draft' | 'applied' | 'cancelled';
  item_count: number;
  note?: string;
  created_by?: string;
  created_at?: string;
  updated_at?: string;
}

/** 报销单。 */
export interface Expense {
  id: string | number;
  team_id: string;
  member_id: string;
  type: string;
  reason: string;
  lines: Array<{ content: string; date: string; amount: number }>;
  total_amount: number;
  attachments: string[];
  status: 'pending' | 'approved' | 'rejected' | 'cancelled';
  current_node_id: string | null;
  timeline: unknown[];
  approver_policy: Record<string, unknown>;
  serial_number: string;
  uuid: string | null;
  reviewed_by: string | null;
  reviewed_at: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
}

/** 报销审批任务（恒单节点）。 */
export interface ExpenseTask {
  id: string | number;
  team_id: string;
  expense_id: string;
  node_id: 'n1';
  node_name: string;
  approver_id: string;
  status: 'pending' | 'approved' | 'rejected' | 'done' | 'transferred';
  comment: string | null;
  review_at: string | null;
  created_at?: string;
  updated_at?: string;
}
