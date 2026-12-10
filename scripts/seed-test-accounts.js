//  去仓库店类型：店铺统一建模（无 type 字段）；仓库店成员降为 staff，
// 用法：
//   CLI（生成身份 JSON 快照，便于人工核对）：node scripts/seed-test-accounts.js
// 铁律：集合名走 col()（ENV 前缀）；本脚本可注入任意实现 Db 接口的实例（须有 seed(name, rows)）。
//   ⇒ 本脚本**当前零活消费方**，只剩 CLI 快照用途；`BUILTIN_ROLES` 的活收口点是
//   `tests/miniprogram/fixtures/builtin-roles.js`（re-export canon-rbac.generated），勿改指本脚本。
//
// 【账号模型】五张表各管一件事：
//   `users`＝C 端注册行（openid 唯一，无租户归属）；
//   `members`＝B 端身份行，一行＝一个微信在一个租户里的身份，角色落在本行 role_id；
//   `teams`＝租户；`roles`＝角色模板；`invitations`＝待入伙口令。
//   同一人在两个租户就是两行 members，角色各行自持——没有「一份授权覆盖多店」的那张表。

/** 测试身份常量（openid 稳定，便于跨测试断言）。 */
const TEST_ACCOUNTS = {
  boss: 'openid_boss',            // 老板（示例老板）：三店 owner + 财务审批人 + 后台登录
  manager: 'openid_manager',      // 店长（示例店长）：两店 manager + 后台登录
  staff: 'openid_staff',          // 店员：shop1 普通店员
  supervisor: 'openid_supervisor', // 区域主管（独立测试身份，与 manager 分离便于断言 n2）
  warehouse: 'openid_warehouse',  // 仓库主管：warehouse 店 staff 在册（不参与排班），管理点位走 manager 档
};

const TEAM_IDS = {
  shop1: 'st_shop1',
  shop2: 'st_shop2',
  warehouse: 'st_warehouse',
};

// 内置角色（测试种子用）：单一事实源 = canon.d/data.rbac.yaml
// → tools/gen_rbac_js.py 生成 → server/app/utils/canon-rbac.ts export const BUILTIN_ROLES
// 经 tsx loader 直接 require（run-miniprogram-tests.sh 以 node --import tsx 启动）。
// 无 tsx loader 时（裸 `node seed-test-accounts.js`）走空数组兜底 + 提示。
let BUILTIN_ROLES = [];
try {
  ({ BUILTIN_ROLES } = require('../server/app/utils/canon-rbac.ts'));
} catch (err) {
  console.warn('[seed-test-accounts] BUILTIN_ROLES 加载失败（可能缺 tsx loader），走空数组兜底');
}

/** 内置角色 slug → 种子用的 role_id（身份行的 role_id 指 roles 表主键） */
const ROLE_ID_OF = {
  role_builtin_owner: 1,
  role_builtin_manager: 2,
  role_builtin_staff: 3,
  role_builtin_platform_admin: 4,
  role_builtin_end_user: 5,
};

/**
 * 幂等种子：users(C 端) / teams / members / roles / invitations / global_config。
 * @param {{ seed: (name: string, rows: any[]) => void }} db 实现 Db 接口的实例
 * @returns {Promise<Record<string, any>>}
 */
async function seedAccounts(db) {
  const col = (name) => `test_${name}`;
  const now = () => new Date().toISOString();

  db.seed(col('users'), [
    { _id: TEST_ACCOUNTS.boss, openid: TEST_ACCOUNTS.boss, nickname: '示例老板', display_name: '示例老板', status: 'active' },
    { _id: TEST_ACCOUNTS.manager, openid: TEST_ACCOUNTS.manager, nickname: '郭郭', display_name: '郭郭', status: 'active' },
    { _id: TEST_ACCOUNTS.staff, openid: TEST_ACCOUNTS.staff, nickname: '店员', display_name: '店员', status: 'active' },
    { _id: TEST_ACCOUNTS.supervisor, openid: TEST_ACCOUNTS.supervisor, nickname: '区域主管', display_name: '区域主管', status: 'active' },
    { _id: TEST_ACCOUNTS.warehouse, openid: TEST_ACCOUNTS.warehouse, nickname: '仓库主管', display_name: '仓库主管', status: 'active' },
  ]);

  db.seed(col('teams'), [
    { _id: TEAM_IDS.shop1, name: '一号店', status: 'active', version: 1 },
    { _id: TEAM_IDS.shop2, name: '二号店', status: 'active', version: 1 },
    { _id: TEAM_IDS.warehouse, name: '正式仓库', status: 'active', version: 1 },
  ]);

  // 一行＝（某微信, 某租户）的身份；同一 openid 的多行就是它的多租户身份
  db.seed(col('members'), [
    { _id: 'm_boss_s1', openid: TEST_ACCOUNTS.boss, team_id: TEAM_IDS.shop1, role_id: ROLE_ID_OF.role_builtin_owner, status: 'active' },
    { _id: 'm_boss_s2', openid: TEST_ACCOUNTS.boss, team_id: TEAM_IDS.shop2, role_id: ROLE_ID_OF.role_builtin_owner, status: 'active' },
    { _id: 'm_boss_w', openid: TEST_ACCOUNTS.boss, team_id: TEAM_IDS.warehouse, role_id: ROLE_ID_OF.role_builtin_owner, status: 'active' },
    { _id: 'm_mgr_s1', openid: TEST_ACCOUNTS.manager, team_id: TEAM_IDS.shop1, role_id: ROLE_ID_OF.role_builtin_manager, status: 'active' },
    { _id: 'm_mgr_s2', openid: TEST_ACCOUNTS.manager, team_id: TEAM_IDS.shop2, role_id: ROLE_ID_OF.role_builtin_manager, status: 'active' },
    //  去仓库店类型：仓库店那位只以 staff 在册（不参与排班），点位管理能力来自本行的 manager 档
    { _id: 'm_mgr_w', openid: TEST_ACCOUNTS.warehouse, team_id: TEAM_IDS.warehouse, role_id: ROLE_ID_OF.role_builtin_manager, status: 'active' },
    { _id: 'm_staff_s1', openid: TEST_ACCOUNTS.staff, team_id: TEAM_IDS.shop1, role_id: ROLE_ID_OF.role_builtin_staff, status: 'active' },
    { _id: 'm_sup_s1', openid: TEST_ACCOUNTS.supervisor, team_id: TEAM_IDS.shop1, role_id: ROLE_ID_OF.role_builtin_manager, status: 'active' },
  ]);

  db.seed(col('roles'), BUILTIN_ROLES.map((r) => ({ ...r, created_at: now(), updated_at: now() })));

  // 待入伙口令：入伙前的一次性凭据（接受后对应 members 行转 active）
  db.seed(col('invitations'), [
    {
      _id: 'inv_staff_s2', code: 'A1B2C3', team_id: TEAM_IDS.shop2,
      role_id: ROLE_ID_OF.role_builtin_staff, nickname_hint: '二号店新店员',
      status: 'pending', invited_by: 'm_boss_s2', created_at: now(),
    },
  ]);

  // 财务审批人 = 老板身份（精确锁定老板 openid）
  db.seed(col('global_config'), [{ key: 'finance_approver_openid', value: TEST_ACCOUNTS.boss }]);

  return { TEST_ACCOUNTS, TEAM_IDS };
}

// CLI：输出身份 JSON 快照（无云环境，仅打印常量，便于核对）
if (require.main === module) {
  console.log(JSON.stringify({ TEST_ACCOUNTS, TEAM_IDS }, null, 2));
}

module.exports = { seedAccounts, TEST_ACCOUNTS, TEAM_IDS, BUILTIN_ROLES, ROLE_ID_OF };
