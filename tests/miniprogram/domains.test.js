// 业务域闭环 E2E（小程序端到端，node 环境）
// 每个用例经新后端桥（AdonisJS）进程内直调，断言「正确业务结果」，
// 可捕获后端路由崩溃 / 字段缺失 / 回归。运行 `node --test tests/miniprogram/domains.test.js`。
const { MANAGER, MEMBER_1, MEMBER_2, MEMBER_3, MEMBER_4, MEMBER_6, OTHER, OWNER, STAFF, TEAM_1, TEAM_1_NAME, TEAM_2, TEAM_2_NAME } = require('./fixtures/ids');
const test = require('node:test');
const { seedCanon, memberRecord } = require('./fixtures/canon-fixture');
const assert = require('node:assert');
const { compile, call, resetDb, asActor, setupApp, withLock, seedPurposes, PURPOSE } = require('./harness');
const { stest } = require('./harness');
const { BUILTIN_ROLES, ROLE_IDS } = require('./fixtures/builtin-roles');

// 席位映射（members.id）：persona（users.id）→ 其在某店的席位行主键。
// 业务人员列（assignee_ids／assignee_id／creator_id／submitted_by）取值域＝members.id，
// 与 users.id 不同源——用例里「指派谁／谁提交」一律取这里的席位号。
const SEATS = {
  owner: MEMBER_1, manager: MEMBER_2, staff: MEMBER_3,
  other: MEMBER_4, staffT2: MEMBER_6,
};

/**
 * 本地世界种子（含 RBAC 表）：与 coverage-full-3 同构，补 test_roles / test_user_role_teams / test_global_config，
 * 使 RBAC 重路由可用（消除与 seedWorld 的双轨，TS-12-3）。
 */
async function seedFull(db) {
  const owner = OWNER, manager = MANAGER, staff = STAFF, other = OTHER;
  await seedCanon(db, 'users', [
    { id: owner, status: 'active', nickname: '老板', primary_team_id: TEAM_1 },
    { id: manager, status: 'active', nickname: '店长', primary_team_id: TEAM_1 },
    { id: staff, status: 'active', nickname: '店员', primary_team_id: TEAM_1 },
    { id: other, status: 'active', nickname: '他店老板', primary_team_id: TEAM_2 },
  ]);
  await seedCanon(db, 'members', [
    memberRecord({ id: MEMBER_1, team_id: TEAM_1, user_id: owner, role: 'owner', status: 'active' }),
    memberRecord({ id: MEMBER_2, team_id: TEAM_1, user_id: manager, role: 'manager', status: 'active' }),
    memberRecord({ id: MEMBER_3, team_id: TEAM_1, user_id: staff, role: 'staff', status: 'active' }),
    memberRecord({ id: MEMBER_4, team_id: TEAM_2, user_id: other, role: 'owner', status: 'active' }),
    memberRecord({ id: MEMBER_6, team_id: TEAM_2, user_id: staff, role: 'staff', status: 'active' }),
  ]);
  await seedCanon(db, 'teams', [
    {
      id: TEAM_1, name: TEAM_1_NAME, owner_id: owner, status: 'active', version: 1,
      },
    { id: TEAM_2, name: TEAM_2_NAME, owner_id: other, status: 'active', version: 1 },
  ]);
  await db.seed('test_roles', BUILTIN_ROLES.map((r) => ({ ...r })));
  await seedCanon(db, 'global_config', [{ id: 14001, key: 'finance_approver_openid', value: owner }]);
  await seedPurposes(db); // 全局用途池（items.purpose_id NOT NULL＋FK，单一源 harness.seedPurposes）
  return { owner, manager, staff, other, seats: SEATS };
}

// 重置世界并以指定角色登录（默认 owner）
async function world(role = 'owner') {
  await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  const w = await seedFull(global.__db);
  asActor(w[role]);
  return w;
}

// ---------- D1：团队创建闭环 ----------

// ---------- D2：商品创建闭环 ----------

// ---------- D6：报损申请闭环（request.create → 入列表） ----------

// ---------- D9/D10：权限边界负向（TS-12-3 收边，消除仅 owner happy-path 空白） ----------

// 不要求 schedule.manage（见新后端 server/app/controllers/SchedulesController.ts matrixAll 注释）。
// 真正要求 schedule.manage 的是单店管理视图 schedule.matrix（route matrix:416-421）。
// 故 D10 锁定「单店管理矩阵」的权限边界；另用 D10b 钉住「全员矩阵对 staff 可见」的正确语义，


