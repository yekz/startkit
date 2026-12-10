// 用户故事 E2E · 渲染级「用户操作全链路」：账户登录与引导（支撑域 · 启动页分支）。
//
// 与后端步骤链（auth.login action 级）的差别：真实渲染 pages/login/login 组件树，
// onLoad 自动 login() → call('auth.login') → 真实后端 → 按返回字段走前端分支。
//
//  封闭系统裁定（见 docs/system/待办.md）：登录页三分支收敛为两分支——
//   ① 新用户 / 无可见店用户：authorized===false || !has_team → unauthorized=true
//      显示「暂无权限使用本系统」+ goJoin（邀请口令）/ goBind（绑定）两个入口；
//   ② 有店老用户：has_team=true → ensureTeam → switchTab 直达工作台。
// 抓「后端步骤链看不见」的前端 bug（分支接线错、成功回调里调不存在的方法）。
//
// 半模拟边界：switchTab 由 harness 记录到 global.__nav.switchTab 供断言。
const { runPageFlow } = require('./page-e2e-runner');
const { seedCanon } = require('./fixtures/canon-fixture');
const { asActor } = require('./harness');
const assert = require('node:assert');

// ---------------------- ① 未授权：无成员老用户自动登录 → authorized=false → 显示无权限页 ----------------------
runPageFlow('登录引导未授权：自动登录 → authorized=false → 显示无权限页', [
  {
    // 无可见店（无成员 / 无角色授权）的 active 老用户 → authorized=false
    seed: async (db) => {
      await seedCanon(db, 'users', [{ id: 201, status: 'active', nickname: '无权限者' }]);
      asActor(201);
    },
    rel: 'pages/login/login',
    onLoad: {},
    assert(db, ctx, inst) {
      assert.strictEqual(inst.data.loading, false, '登录完成 loading 应复位');
      assert.strictEqual(inst.data.unauthorized, true, '无任何可见店用户应进入「暂无权限」页');
    },
  },
]);

// ---------------------- ② 新用户（users 无记录）→ 封闭系统下一视同仁进无权限页 ----------------------
runPageFlow('登录引导新用户：封闭系统 → 不引导填资料，直接无权限页', [
  {
    // is_new 用户必无成员/授权 → 与未授权同分支 unauthorized，引导走邀请口令/绑定。
    seed: async () => {
      asActor(8302);
    },
    rel: 'pages/login/login',
    onLoad: {},
    async assert(db, ctx, inst) {
      assert.strictEqual(inst.data.loading, false, '登录完成 loading 应复位');
      assert.strictEqual(inst.data.unauthorized, true, '封闭系统：新用户应进「暂无权限」页（不再引导填资料）');
      assert.ok(!('needAuth' in inst.data), '登录页应已无 needAuth 字段（封闭系统裁定）');
      // 新用户已在 users 表落库（openid 字段=微信 openid；mock 下 = String(actor)）
      assert.ok((await db.all('test_users')).some((u) => u.openid === String(8302)), '新用户应被落库（openid 字段命中）');
    },
  },
]);

// ---------------------- ③ 有店老用户：has_team → ensureTeam → switchTab 工作台 ----------------------
runPageFlow('登录引导有店老用户：has_team → 自动切主店 → switchTab 工作台', [
  {
    role: 'owner', // seedFull 的 owner：active 成员（has_team=true）+ 可见店（authorized=true）+ 老用户（is_new=false）
    rel: 'pages/login/login',
    onLoad: {},
    assert(db, ctx, inst) {
      assert.strictEqual(inst.data.loading, false, '登录完成 loading 应复位');
      assert.ok(inst.data.user, '应回填登录用户信息');
      assert.strictEqual(inst.data.unauthorized, false, '有店用户不应显示无权限页');
      // has_team → app.ensureTeam() → sid 非空 → switchTab 直达工作台
      assert.ok(global.__nav.switchTab.includes('/pages/workbench/workbench'), '有店用户应 switchTab 直达工作台');
    },
  },
]);
