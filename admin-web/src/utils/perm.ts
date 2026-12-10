// utils/perm.ts — 权限点判定统一出口
//
//  权限审计 AUD-P2：收敛三处重复实现（InventoryView / RegionDashboardView / SettingsView
// 各自定义 `function can(perm) { return auth.permissions.includes(perm) }`），避免口径分叉。
//
// 权限来源 = 后端 admin.me 下发的 permissions（owner 由后端 isAnyTeamOwner 返回 ALL_PERMS 全量）。
// 注意：前端判定仅用于**菜单/按钮可见性**；接口安全一律以后端 requirePerm 为准，禁以前端判断代替鉴权。
import { auth } from '../teams/auth';

/** 当前登录账号是否持有某权限点。 */
export function can(perm: string): boolean {
  return auth.permissions.includes(perm);
}
