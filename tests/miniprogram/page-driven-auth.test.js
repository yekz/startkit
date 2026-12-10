// 页面驱动 · 操作级用例 · 登录引导页（pages/login/login）
// 关键纠偏（架构读码确认）：login.ts 不调 wx.login —— onLoad 直接 call('auth.login', data)，
// openid 由 harness 的 wx-server-sdk shim（global.__actor）注入，无需 mock wx.login。
//
// （封闭系统严格化）：新用户不再放行创建店铺/选店/资料补全分支——
//   auth.login 后 authorized===false 或无可见店 → 一律 unauthorized 提示页；
//   〔 随团队组删除〕原 goJoin／goBind 两枚入口与 pages/team/join、pages/team/edit
//   头像资料编辑迁 pages/mine/mine（onChooseAvatar → auth.login，覆盖见 page-driven-mine.test.js）。
// 登录是「演员状态驱动」而非角色矩阵 → roles: ['owner']（4 个场景覆盖全部前端分支）。
const assert = require('node:assert');
const { seedCanon, makeRecord, memberRecord } = require('./fixtures/canon-fixture');
const { compile, seedFull, runOps } = require('./page-driven-helpers');
const { asActor } = require('./harness');
const { MEMBER_2, TEAM_1 } = require('./fixtures/ids');

compile();

// 无任何成员关系的全新 openid（不与 seedFull 5 用户撞 id）→ auth.login 建新用户，
// 新用户无有效成员 → has_team=false。注：seedCanon([]) 是 no-op（rawSeed 空批次早退，
// 不清表），构造「无店」态必须换演员/重布行，不能靠 seed 空数组。
const NEW_USER_OPENID = 99001;

const OP_SPECS = [
  {
    rel: 'pages/login/login', label: 'L1 新用户登录→unauthorized 未授权页', roles: ['owner'],
    async seed() { asActor(NEW_USER_OPENID); },
    boot(page) { page.onLoad({}); },
    act() {},
    async assert(db, page) {
      assert.strictEqual(page.data.unauthorized, true, '新用户无有效店铺 → 封闭系统一律 unauthorized 页');
      assert.ok(page.data.user && page.data.user.id, '登录响应应带回新建 user');
      const app = getApp();
      assert.strictEqual(app.globalData.loggedIn, true, '登录态仍建立（loggedIn=true），但被拦在未授权页');
      assert.strictEqual(global.__nav.switchTab.length, 0, '新用户不应跳工作台');
    },
  },
  {
    rel: 'pages/login/login', label: 'L2 老用户登录→直达工作台', roles: ['owner'],
    // seedFull 已有 u_owner + m1（st_1 active 成员）→ authorized、has_team=true；
// owner 带头像（avatar_url 非空）→ profile_complete=true。
    async seed(db, w) {
      // 整表重布 users（rawSeed=整表替换）：给 owner 补 avatar_url，使其资料完整
      const users = (await db.all('test_users')).map((u) =>
        String(u.openid) === String(w.owner) ? { ...u, nickname: '老板', avatar_url: 'https://cdn.example.com/avatar.png' } : u
      );
      await seedCanon(db, 'users', users);
    },
    boot(page) { page.onLoad({}); },
    act() {},
    assert(db, page, w) {
      assert.strictEqual(page.data.unauthorized, false, '授权老用户不应进 unauthorized');
      const app = getApp();
      assert.strictEqual(app.globalData.profile_complete, true, '老用户资料完整 → profile_complete 应为 true');
      const nav = global.__nav.switchTab;
      assert.ok(nav.includes('/pages/workbench/workbench'), '有店老用户应 switchTab 工作台，实际 ' + JSON.stringify(nav));
    },
  },
  {
    rel: 'pages/login/login', label: 'L3 无可见店→unauthorized', roles: ['owner'],
    // 重布 team_members（rawSeed 整表替换）：只留 manager 的成员行 → owner 无 active 成员关系
    // → memberCount=0、has_team=false → unauthorized。注：seedCanon([]) 为 no-op 不清表。
    async seed(db, w) {
      await seedCanon(db, 'members', [
        makeRecord('members', memberRecord({ id: MEMBER_2, team_id: TEAM_1, user_id: w.manager, role: 'manager', status: 'active' })),
      ]);
      // 整表重布 users：给 owner 补 avatar_url → 资料完整，排除资料分支干扰
      const users = (await db.all('test_users')).map((u) =>
        String(u.openid) === String(w.owner) ? { ...u, avatar_url: 'https://cdn.example.com/avatar.png' } : u
      );
      await seedCanon(db, 'users', users);
    },
    boot(page) { page.onLoad({}); },
    act() {},
    assert(db, page) {
      assert.strictEqual(page.data.unauthorized, true, '无可见店应显示无权限提示页');
      assert.strictEqual(global.__nav.switchTab.length, 0, '无可见店不应跳工作台');
    },
  },
  //  随团队组删除：login 页「去加入」「去绑定」两枚入口随加入/绑定面下线。
];

runOps(OP_SPECS);