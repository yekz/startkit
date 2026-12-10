// 页面驱动 · 操作级用例 · 我的（mine）（前端 handler 驱动补测 B 类）
// 本轮覆盖 goQrLogin（B 类·真机 API：wx.scanCode → auth.confirmLoginQr）+ onThemeTap（主题上云）。
// 其余 mine go*（goMembers/goWifi 带守卫、goLogin/goTeams… 纯跳转）归 E 类路由清扫（page-driven-nav.test.js）。
const { TEAM_1 } = require('./fixtures/ids');
const assert = require('node:assert');
const { compile, seedFull, runOps } = require('./page-driven-helpers');

compile();

// wx.scanCode 默认 mock 返回 SYT-LOGIN:12345678，不通过 goQrLogin 的 /^[A-Z2-9]{8}$/ 校验
// （含非法字符 1/3/4/5/6/8）→ 会静默 toast「不是登录二维码」且不走 confirmLoginQr。
// 故 spec 内 override 为合法码（[A-Z2-9] 八位）以驱动真实链路。
const LEGAL_QR = 'SYT-LOGIN:ABC2DEF3';
let savedScan = null;

const OP_SPECS = [
  {
    // B 类·真机 API：goQrLogin → wx.scanCode(success) → auth.confirmLoginQr
    rel: 'pages/mine/mine', label: '扫码登录（goQrLogin→scanCode→confirmLoginQr）', roles: ['owner'],
    boot(page, w) {
      page.onLoad({}); page.onShow();
      page.setData({ teamId: TEAM_1 });
      // override scanCode 为合法码（act 内 finally 还原，不影响其他 spec）
      savedScan = global.wx.scanCode;
      global.wx.scanCode = async () => ({ result: LEGAL_QR });
    },
    act(page, w, role) {
      try {
        page.goQrLogin();
      } finally {
        global.wx.scanCode = savedScan;
      }
    },
    assert(db, page, w, role) {
      // 合法码 → auth.confirmLoginQr 被调用；后端 mock 返回 {ok:true} → 成功 toast
      const toasts = global.__errorToasts || [];
      assert.ok(!toasts.some((t) => String(t).includes('不是登录二维码')), role + ' 合法码不应报「不是登录二维码」');
    },
  },
  //   页面已无该方法（留着即 `page.goPoints is not a function`  TypeError）。
  {
    // 主题切换的端上驱动腿（coverage-auth 只钉 auth.setTheme 的 API 半程；theme.test.js 只静态 grep
    // 「禁把生效值上云」——本例钉运行期全链：点卡片 → applyTheme 写手选值 → 上云落库的是同一个手选值）。
    rel: 'pages/mine/mine', label: '点主题卡（onThemeTap → auth.setTheme 落库手选值）', roles: ['staff'],
    boot(page) {
      page.onLoad({});
    },
    async act(page) {
      await page.onThemeTap({ currentTarget: { dataset: { theme: 'olive' } } });
    },
    async assert(db, page, w, role) {
      assert.strictEqual(global.__storage.sy_theme, 'olive', '点卡后本地手选值应切到 olive');
      // 主题落在**身份行**（members，一行一租户）而非 users：身份归一后 users 表不再有 theme 写点
      const rows = (await db.all('test_members')).filter((m) => String(m.openid) === String(w[role]));  // fixture-allow: test_members
      assert.ok(rows.length > 0, role + ' 应有在册身份行');
      assert.ok(rows.every((m) => m.theme === 'olive'), role + ' 上云落库的须是手选值 olive（禁落深浅映射后的生效值）');
    },
  },
];

runOps(OP_SPECS);
