// 页面驱动 · C 端独立分包（miniprogram/pages/c/*）—— 方案 §六阶段 4 / §七
//
// 钉住两条：
//   ① C 端登录走**独立腿** `auth.cLogin`：拿到的 token 是 `c_` 前缀的自描述签名，
//      落在独立 key `syt_c_token`，**不写** B 端 `syt_token` / `syt_login_cache`，
//      也不置 app.globalData.loggedIn —— 故 B 端 17 页的登录态不受 C 端登录影响；
//   ② 登录成功后的页面内导航（本阶段不走 tabBar，底栏形态待 §十.2 裁定）
//      `pages/c/login/login → pages/c/home/home` 真实发生。
//
// 覆盖口径对齐 gen_coverage_matrix 的 L3 流程边取证：`rel` 必须是 spec 块首字段，
// 跳转 URL 写在本块体内，且目标页自身也被 loadPage/rel 引导过（L1 boot）。
const assert = require('node:assert');
const { compile } = require('./page-driven-helpers');
const { loadPage, resetDb, setupApp, stest } = require('./harness');
const { TEAM_1 } = require('./fixtures/ids');

compile();

// 稳定 openid 形态（非 `0` 开头的一次性 wx.login code）→ 后端不做 dev 归一化，
// 每次登录复用同一行 users，避免测试自己造出「每次登录长新号」的假象。
// 造的是 users.openid（字符串列，非主键）；主键已 INTEGER 化，此值不参与任何 id 位
const C_OPENID = 'cend_driver_openid';  // fixture-allow: cend_driver_openid # openid 字符串列

const OP_SPECS = [
  {
    rel: 'pages/c/login/login', label: 'C1 登录成功 → navTo C 端首页（独立 c_ token，不污染 B 端登录态）',
    async run() {
      // harness 默认 wx.login 返回固定 code；这里显式给出可持久形态，与线上临时 code 区分
      global.wx.login = (opts) => { if (opts && opts.success) opts.success({ code: C_OPENID }); };
      // setupApp 预置的 B 端登录态快照——C 端登录前后必须逐值不变
      this.__loggedInBefore = getApp().globalData.loggedIn;
    },
    async assert() {
      const nav = global.__nav.navigateTo;
      assert.ok(
        nav.includes('/pages/c/home/home'),
        'C 端登录成功应 navTo /pages/c/home/home，实际 ' + JSON.stringify(nav),
      );
      const token = wx.getStorageSync('syt_c_token');  // fixture-allow: syt_c_token # storage key，非 id
      assert.ok(
        typeof token === 'string' && token.startsWith('c_'),
        'C 端会话必须是独立 c_ 前缀 token（不落 admin_sessions），实际 ' + String(token),
      );
      assert.ok(!wx.getStorageSync('syt_token'), 'C 端登录不得写 B 端 syt_token');
      assert.ok(!wx.getStorageSync('syt_login_cache'), 'C 端登录不得写 B 端登录缓存');  // fixture-allow: syt_login_cache # storage key，非 id
      const app = getApp();
      assert.strictEqual(
        app.globalData.loggedIn, this.__loggedInBefore,
        'C 端登录不得改动 B 端 app.globalData.loggedIn',
      );
    },
  },
  {
    rel: 'pages/c/home/home', label: 'C2 首页可加载（分包页面能 boot，data 契约在位）',
    async run() {},
    async assert(db, page) {
      assert.ok(page && page.data, 'C 端首页应能构造');
      assert.ok('nickname' in page.data, 'C 端首页 data 应含 nickname（模板 s-user 依赖）');
    },
  },
];

for (const spec of OP_SPECS) {
  stest('[操作] ' + spec.label, async () => {
    const db = await resetDb();
    setupApp({ primaryTeamId: TEAM_1 });
    const page = loadPage(spec.rel);
    await spec.run(db, page);
    if (spec.rel === 'pages/c/login/login') await page.onLogin();
    await spec.assert(db, page);
  });
}
