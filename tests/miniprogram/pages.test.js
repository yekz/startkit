// 全量小程序页面覆盖（端到端，node 环境）
//       并对核心业务页做"生命周期不崩 + 关键操作"冒烟。
// 运行：`node --test tests/miniprogram/pages.test.js`
//
// ⚠️ 本文件所有测试体均经 harness.withLock 串行化：node --test 默认并发执行子测试，
//    而 harness 使用大量全局共享状态（lastPageOpts / global.__db 等），并发 loadPage 会互相踩踏。
//
// 覆盖分层：
//   A. 动态发现 .build/pages 下全部页面 → loadPage + 注册断言（现查 43 页全过；数字随页面增删自动变）
//   B. 核心页生命周期冒烟（onLoad + onShow 不抛错、不产生未处理拒绝）
const { MANAGER, MEMBER_1, MEMBER_2, MEMBER_3, MEMBER_4, MEMBER_6, OTHER, OWNER, STAFF, TEAM_1, TEAM_1_NAME, TEAM_2, TEAM_2_NAME } = require('./fixtures/ids');
const test = require('node:test');
const { seedCanon, memberRecord } = require('./fixtures/canon-fixture');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const { compile, loadPage, resetDb, asActor, setupApp, call, flush, withLock, BUILD } = require('./harness');
const { stest } = require('./harness');
const { BUILTIN_ROLES, ROLE_IDS } = require('./fixtures/builtin-roles');

// 席位映射（members.id）：persona（users.id）→ 其在某店的席位行主键。
// 业务人员列（assignee_ids／assignee_id／creator_id／submitted_by）取值域＝members.id，
// 与 users.id 不同源——用例里「指派谁／谁提交」一律取这里的席位号。
const SEATS = {
  owner: MEMBER_1, manager: MEMBER_2, staff: MEMBER_3,
  other: MEMBER_4, staffT2: MEMBER_6,
};

compile();

// 串行化测试体，避免并发踩踏 harness 全局状态
/**
 * 本地世界种子（含 RBAC 表）：与 coverage-team 同构，补 test_roles / test_user_role_teams / test_global_config，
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
  return { owner, manager, staff, other, seats: SEATS };
}

const PAGES_ROOT = path.join(BUILD, 'pages');

// ---------- 发现全部页面入口（.build/pages/**/*.js） ----------
const pageFiles = [];
(function collect(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) collect(p);
    else if (e.name.endsWith('.js')) pageFiles.push(p);
  }
})(PAGES_ROOT);

// 仅保留真正注册为 Page 的入口（跳过 Component / helper）
const rels = [];
for (const f of pageFiles) {
  const rel = path.relative(BUILD, f).replace(/\\/g, '/').replace(/\.js$/, '');
  try {
    const page = loadPage(rel);
    if (page && typeof page.data === 'object') rels.push(rel);
  } catch (e) {
    // 非「未注册」类错误（如真实编译/运行问题）应暴露，不静默吞掉
    if (!/未注册/.test(e.message)) throw e;
  }
}

// ---------- A. 全量页面加载 + 注册 ----------
stest(`全量页面注册：共发现 ${rels.length} 个页面入口`, () => {
  // app.json 注册页与 `.build` 实编页须逐页对齐；判据本体（逐页 loadPage + 注册断言 + 总量下限）不变。
  // 下限只做「页面确实全在、不是漏编」的兜底，新页（如 pages/join/index）只抬高实编数，
  // 故此处不写死页数，避免每加一页就留一份过时算术。
  assert.ok(rels.length >= 14, `应覆盖全部页面（实际 ${rels.length}，应 ≥ 14）`);
});

for (const rel of rels) {
  stest(`A 页面可加载并注册: ${rel}`, () => {
    const page = loadPage(rel);
    assert.ok(page && typeof page.data === 'object', `页面 ${rel} 应编译并注册为 Page`);
  });
}

// ---------- 生命周期冒烟助手 ----------
async function smoke(rel, { query = {} } = {}) {
  await resetDb();
  setupApp({ primaryTeamId: TEAM_1 });
  const { owner } = await seedFull(global.__db);
  asActor(owner); // 以老板身份登录，避免后端 401 噪声
  const page = loadPage(rel);
  assert.ok(page && typeof page.data === 'object', `${rel} 应注册为 Page`);
  let unhandled = null;
  const h = (r) => { unhandled = r; };
  process.on('unhandledRejection', h);
  try {
    if (typeof page.onLoad === 'function') page.onLoad(query);
    if (typeof page.onShow === 'function') page.onShow();
    await flush();
  } finally {
    process.off('unhandledRejection', h);
  }
  assert.strictEqual(unhandled, null, `${rel} 生命周期不应产生未处理拒绝`);
}

// ---------- B. 核心业务页生命周期冒烟 ----------
const CORE = [
  'pages/approval/index',
  'pages/task/index/index',
  'pages/task-detail/index',
  'pages/qa/qa',
  'pages/workbench/workbench',
  'pages/mine/mine',
  'pages/login/login',
  'pages/splash/splash',
  'pages/demo/index',
];

for (const rel of CORE) {
  stest(`B 核心页生命周期冒烟: ${rel}`, async () => {
    await smoke(rel);
  });
}

// 注意：部分页面并未定义 onLoad（以 onShow/load 为入口），故按需调用（typeof 守卫）。
function boot(page, query = {}) {
  if (typeof page.onLoad === 'function') page.onLoad(query);
  page.setData({ teamId: TEAM_1 });
  if (typeof page.onShow === 'function') page.onShow();
}



stest('C3：task/index 加载任务列表不崩', async () => {
  const db = global.__db;
  const { owner } = await seedFull(db);
  asActor(owner);
  const page = loadPage('pages/task/index/index');
  boot(page);
  await flush();
  assert.ok(page.data && typeof page.data === 'object', 'task 页应正常渲染');
});

//  随团队组删除：原 C4（team/index 渲染）与 C5（member.setPrimary 403）两例
// 随店铺/成员写面下线。

