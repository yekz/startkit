// C 端登录页（users）：方案 §六阶段 4 / §七 —— pages/c/* 独立分包、独立 token、不发 admin_sessions。
// 底栏形态待老板裁定（§十.2），本阶段先不走 tabBar，用页面内导航（navBehavior.navTo）。
// 登录 action 名待后端阶段 2 契约确认（见 utils/c-session.ts 的 C_LOGIN_ACTION）；
// 未确认前点击登录会给出可见提示，不假成功、不编造接口名。
const themeBehavior = require('../../../utils/theme-behavior');
const navBehavior = require('../../../utils/nav-behavior');
const { cLogin, setCSession } = require('../../../utils/c-session');

Component({
  behaviors: [navBehavior, themeBehavior],
  data: {
    loading: false,
    failed: false,
    failMsg: '',
  },
  methods: {
    async onLogin() {
      this.setData({ loading: true, failed: false, failMsg: '' });
      try {
        const res = await cLogin();
        setCSession(res.token, res.user);
        this.navTo('/pages/c/home/home');
      } catch (e) {
        this.setData({
          loading: false,
          failed: true,
          failMsg: (e as Error).message || '登录失败，请重试',
        });
      }
    },
  },
});
