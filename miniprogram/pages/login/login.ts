// 登录引导页：无感登录 + 未授权提示页（含 join/bind 入口）
// 封闭系统严格化——只有完成邀请/口令的用户才能进工作台；
//   新用户一律到 unauthorized 页，不再放行创建店铺/选店等分支。
// 系统邀请口令已统一走 join 页（auth.inviteLogin → 直接以叶子烟身份登录）。
const { callOrToast } = require('../../utils/request');
const themeBehavior = require('../../utils/theme-behavior');
const navBehavior = require('../../utils/nav-behavior');
import type { ActionContract } from '@app/common';

// 批⑨ P4 收型（纯类型零语义）：登录回包单源 = auth.login 契约派生
type LoginOut = ActionContract['auth.login']['out'];
const app = getApp();

Component({
  behaviors: [navBehavior, themeBehavior],
  data: {
    loading: true,
    user: null as LoginOut['user'] | null,
    unauthorized: false,
    // 登录失败态（提审报障修复）：旧写法 catch 只复位 loading，整页只剩 hero，
    // 与启动页 splash 同款 → 用户/审核员报「卡在 logo 页」。失败必须落可见文案 + 重试入口。
    failed: false,
    failMsg: '',
  },
  methods: {
    onLoad(query: Record<string, string>) {
      // ?view=unauthorized：跳过自动 login()，直接展示未授权页（调试入口）
      if (query && query.view === 'unauthorized') {
        this.setData({ loading: false, unauthorized: true });
        return;
      }
      this.login();
    },

    // 无感登录：auth.login → authorized 且 has_team → 工作台；否则 → unauthorized 页
    login() {
      this.setData({ loading: true, failed: false, failMsg: '' });
      callOrToast('auth.login', {}, '登录失败，请重试')
        .then((res: LoginOut) => {
          app.globalData.user = res.user;
          app.globalData.loggedIn = true;
          app.globalData.profile_complete = !!(res.profile_complete || res.user && res.user.profile_complete);
          app.globalData.primaryTeamId = res.primary_team_id || '';
          app.globalData.teams = (res.teams || []).filter((s: { status: string }) => s.status === 'active');
          app.setLoginCache(res);
          this.setData({ user: res.user, loading: false });
          // 封闭系统：无授权 或 无店铺 → 一律 unauthorized 页（含 join/bind/系统口令入口）
          if (res.authorized === false || !res.has_team) {
            this.setData({ unauthorized: true });
            return;
          }
          // 有授权且有店铺 → 直达工作台（tabBar 页唯一出口 navToTab：防重投 + fail 兜底，禁裸 switchTab 静默失败）
          app.ensureTeam().then(() => {
            this.navToTab('/pages/workbench/workbench');
          });
        })
        .catch((err: { message?: string }) => {
          // err.message 直接上屏：这是登录链失败时唯一可诊断的线索（toast 一闪即过，
          // 且客户端错误上报按「满 5 条 / 30s」批量 flush，审核期故障通常零留痕）。
          this.setData({ loading: false, failed: true, failMsg: (err && err.message) || '登录失败，请重试' });
        });
    },

    retry() {
      this.login();
    },

    /** 「凭口令加入」：未授权用户收到店铺邀请口令后进 join 页自助入队（页面内手输或扫码预填）。 */
    onGoJoin() {
      this.navTo('/pages/join/index');
    },

  },
});
