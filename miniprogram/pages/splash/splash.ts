import { getProjectName } from '../../utils/project-name'
const themeBehavior = require('../../utils/theme-behavior');
const shareBehavior = require('../../utils/share-behavior');
const navBehavior = require('../../utils/nav-behavior'); // tabBar 跳转唯一出口 navToTab（铁律 3.4）
// 启动品牌闪屏：登录确认前展示 logo+品牌+转圈（非 tabBar 页，无底部导航）
// 流程：等 onLaunch 静默登录(auth.login) 完成 → 已登录 switchTab 工作台 / 未登录 reLaunch 登录页
// （新用户必填 + 无权限页可达）：已登录但登录态不完整（无可见店铺=未授权 / 资料未填齐）→
//   同样去 login 页收敛分支（needAuth 必填引导 / unauthorized 无权限页 + join/bind 入口），
//   不再放行 workbench（否则未授权/新用户绕过引导直达首页）。
const app = getApp();

Component({
  behaviors: [shareBehavior, themeBehavior, navBehavior],
  data: {
    projectName: getProjectName(),
  },
  methods: {
    onShow() {
      // 至少展示 200ms（品牌可感知下限，避免一闪而过），与 waitLogin 并行等待
      const minShow = new Promise((resolve) => setTimeout(resolve, 200));
      Promise.all([app.waitLogin(), minShow]).then(() => {
        if (!app.isLoggedIn()) {
          wx.reLaunch({ url: '/pages/login/login' });
          return;
        }
      // 登录成功但无可见店铺（未授权）→ 去 login 页 unauthorized 分支（含 join/bind 入口）
        const teams = (app.globalData.teams || []).filter((s: { status?: string }) => s.status === 'active');
        if (!teams.length) {
          wx.reLaunch({ url: '/pages/login/login' });
          return;
        }
        this.navToTab('/pages/workbench/workbench'); // tabBar 跳转唯一出口（铁律 3.4：防重投 + fail 兜底）
      });
    }
  }
});
