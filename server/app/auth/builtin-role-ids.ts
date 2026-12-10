// app/auth/builtin-role-ids.ts — 内置角色 canon 字符串 id → MySQL 整型主键映射
//
// 背景：canon.d/data.rbac.yaml 的角色身份是字符串 slug（role_builtin_*），而库表 roles
// 主键是整型，授权数据按整型引用。本表是该约定的**单一代码事实源**：BaselineSeeder 与任何
// 需要「canon 角色 ↔ 库角色行」换算的场合一律 import 本表，禁再散落字面量。
// 键集必须与 canon `builtin_roles` 逐名相等——由 tests/test_rbac_builtin_roles_sync.py 对账。
// id 取值口径：按 canon builtin_roles 顺序连续分配（租户档 1–3 → 平台档 4 → C 端档 5）。
// scope 由 canon `builtin_roles.scope` 决定，本表只承载「slug ↔ 整型主键」换算，不复制权限语义。

export const BUILTIN_ROLE_IDS = {
  role_builtin_owner: 1,
  role_builtin_manager: 2,
  role_builtin_staff: 3,
  role_builtin_platform_admin: 4,
  role_builtin_end_user: 5,
} as const

/** canon 角色 slug → 整型 id；未知 slug 返回 undefined（调用方须显式处理） */
export function builtinRoleIdOf(canonId: string): number | undefined {
  return (BUILTIN_ROLE_IDS as Record<string, number>)[canonId]
}
