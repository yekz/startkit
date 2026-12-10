'use strict';
/**
 * 测试世界 fixture 身份常量。
 *
 * 基线唯一数据源 = server/database/seeders/01_BaselineSeeder.ts：
 *   teams 仅 1 个测试租户（id=1，name='测试租户'）；members 4 行（owner/manager/staff/removed
 *   各一，均 team_id=1）；platform_admins 2 行；users(C 端) 2 行；roles 由 canon 直读三类运营档
 *   （owner/manager/staff，另加 platform_admin），无 supervisor 档；无 region / store 概念。
 *
 * 角色矩阵口径（K10b）：现役角色＝owner / manager / staff 三角色。第四角色 supervisor
 * 已随 canon 的 builtin_roles 退役（server/app/auth/builtin-role-ids.ts 只剩 3 枚，见
 * tests/test_rbac_builtin_roles_sync.py 的双向对账），故本文件的 SUPERVISOR persona 与
 * ROLE_SUPERVISOR 常量一并摘除。不要再把它们加回来凑「四角色矩阵」——矩阵已按三档收敛。
 *
 * ⚠️ MP 测试经 resetDb() 自建数据，不读 seeder 基线。为覆盖多租户可见性、跨店会话、
 *   角色矩阵等分支，测试世界沿用多枚 teams/users 行；除 TEAM_1 外的行都是「测试世界
 *   扩展行」，不对应基线里的任何真实租户或成员，只在本文件内自洽。
 *   名字单源 = BASE_TENANT_NAME（基线真名），扩展行用其派生带序号标识；
 *   禁写回基线收束前的旧门店专名，也禁为凑数编造看似真实的新租户名。
 *
 * 禁止在测试代码裸写这些字面量（由 tests/test_fixture_literal_guard.py 守卫）。
 */

// 基线唯一真实租户名（01_BaselineSeeder.ts 的 TENANTS），测试世界名字全由此派生
const BASE_TENANT_NAME = '测试租户';

module.exports = {
  BASE_TENANT_NAME,

  // ── 租户（teams.id）──
  // TEAM_1 = 基线唯一租户；TEAM_2..5 = 测试世界自建扩展租户行（双店/跨店/多店用例）。
  TEAM_1: 1,                              // 基线唯一租户（id=1，'测试租户'）
  TEAM_2: 2,                              // 测试世界扩展租户 2
  TEAM_3: 3,                              // 测试世界扩展租户 3
  TEAM_4: 4,                              // 测试世界扩展租户 4
  TEAM_5: 5,                              // 测试世界扩展租户 5
  TEAM_1_NAME: BASE_TENANT_NAME,          // 基线真名
  TEAM_2_NAME: BASE_TENANT_NAME + ' 2',   // 扩展行派生标识（与 TEAM_1_NAME 不撞车）
  TEAM_3_NAME: BASE_TENANT_NAME + ' 3',
  TEAM_4_NAME: BASE_TENANT_NAME + ' 4',
  TEAM_5_NAME: BASE_TENANT_NAME + ' 5',

  // ── 用户（测试世界 persona，users.id；均非基线 members 行）──
  OWNER: 6,                 // 老板 persona
  CO_OWNER: 7,              // 联合老板 persona
  MANAGER: 1,               // 店长 persona
  MANAGER_TEAM3: 3,         // 扩展租户 3 的 manager persona
  MANAGER_TEAM5: 9,         // 扩展租户 5 的 manager persona
  STAFF_TEAM2: 4,           // 扩展租户 2 的 staff persona
  STAFF_TEAM3: 2,           // 扩展租户 3 的 staff persona
  STAFF_TEAM5: 8,           // 扩展租户 5 的 staff persona

  // ── 兼容别名（现存 .test.js 引用）──
  STAFF: 4,                 // 'u_staff' → 扩展租户 2 的 active staff（最常见测试场景）
  OTHER: 7,                 // 'u_other' → 扩展租户 2 的 owner（跨店非主店角色）
  CROSS: 8,                 // 'u_cross' → 跨店活跃 staff
  NOPRIMARY: 2,             // 'u_noprimary' → 无 primary_team_id 的 staff
  MEMBER_1: 1, MEMBER_2: 2, MEMBER_3: 3, MEMBER_4: 4, MEMBER_5: 5,
  MEMBER_6: 6, MEMBER_7: 7, MEMBER_8: 8, MEMBER_9: 9,

  // ── 角色（测试世界角色档；现役三档，无第四档）──
  ROLE_OWNER: 1,            // 老板
  ROLE_MANAGER: 2,          // 店长
  ROLE_STAFF: 3,            // 店员

  // ── 旧 region 占位（基线已无 region 概念；为兼容保留键，无业务语义）──
  REGION_1: 1,
  REGION_2: 2,
  REGION_3: 3,
};

/**
 * 用途：仅作为 tests/test_fixture_literal_guard.py 的「禁裸字面量」守卫数据源。
 * 测试代码禁止 require 本导出，禁止用它做断言/seed。
 */
module.exports.LEGACY_STRING_IDS = {
  TEAM_1: 'st_1', TEAM_2: 'st_2',
  OWNER: 'u_owner', MANAGER: 'u_manager', STAFF: 'u_staff',
  OTHER: 'u_other', CROSS: 'u_cross', NOPRIMARY: 'u_noprimary',
  MEMBER_1: 'm1', MEMBER_2: 'm2', MEMBER_3: 'm3', MEMBER_4: 'm4', MEMBER_5: 'm5',
  MEMBER_6: 'm6', MEMBER_7: 'm7', MEMBER_8: 'm8', MEMBER_9: 'm9',
};
