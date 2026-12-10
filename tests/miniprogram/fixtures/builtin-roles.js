'use strict';
/**
 * BUILTIN_ROLES 测试消费单一收口点（P0-1 基建断链修复）。
 *
 * 背景： commit a4905e8a「scripts archive — 20 个历史脚本归档」把
 * scripts/seed-test-accounts.js 移入 scripts/archive/，但未同步更新 22 个测试文件的
 * require 路径 → 这 22 个文件「加载即崩」（MODULE_NOT_FOUND），其内部的 609 条用例
 * 一条都登记不上。整包跑表现为 # fail 22，但 grep 用例级 `not ok` 为 0。
 *
 * 为什么不做「改指向 scripts/archive/」或「各自直连 canon」：
 *    相对路径已失效，指过去迟早二次断链；
 *  - 22 个文件各自直连 canon 生成物，等于把 canon 路径硬编码 22 份，
 *    违反 SSOT 收口纪律（canon 生成物若换位置要改 22 处）。
 *
 * 单一事实源 = server/app/utils/canon-rbac.ts
 * （由 tools/gen_rbac_js.py 从 canon.d/data.rbac.yaml 生成，与旧端产物同源双写；
 *  改 canon 角色后须重跑该生成器，否则会出现「测试断言的角色权限」与「canon 定义」漂移）。
 *
 * 该产物是 ESM TypeScript，测试侧经 tsx loader 直接 require（run-miniprogram-tests.sh
 * 以 `node --import tsx` 启动）。
 *
 * ⚠️ 字段差异：server 侧产物的角色标识字段是 `id`（新库无 _id 包袱），
 * 旧端产物是 `_id`；本 fixture 内部已完成适配，消费方无感。
 *
 * 用法（22 个测试文件统一形态）：
 *   const { BUILTIN_ROLES } = require('./fixtures/builtin-roles');
 */
const { BUILTIN_ROLES: CANON_ROLES } = require('../../../server/app/utils/canon-rbac.ts');
const { ROLE_OWNER, ROLE_MANAGER, ROLE_STAFF } = require('./ids');

// 键集必须与 canon 的 builtin_roles 逐名相等（K10b：第四角色 supervisor 已退役）。
// 若 canon 增删档位，本映射与 tests/test_rbac_builtin_roles_sync.py 会一起红——不在此处
// 预留死项，也不要为「四角色矩阵」把 role_builtin_supervisor 加回来。
const CANON_TO_INT = {
  role_builtin_owner: ROLE_OWNER,
  role_builtin_manager: ROLE_MANAGER,
  role_builtin_staff: ROLE_STAFF,
};

const _MAX_KNOWN_ROLE_ID = Math.max(ROLE_OWNER, ROLE_MANAGER, ROLE_STAFF);


const ROLE_IDS = {};
const BUILTIN_ROLES = CANON_ROLES.map((r, i) => {
  const id = CANON_TO_INT[r.id] ?? (_MAX_KNOWN_ROLE_ID + 1 + i);
  ROLE_IDS[r.id] = id;
  const { id: canonId, ...rest } = r;
  return { ...rest, id, canon_id: canonId };
});

module.exports = { BUILTIN_ROLES, ROLE_IDS };
