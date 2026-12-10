// C 端首页（最小可用形态）：底栏形态待老板裁定（§十.2），本阶段不走 tabBar，用页面内导航。
// 会话独立（syt_c_token），冷启动无 C 端 token 即回登录页；不写 B 端登录态。
const themeBehavior = require('../../../utils/theme-behavior');
const navBehavior = require('../../../utils/nav-behavior');
const { isCLoggedIn, getCUser, clearCSession } = require('../../../utils/c-session');

Component({
  behaviors: [navBehavior, themeBehavior],
  data: {
    nickname: '',
  },
  pageLifetimes: {
    show() {
      if (!isCLoggedIn()) {
        wx.reLaunch({ url: '/pages/c/login/login' });
        return;
      }
      const u = getCUser();
      this.setData({ nickname: (u && u.nickname) || 'C 端用户' });
    },
  },
  methods: {
    onLogout() {
      clearCSession();
      wx.reLaunch({ url: '/pages/c/login/login' });
    },
  },
});
